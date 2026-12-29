//! Commands behind the Discover page.

use reqwest::header::{CONTENT_RANGE, RANGE};
use reqwest::StatusCode;
use serde::Serialize;
use std::time::Duration;
use tauri::ipc::Response;

use crate::audio_response::{encode_audio, AudioInfo, MAX_AUDIO_BYTES};
use crate::innertube::{self, MusicItem, PlaylistInfo, UNKNOWN_ALBUM, UNKNOWN_ARTIST, UNKNOWN_TITLE};
use crate::{http, itunes, ytdlp};

const TOO_LARGE: &str = "This track is too large to store in the offline library.";
const RANGE_BYTES: usize = 8 * 1024 * 1024;
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(10 * 60);

#[tauri::command]
pub async fn innertube_search(query: String) -> Result<Vec<MusicItem>, String> {
    let mut items = innertube::search(&query).await?;
    itunes::enrich(query.trim(), &mut items).await;
    Ok(items)
}

#[tauri::command]
pub async fn innertube_playlist(playlist_id: String) -> Result<PlaylistInfo, String> {
    innertube::playlist(&playlist_id).await
}

#[tauri::command]
pub async fn innertube_lyrics(video_id: String) -> Result<serde_json::Value, String> {
    innertube::lyrics(&video_id).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedMetadata {
    #[serde(flatten)]
    item: MusicItem,
    /// Whether every source answered. Gaps are final then, and may be filled later otherwise.
    is_final: bool,
}

/// What is already known about a song, for when YouTube Music cannot be asked.
fn song_from_hints(video_id: &str, title: String, artist: Option<String>) -> MusicItem {
    MusicItem {
        video_id: video_id.to_string(),
        title,
        artist: artist.unwrap_or_else(|| UNKNOWN_ARTIST.to_string()),
        artists: Vec::new(),
        album: UNKNOWN_ALBUM.to_string(),
        duration: String::new(),
        thumbnail: String::new(),
        browse_id: None,
        year: None,
        release_date: None,
        genre: None,
        itunes_track_id: None,
        is_explicit: false,
    }
}

/// Collects the details of a song from YouTube Music and fills gaps with iTunes.
#[tauri::command]
pub async fn innertube_resolve_metadata(
    video_id: String,
    title_hint: Option<String>,
    artist_hint: Option<String>,
) -> Result<ResolvedMetadata, String> {
    let title_hint = title_hint.filter(|title| !title.is_empty() && title != UNKNOWN_TITLE);
    let (mut item, is_known) = match (innertube::song(&video_id).await, title_hint) {
        (Ok(item), _) => (item, true),
        (Err(_), Some(title)) => (song_from_hints(&video_id, title, artist_hint), false),
        (Err(error), None) => return Err(error),
    };

    if item.album == UNKNOWN_ALBUM {
        // The queue omits the album of music videos. Other results of the search can be
        // covers or remixes, so only the same video counts.
        let results = innertube::search(&format!("{} {}", item.title, item.artist)).await.unwrap_or_default();
        if let Some(found) = results.into_iter().find(|found| found.video_id == video_id) {
            item.album = found.album;
            item.year = item.year.or(found.year);
            if !found.thumbnail.is_empty() {
                item.thumbnail = found.thumbnail;
            }
        }
    }

    let is_enriched = itunes::enrich_item(&mut item).await;
    if item.thumbnail.is_empty() {
        item.thumbnail = format!("https://i.ytimg.com/vi/{video_id}/hqdefault.jpg");
    }
    Ok(ResolvedMetadata { item, is_final: is_known && is_enriched })
}

#[tauri::command]
pub async fn ytdlp_status() -> ytdlp::YtdlpStatus {
    ytdlp::status().await
}

#[tauri::command]
pub async fn ytdlp_download(
    app: tauri::AppHandle,
    options: ytdlp::YtdlpDownloadOptions,
) -> Result<Response, String> {
    ytdlp::download_audio(&app, options).await.map(Response::new)
}

/// Total size from a `Content-Range` header such as `bytes 0-99/1234`.
fn parse_total_size(content_range: &str) -> Option<usize> {
    content_range.rsplit_once('/')?.1.parse().ok()
}

/// YouTube slows down whoever requests a whole file at once, so it is read in parts.
async fn fetch_in_ranges(url: &str, user_agent: Option<&str>) -> Result<Vec<u8>, String> {
    let mut audio = Vec::new();
    loop {
        let range = format!("bytes={}-{}", audio.len(), audio.len() + RANGE_BYTES - 1);
        let request = http::client().get(url).header(RANGE, range);
        // The request has to look like it comes from the client which was given the URL.
        let request = request
            .header(reqwest::header::REFERER, "https://music.youtube.com/")
            .header(reqwest::header::ORIGIN, "https://music.youtube.com");
        let request = match user_agent {
            Some(user_agent) => request.header(reqwest::header::USER_AGENT, user_agent),
            None => request,
        };
        let mut response = request
            .timeout(DOWNLOAD_TIMEOUT)
            .send()
            .await
            .map_err(|error| format!("Could not start the audio download: {error}"))?;
        if !response.status().is_success() {
            return Err(format!("Audio download failed: HTTP {}", response.status()));
        }
        // A server without support for ranges answers with the whole file.
        let total = Some(&response)
            .filter(|response| response.status() == StatusCode::PARTIAL_CONTENT)
            .and_then(|response| response.headers().get(CONTENT_RANGE)?.to_str().ok())
            .and_then(parse_total_size);
        if total.is_some_and(|total| total > MAX_AUDIO_BYTES) {
            return Err(TOO_LARGE.into());
        }
        let received = audio.len();
        while let Some(chunk) = response.chunk().await.map_err(|error| error.to_string())? {
            if audio.len() + chunk.len() > MAX_AUDIO_BYTES {
                return Err(TOO_LARGE.into());
            }
            audio.extend_from_slice(&chunk);
        }
        match total {
            Some(total) if audio.len() < total => {
                if audio.len() == received {
                    return Err("The audio download ended early.".into());
                }
            }
            _ => return Ok(audio),
        }
    }
}

#[tauri::command]
pub async fn download_track_bytes(video_id: String) -> Result<Response, String> {
    let mut player = innertube::player(&video_id).await?;
    let stream_url = player.audio_url.clone().ok_or_else(|| {
        "YouTube Music did not provide a directly accessible audio stream for this track.".to_string()
    })?;
    let first_attempt = tokio::time::timeout(
        DOWNLOAD_TIMEOUT,
        fetch_in_ranges(&stream_url, player.user_agent),
    )
    .await
    .map_err(|_| "The audio download timed out.".to_string())?;
    let audio = match first_attempt {
        Ok(audio) => audio,
        Err(error) if error.contains("HTTP 403") && player.user_agent != Some("com.google.android.youtube/20.10.38 (Linux; U; Android 11) gzip") => {
            // Signed WEB_REMIX URLs can be rejected by Google's media CDN. Request
            // a fresh Android-client URL and restart the range transfer from byte 0.
            player = innertube::player_android(&video_id).await?;
            let android_url = player.audio_url.as_deref().ok_or_else(|| {
                "YouTube rejected the web audio URL and did not provide an Android audio stream.".to_string()
            })?;
            tokio::time::timeout(
                DOWNLOAD_TIMEOUT,
                fetch_in_ranges(android_url, player.user_agent),
            )
            .await
            .map_err(|_| "The Android audio download timed out.".to_string())??
        }
        Err(error) => return Err(error),
    };
    if audio.is_empty() {
        return Err("The audio source returned an empty file.".into());
    }
    let info = AudioInfo {
        duration_seconds: player.duration_seconds,
        mime_type: player.mime_type.unwrap_or_else(|| "audio/mp4".to_string()),
        extension: None,
        saved_path: None,
    };
    encode_audio(&info, &audio).map(Response::new)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_total_size_of_a_range() {
        assert_eq!(parse_total_size("bytes 0-99/1234"), Some(1234));
        assert_eq!(parse_total_size("bytes 0-99/*"), None);
        assert_eq!(parse_total_size("invalid"), None);
    }
}
