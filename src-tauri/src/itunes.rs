use reqwest::StatusCode;
use serde_json::Value;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::http::client;
use crate::innertube::{MusicItem, UNKNOWN_ALBUM, UNKNOWN_ARTIST};

fn strip_brackets(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    let mut paren_depth = 0_u32;
    let mut bracket_depth = 0_u32;
    for ch in value.chars() {
        match ch {
            '(' => paren_depth += 1,
            ')' if paren_depth > 0 => paren_depth -= 1,
            '[' => bracket_depth += 1,
            ']' if bracket_depth > 0 => bracket_depth -= 1,
            _ if paren_depth == 0 && bracket_depth == 0 => out.push(ch),
            _ => {}
        }
    }
    out
}

fn normalize_title_for_match(value: &str) -> String {
    let stripped = strip_brackets(value);
    let core = stripped.split(" - ").next().unwrap_or(&stripped);
    core.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn normalize_artist_tokens(value: &str) -> Vec<String> {
    let cleaned = value
        .replace(" - Topic", "")
        .replace(" - VEVO", "")
        .replace(" feat. ", ",")
        .replace(" ft. ", ",")
        .replace(" & ", ",")
        .replace(" x ", ",");
    cleaned
        .split([',', ';', '/'])
        .map(|part| {
            part.chars()
                .filter(|c| c.is_alphanumeric())
                .flat_map(char::to_lowercase)
                .collect::<String>()
        })
        .filter(|token| !token.is_empty())
        .collect()
}

fn parse_duration_seconds(value: &str) -> Option<u64> {
    let parts: Vec<u64> = value
        .split(':')
        .map(|part| part.trim().parse::<u64>().ok())
        .collect::<Option<Vec<_>>>()?;
    if parts.is_empty() {
        return None;
    }
    Some(parts.iter().fold(0_u64, |acc, &p| acc * 60 + p))
}

fn itunes_result_matches(item: &MusicItem, result: &Value) -> bool {
    let yt_title = normalize_title_for_match(&item.title);
    let it_title = result
        .get("trackName")
        .and_then(Value::as_str)
        .map(normalize_title_for_match)
        .unwrap_or_default();
    if yt_title.is_empty() || it_title.is_empty() {
        return false;
    }
    let title_ok = yt_title == it_title
        || (yt_title.len() >= 5 && it_title.len() >= 5 && (yt_title.contains(&it_title) || it_title.contains(&yt_title)));
    if !title_ok {
        return false;
    }

    let yt_artists = normalize_artist_tokens(&item.artist);
    let it_artists = result
        .get("artistName")
        .and_then(Value::as_str)
        .map(normalize_artist_tokens)
        .unwrap_or_default();
    if yt_artists.is_empty() || it_artists.is_empty() {
        return false;
    }
    let artist_ok = yt_artists.iter().any(|yt| {
        it_artists.iter().any(|it| {
            yt == it || (yt.len() >= 4 && it.len() >= 4 && (yt.contains(it) || it.contains(yt)))
        })
    });
    if !artist_ok {
        return false;
    }

    if let (Some(yt_secs), Some(it_ms)) = (
        parse_duration_seconds(&item.duration),
        result.get("trackTimeMillis").and_then(Value::as_u64),
    ) {
        let it_secs = it_ms / 1000;
        if yt_secs > 0 && it_secs > 0 && yt_secs.abs_diff(it_secs) > 15 {
            return false;
        }
    }

    true
}

fn apply_itunes_match(item: &mut MusicItem, result: &Value) {
    // YouTube Music artwork is authoritative. iTunes may only supply a cover
    // when the InnerTube result has no artwork or only the generic video thumb.
    if item.thumbnail.is_empty() || item.thumbnail.contains("ytimg.com") {
        if let Some(artwork) = result.get("artworkUrl100").and_then(Value::as_str) {
            item.thumbnail = artwork.replace("100x100bb", "600x600bb");
        }
    }
    item.itunes_track_id = result.get("trackId").and_then(Value::as_u64);

    if item.album.is_empty() || item.album == UNKNOWN_ALBUM || normalize_title_for_match(&item.album) == normalize_title_for_match(&item.title) {
        if let Some(album) = result.get("collectionName").and_then(Value::as_str) {
            if !album.trim().is_empty() {
                item.album = album.to_string();
            }
        }
    }
    if item.year.is_none() {
        if let Some(release_date) = result.get("releaseDate").and_then(Value::as_str) {
            item.year = release_date.get(..4).map(str::to_string);
            item.release_date = Some(release_date.to_string());
        }
    }
    if item.genre.is_none() {
        item.genre = result.get("primaryGenreName").and_then(Value::as_str).map(str::to_string);
    }
    if item.duration.is_empty() {
        if let Some(milliseconds) = result.get("trackTimeMillis").and_then(Value::as_u64) {
            let seconds = milliseconds / 1000;
            item.duration = format!("{}:{:02}", seconds / 60, seconds % 60);
        }
    }
}

/// The lookup did not happen or failed, which says nothing about whether a match exists.
struct LookupFailed;

/// Apple allows about 20 requests per minute and answers with an error above that.
const COOLDOWN: Duration = Duration::from_secs(60);

static BLOCKED_UNTIL: Mutex<Option<Instant>> = Mutex::new(None);

fn is_cooling_down() -> bool {
    BLOCKED_UNTIL.lock().is_ok_and(|until| until.is_some_and(|until| Instant::now() < until))
}

async fn query_itunes(term: &str, limit: usize) -> Result<Vec<Value>, LookupFailed> {
    if is_cooling_down() {
        return Err(LookupFailed);
    }
    let url = format!(
        "https://itunes.apple.com/search?term={}&entity=song&limit={}&country=us",
        urlencoding::encode(term),
        limit
    );
    let response = client().get(url).timeout(Duration::from_secs(4)).send().await.map_err(|_| LookupFailed)?;
    if matches!(response.status(), StatusCode::FORBIDDEN | StatusCode::TOO_MANY_REQUESTS) {
        if let Ok(mut until) = BLOCKED_UNTIL.lock() {
            *until = Some(Instant::now() + COOLDOWN);
        }
    }
    if !response.status().is_success() {
        return Err(LookupFailed);
    }
    let payload: Value = response.json().await.map_err(|_| LookupFailed)?;
    Ok(payload.get("results").and_then(Value::as_array).cloned().unwrap_or_default())
}

pub async fn enrich(query: &str, items: &mut [MusicItem]) {
    let is_generic_chart = query.eq_ignore_ascii_case("top songs") || query.eq_ignore_ascii_case("trending");
    if !is_generic_chart {
        let batch_results = query_itunes(query, 30).await.unwrap_or_default();
        for item in items.iter_mut() {
            if let Some(matched) = batch_results.iter().find(|result| itunes_result_matches(item, result)) {
                apply_itunes_match(item, matched);
            }
        }
    }

    // For top items still missing iTunes enrichment, query individually with bounded concurrency.
    let semaphore = std::sync::Arc::new(tokio::sync::Semaphore::new(5));
    let mut tasks = Vec::new();
    for (index, item) in items.iter().enumerate().take(12) {
        if item.itunes_track_id.is_some() || item.artist == UNKNOWN_ARTIST {
            continue;
        }
        let clean_title = strip_brackets(&item.title);
        let primary_artist = item.artist.split([',', '&']).next().unwrap_or(&item.artist).trim().to_string();
        let term = format!("{} {}", clean_title.trim(), primary_artist);
        let sem = semaphore.clone();
        tasks.push(tokio::spawn(async move {
            let _permit = sem.acquire().await.ok()?;
            let results = query_itunes(&term, 5).await.ok()?;
            Some((index, results))
        }));
    }

    for task in tasks {
        if let Ok(Some((index, results))) = task.await {
            if let Some(item) = items.get_mut(index) {
                if let Some(matched) = results.iter().find(|result| itunes_result_matches(item, result)) {
                    apply_itunes_match(item, matched);
                }
            }
        }
    }
}

/// Completes a single item with the metadata of a matching iTunes song, if there is one.
/// Returns whether iTunes could be asked, so that a failed lookup can be repeated later.
pub async fn enrich_item(item: &mut MusicItem) -> bool {
    let term = format!("{} {}", strip_brackets(&item.title).trim(), item.artist);
    let Ok(results) = query_itunes(&term, 5).await else { return false; };
    if let Some(matched) = results.iter().find(|result| itunes_result_matches(item, result)) {
        apply_itunes_match(item, matched);
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn matches_itunes_with_normalized_title_and_duration() {
        let item = MusicItem {
            video_id: "ApXoWvfEYVU".into(),
            title: "Sunflower (Spider-Man: Into the Spider-Verse)".into(),
            artist: "Post Malone & Swae Lee".into(),
            artists: Vec::new(),
            album: "Single".into(),
            duration: "2:38".into(),
            thumbnail: String::new(),
            browse_id: None,
            year: None,
            release_date: None,
            genre: None,
            itunes_track_id: None,
            is_explicit: false,
        };
        let itunes = json!({
            "trackName": "Sunflower (Spider-Man: Into the Spider-Verse)",
            "artistName": "Post Malone & Swae Lee",
            "collectionName": "Hollywood's Bleeding",
            "trackTimeMillis": 158000,
            "artworkUrl100": "https://is1-ssl.mzstatic.com/image/thumb/100x100bb.jpg"
        });
        assert!(itunes_result_matches(&item, &itunes));

        let wrong_duration = json!({
            "trackName": "Sunflower",
            "artistName": "Post Malone",
            "trackTimeMillis": 300000
        });
        assert!(!itunes_result_matches(&item, &wrong_duration));
    }
}
