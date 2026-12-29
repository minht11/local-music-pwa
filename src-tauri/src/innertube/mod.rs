//! Client of the private API behind music.youtube.com.

mod client;
mod parse;
mod playlist;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use serde_json::{json, Value};

use client::post;
use parse::{
    extract_best_thumbnail, parse_queue_song, parse_search_entities, parse_search_items, runs_text,
    walk,
};

pub use parse::{MusicItem, SearchEntity, UNKNOWN_ALBUM, UNKNOWN_ARTIST, UNKNOWN_TITLE};
pub use playlist::{playlist, PlaylistInfo};

pub struct PlayerInfo {
    pub duration_seconds: u64,
    pub audio_url: Option<String>,
    pub mime_type: Option<String>,
    /// User agent to download `audio_url` with if the Android client issued it.
    pub user_agent: Option<&'static str>,
}

/// Must name the same version as the Android client context in `player`.
const ANDROID_USER_AGENT: &str = "com.google.android.youtube/20.10.38 (Linux; U; Android 11) gzip";

pub async fn search(query: &str) -> Result<Vec<MusicItem>, String> {
    let query = query.trim();
    if query.is_empty() { return Ok(Vec::new()); }

    // Try the Songs-filtered shelf first. Some anonymous WEB_REMIX sessions
    // reject this filter entirely, so a failed request must not abort search.
    let filtered = post("search", json!({
        "query": query,
        "params": "EgWKAQIIAWoKEAoQAxAEEAkQBQ%3D%3D"
    })).await;
    let mut items = filtered.as_ref().map(parse_search_items).unwrap_or_default();

    // Always retry with the unfiltered response when the filtered shelf fails
    // or cannot be decoded into playable songs.
    if items.is_empty() {
        let fallback = post("search", json!({
                "query": query
        })).await.map_err(|fallback_error| {
            match &filtered {
                Err(filtered_error) => format!(
                    "YouTube Music search failed. Filtered request: {filtered_error}. Fallback request: {fallback_error}"
                ),
                Ok(_) => fallback_error,
            }
        })?;
        items = parse_search_items(&fallback);
    }

    Ok(items)
}

pub async fn search_entities(query: &str, kind: &str) -> Result<Vec<SearchEntity>, String> {
    let query = query.trim();
    if query.is_empty() {
        return Ok(Vec::new());
    }

    let params = match kind {
        "artists" => "EgWKAQIgAWoKEAoQAxAEEAkQBQ%3D%3D",
        "albums" => "EgWKAQIYAWoKEAoQAxAEEAkQBQ%3D%3D",
        "playlists" => "EgWKAQIoAWoKEAoQAxAEEAkQBQ%3D%3D",
        _ => return Err(format!("Unsupported YouTube Music search type: {kind}")),
    };
    let filtered = post("search", json!({ "query": query, "params": params })).await;
    if let Ok(response) = &filtered {
        let entities = parse_search_entities(response, kind);
        if !entities.is_empty() {
            return Ok(entities);
        }
    }

    let fallback = post("search", json!({ "query": query }))
        .await
        .map_err(|fallback_error| match filtered {
            Err(filtered_error) => format!(
                "YouTube Music search failed. Filtered request: {filtered_error}. Fallback request: {fallback_error}"
            ),
            Ok(_) => fallback_error,
        })?;

    Ok(parse_search_entities(&fallback, kind))
}

fn normalize_artist_name(value: &str) -> String {
    let normalized = value.trim().to_lowercase();
    normalized
        .strip_suffix(" - topic")
        .unwrap_or(&normalized)
        .trim()
        .to_string()
}

