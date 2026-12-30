//! Client of the private API behind music.youtube.com.

mod client;
mod parse;
mod playlist;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use serde_json::{json, Value};

use client::{post, post_as};
use parse::{
    extract_best_thumbnail, parse_queue_song, parse_search_entities, parse_search_items, runs_text,
    walk,
};

pub use client::AppClient;
pub use parse::{MusicItem, SearchEntity, UNKNOWN_ALBUM, UNKNOWN_ARTIST, UNKNOWN_TITLE};
pub use playlist::{playlist, PlaylistInfo};

pub struct PlayerInfo {
    pub duration_seconds: u64,
    pub audio_url: String,
    pub mime_type: String,
}

/// Apps asked for audio, in order. YouTube answers the web players and the regular Android
/// app with URLs that it refuses to serve (HTTP 403) without a proof-of-origin token, which
/// only its own players can create. The first two are not subject to that. The values follow
/// yt-dlp's `INNERTUBE_CLIENTS`, which is the place to look once YouTube changes this again.
pub const STREAM_CLIENTS: [AppClient; 3] = [
    // Has no videos that are made for kids.
    AppClient {
        name: "VISIONOS",
        version: "1.02",
        id: "101",
        user_agent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
        os_name: "visionOS",
        os_version: "26.5.23O471",
        device_make: Some("Apple"),
        device_model: Some("RealityDevice17,1"),
        android_sdk_version: None,
    },
    AppClient {
        name: "IOS_PRODUCER",
        version: "0.147.945",
        id: "92",
        user_agent: "com.google.ios.youtubeproducer/0.147.945 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)",
        os_name: "iPhone",
        os_version: "18.3.2.22D82",
        device_make: Some("Apple"),
        device_model: Some("iPhone16,2"),
        android_sdk_version: None,
    },
    AppClient {
        name: "ANDROID",
        version: "21.26.364",
        id: "3",
        user_agent: "com.google.android.youtube/21.26.364 (Linux; U; Android 11) gzip",
        os_name: "Android",
        os_version: "11",
        device_make: None,
        device_model: None,
        android_sdk_version: Some(30),
    },
];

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

/// Asks for the audio of a video as the given app. The URL only works with its user agent.
pub async fn player(video_id: &str, app: &AppClient) -> Result<PlayerInfo, String> {
    let response = post_as(app, "player", json!({
        "videoId": video_id,
        "playbackContext": { "contentPlaybackContext": { "html5Preference": "HTML5_PREF_WANTS" } },
        "contentCheckOk": true,
        "racyCheckOk": true
    })).await?;
    parse_player_response(&response)
}

/// Prefers the original language over dubs and AAC over Opus: only the former can carry
/// cover art and plays in every web view.
fn audio_format_rank(format: &Value) -> (bool, bool, bool, u64) {
    let is_default = format.pointer("/audioTrack/audioIsDefault").and_then(Value::as_bool).unwrap_or(true);
    let is_compressed = format.get("isDrc").and_then(Value::as_bool).unwrap_or(false);
    let is_mp4 = format.get("mimeType").and_then(Value::as_str).unwrap_or("").starts_with("audio/mp4");
    let bitrate = format.get("bitrate").and_then(Value::as_u64).unwrap_or(0);
    (is_default, !is_compressed, is_mp4, bitrate)
}

fn parse_player_response(response: &Value) -> Result<PlayerInfo, String> {
    let status = response.pointer("/playabilityStatus/status").and_then(Value::as_str).unwrap_or("UNKNOWN");
    if status != "OK" {
        let reason = response.pointer("/playabilityStatus/reason").and_then(Value::as_str).unwrap_or(status);
        return Err(format!("YouTube Music cannot play this track: {reason}"));
    }
    let (format, audio_url) = response.pointer("/streamingData/adaptiveFormats")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|format| format.get("mimeType").and_then(Value::as_str).unwrap_or("").starts_with("audio/"))
        .filter_map(|format| Some((format, format.get("url")?.as_str()?)))
        .max_by_key(|(format, _)| audio_format_rank(format))
        .ok_or("YouTube Music did not provide a directly accessible audio stream for this track.")?;
    Ok(PlayerInfo {
        duration_seconds: response.pointer("/videoDetails/lengthSeconds").and_then(Value::as_str).and_then(|s| s.parse().ok()).unwrap_or(0),
        audio_url: audio_url.to_string(),
        mime_type: format.get("mimeType").and_then(Value::as_str).unwrap_or("audio/mp4").to_string(),
    })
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
    fn selects_the_original_aac_audio() {
        let format = |url: &str, mime: &str, bitrate: u64, is_default: bool| json!({
            "url": url,
            "mimeType": mime,
            "bitrate": bitrate,
            "audioTrack": { "audioIsDefault": is_default }
        });
        let response = json!({
            "playabilityStatus": { "status": "OK" },
            "videoDetails": { "lengthSeconds": "215" },
            "streamingData": { "adaptiveFormats": [
                format("video", "video/mp4", 900_000, true),
                format("opus", "audio/webm; codecs=\"opus\"", 160_000, true),
                format("dub", "audio/mp4", 256_000, false),
                format("low", "audio/mp4", 48_000, true),
                format("aac", "audio/mp4", 128_000, true),
                { "mimeType": "audio/mp4", "bitrate": 999_000, "signatureCipher": "s=1" }
            ] }
        });
        let player = parse_player_response(&response).unwrap();
        assert_eq!(player.audio_url, "aac");
        assert_eq!(player.duration_seconds, 215);
    }

    #[test]
    fn reports_why_there_is_no_audio() {
        let blocked = json!({ "playabilityStatus": { "status": "LOGIN_REQUIRED", "reason": "Sign in to confirm you're not a bot" } });
        assert!(parse_player_response(&blocked).err().unwrap().contains("not a bot"));

        let sabr_only = json!({
            "playabilityStatus": { "status": "OK" },
            "streamingData": { "adaptiveFormats": [{ "mimeType": "audio/mp4" }] }
        });
        assert!(parse_player_response(&sabr_only).err().unwrap().contains("directly accessible"));
    }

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
