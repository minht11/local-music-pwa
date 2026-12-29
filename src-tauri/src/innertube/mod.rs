//! Client of the private API behind music.youtube.com.

mod client;
mod parse;
mod playlist;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use serde_json::{json, Value};

use client::post;
use parse::{parse_queue_song, parse_search_items, walk};

pub use parse::{MusicItem, UNKNOWN_ALBUM, UNKNOWN_ARTIST, UNKNOWN_TITLE};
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