fn find_artist_artwork(response: &Value, artist_name: &str) -> Option<String> {
    let wanted = normalize_artist_name(artist_name);
    let mut renderers = Vec::new();
    walk(response, "musicTwoRowItemRenderer", &mut renderers);

    renderers.into_iter().find_map(|renderer| {
        let title = renderer.get("title").map(runs_text).unwrap_or_default();
        if normalize_artist_name(&title) != wanted {
            return None;
        }

        let artwork = extract_best_thumbnail(renderer);
        let url = reqwest::Url::parse(&artwork).ok()?;
        let host = url.host_str()?.to_ascii_lowercase();
        if url.scheme() == "https"
            && (host.ends_with(".googleusercontent.com") || host.ends_with(".ggpht.com"))
        {
            Some(artwork)
        } else {
            None
        }
    })
}

/// Looks up an artist's YouTube Music profile image by exact artist name.
pub async fn artist_artwork(artist_name: &str) -> Result<Option<String>, String> {
    let artist_name = artist_name.trim();
    if artist_name.is_empty() || artist_name.len() > 200 {
        return Ok(None);
    }

    let filtered = post(
        "search",
        json!({
            "query": artist_name,
            "params": "EgWKAQIgAWoKEAoQAxAEEAkQBQ%3D%3D"
        }),
    )
    .await;
    if let Ok(response) = &filtered {
        if let Some(artwork) = find_artist_artwork(response, artist_name) {
            return Ok(Some(artwork));
        }
    }

    let response = post("search", json!({ "query": artist_name }))
        .await
        .map_err(|fallback_error| match filtered {
            Err(filtered_error) => format!(
                "YouTube Music artist search failed. Filtered request: {filtered_error}. Fallback request: {fallback_error}"
            ),
            Ok(_) => fallback_error,
        })?;

    Ok(find_artist_artwork(&response, artist_name))
}

/// Details of exactly one video. Uses the queue instead of the player, which YouTube
/// guards much more strictly and which knows neither artists nor albums.
pub async fn song(video_id: &str) -> Result<MusicItem, String> {
    let response = post("next", json!({ "videoId": video_id })).await?;
    parse_queue_song(&response, video_id)
        .ok_or_else(|| "YouTube Music has no details for this track.".to_string())
}

pub async fn player(video_id: &str) -> Result<PlayerInfo, String> {
    let web_response = post("player", json!({
        "videoId": video_id,
        "contentCheckOk": true,
        "racyCheckOk": true
    })).await?;

    // WEB_REMIX increasingly returns SABR-only playback data without direct
    // audio URLs. Try the Android InnerTube client as a fallback, which often
    // exposes regular adaptive audio formats for desktop downloads.
    let has_direct_audio = |response: &Value| {
        response.pointer("/streamingData/adaptiveFormats")
            .and_then(Value::as_array)
            .is_some_and(|formats| formats.iter().any(|format| {
                format.get("mimeType").and_then(Value::as_str).unwrap_or("").starts_with("audio/")
                    && format.get("url").and_then(Value::as_str).is_some()
            }))
    };

    let mut user_agent = None;
    let response = if has_direct_audio(&web_response) {
        web_response
    } else {
        let android_context = json!({
            "client": {
                "clientName": "ANDROID",
                "clientVersion": "20.10.38",
                "androidSdkVersion": 30,
                "hl": "en",
                "gl": "US"
            }
        });
        post("player", json!({
            "context": android_context,
            "videoId": video_id,
            "contentCheckOk": true,
            "racyCheckOk": true
        })).await.map(|response| {
            user_agent = Some(ANDROID_USER_AGENT);
            response
        }).unwrap_or(web_response)
    };

    parse_player_response(response, user_agent)
}

fn parse_player_response(response: Value, user_agent: Option<&'static str>) -> Result<PlayerInfo, String> {
    let status = response.pointer("/playabilityStatus/status").and_then(Value::as_str).unwrap_or("UNKNOWN");
    if status != "OK" {
        let reason = response.pointer("/playabilityStatus/reason").and_then(Value::as_str).unwrap_or(status);
        return Err(format!("YouTube Music cannot play this track: {reason}"));
    }
    let formats = response.pointer("/streamingData/adaptiveFormats").and_then(Value::as_array).cloned().unwrap_or_default();
    let format = formats.iter().filter(|format| {
        let mime = format.get("mimeType").and_then(Value::as_str).unwrap_or("");
        mime.starts_with("audio/") && format.get("url").and_then(Value::as_str).is_some()
    }).max_by_key(|format| format.get("bitrate").and_then(Value::as_u64).unwrap_or(0));
    let audio_url = format.and_then(|f| f.get("url").and_then(Value::as_str).map(str::to_string));
    let mime_type = format.and_then(|f| f.get("mimeType").and_then(Value::as_str).map(str::to_string));
    let duration_seconds = response.pointer("/videoDetails/lengthSeconds").and_then(Value::as_str).and_then(|s| s.parse().ok()).unwrap_or(0);
    Ok(PlayerInfo { duration_seconds, audio_url, mime_type, user_agent })
}

/// Requests a fresh Android-client stream. Used when a WEB_REMIX URL is rejected by the CDN.
pub async fn player_android(video_id: &str) -> Result<PlayerInfo, String> {
    let android_context = json!({
        "client": {
            "clientName": "ANDROID",
            "clientVersion": "20.10.38",
            "androidSdkVersion": 30,
            "hl": "en",
            "gl": "US"
        }
    });
    let response = post("player", json!({
        "context": android_context,
        "videoId": video_id,
        "contentCheckOk": true,
        "racyCheckOk": true
    })).await?;
    parse_player_response(response, Some(ANDROID_USER_AGENT))
}

pub async fn lyrics(video_id: &str) -> Result<Value, String> {
    let params = BASE64.encode(format!("\n\u{000b}{video_id}"));
    let response = post("get_transcript", json!({ "params": params })).await?;
    let mut groups = Vec::new();
    walk(&response, "transcriptCueGroupRenderer", &mut groups);
    let cues: Vec<Value> = groups.iter().filter_map(|group| {
        let cue = group.pointer("/cues/0/transcriptCueRenderer")?;
        let start = cue.get("startOffsetMs")?.as_str()
            .and_then(|value| value.parse::<u64>().ok())
            .or_else(|| cue.get("startOffsetMs").and_then(Value::as_u64))?;
        let text = cue.pointer("/cue/simpleText").and_then(Value::as_str)
            .unwrap_or("").trim_matches('♪').trim().to_string();
        if text.is_empty() { return None; }
        Some(json!({ "startOffsetMs": start, "text": text }))
    }).collect();
    if cues.is_empty() {
        return Err("YouTube Music has no transcript or synced lyrics for this track.".into());
    }
    Ok(json!({ "videoId": video_id, "cues": cues }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_artwork_for_an_exact_artist_match() {
        let response = json!({
            "musicTwoRowItemRenderer": {
                "title": {"runs": [{"text": "Artist Name"}]},
                "thumbnailRenderer": {
                    "musicThumbnailRenderer": {
                        "thumbnail": {
                            "thumbnails": [{
                                "url": "https://yt3.ggpht.com/artist=s512",
                                "width": 512
                            }]
                        }
                    }
                }
            }
        });

        assert_eq!(
            find_artist_artwork(&response, "Artist Name").as_deref(),
            Some("https://yt3.ggpht.com/artist=w544-h544-l90-rj")
        );
        assert_eq!(find_artist_artwork(&response, "Another Artist"), None);
    }

    #[test]
    fn matches_youtube_topic_artist_names_case_insensitively() {
        let response = json!({
            "musicTwoRowItemRenderer": {
                "title": {"simpleText": "Artist Name - Topic"},
                "thumbnail": {
                    "thumbnails": [{
                        "url": "https://lh3.googleusercontent.com/artist=s512",
                        "width": 512
                    }]
                }
            }
        });

        assert!(find_artist_artwork(&response, "artist name").is_some());
    }
}
