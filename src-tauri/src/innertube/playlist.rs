use serde::Serialize;
use serde_json::{json, Value};

use super::client::post;
use super::parse::{extract_best_thumbnail, parse_item, runs_text, walk, MusicItem};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistInfo {
    pub playlist_id: String,
    pub title: String,
    pub description: String,
    pub thumbnail: String,
    pub tracks: Vec<MusicItem>,
}

fn playlist_header(response: &Value) -> Option<&Value> {
    for key in [
        "musicDetailHeaderRenderer",
        "musicEditablePlaylistDetailHeaderRenderer",
        "musicImmersiveHeaderRenderer",
    ] {
        let mut headers = Vec::new();
        walk(response, key, &mut headers);
        if let Some(header) = headers.into_iter().next() {
            return Some(header);
        }
    }
    None
}

fn playlist_shelves(response: &Value) -> Vec<&Value> {
    let mut shelves = Vec::new();
    for key in ["musicPlaylistShelfRenderer", "musicPlaylistShelfContinuation"] {
        walk(response, key, &mut shelves);
    }
    shelves
}

fn playlist_continuation(response: &Value) -> Option<String> {
    let mut sources = playlist_shelves(response);
    sources.push(response);

    for source in sources {
        let mut commands = Vec::new();
        walk(source, "continuationCommand", &mut commands);
        if let Some(token) = commands.iter().find_map(|command| {
            command.get("token").and_then(Value::as_str).map(str::to_string)
        }) {
            return Some(token);
        }

        let mut next_data = Vec::new();
        walk(source, "nextContinuationData", &mut next_data);
        if let Some(token) = next_data.iter().find_map(|data| {
            data.get("continuation").and_then(Value::as_str).map(str::to_string)
        }) {
            return Some(token);
        }
    }
    None
}

fn parse_playlist_tracks(response: &Value) -> Vec<MusicItem> {
    let mut renderers = Vec::new();
    for shelf in playlist_shelves(response) {
        walk(shelf, "musicResponsiveListItemRenderer", &mut renderers);
    }
    let mut seen = std::collections::HashSet::new();
    renderers.into_iter()
        .filter_map(parse_item)
        .filter(|item| seen.insert(item.video_id.clone()))
        .collect()
}

fn parse_playlist_header(response: &Value) -> (String, String, String) {
    let Some(header) = playlist_header(response) else {
        return ("YouTube Music Playlist".to_string(), String::new(), String::new());
    };
    let title = header.get("title").map(runs_text)
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| "YouTube Music Playlist".to_string());
    let description = header.get("description").map(runs_text).unwrap_or_default();
    let thumbnail = extract_best_thumbnail(header);
    (title, description, thumbnail)
}

pub async fn playlist(playlist_id: &str) -> Result<PlaylistInfo, String> {
    let id = playlist_id.trim();
    if id.len() < 10 || id.len() > 100
        || !id.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '-')
    {
        return Err("Enter a valid public YouTube Music playlist link.".into());
    }

    let browse_id = if id.starts_with("VL") { id.to_string() } else { format!("VL{id}") };
    let mut response = post("browse", json!({ "browseId": browse_id })).await?;

    let (title, description, thumbnail) = parse_playlist_header(&response);
    let mut tracks: Vec<MusicItem> = Vec::new();
    let mut seen_tokens = std::collections::HashSet::new();

    for _ in 0..100 {
        for item in parse_playlist_tracks(&response) {
            if !tracks.iter().any(|existing| existing.video_id == item.video_id) {
                tracks.push(item);
            }
            if tracks.len() >= 5000 { break; }
        }
        if tracks.len() >= 5000 { break; }

        let Some(token) = playlist_continuation(&response) else { break; };
        if !seen_tokens.insert(token.clone()) { break; }

        response = post("browse", json!({ "continuation": token })).await?;
    }

    if tracks.is_empty() {
        return Err("No public tracks were found in that YouTube Music playlist. It may be private or unavailable.".into());
    }

    Ok(PlaylistInfo {
        playlist_id: id.to_string(),
        title,
        description,
        thumbnail,
        tracks,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_public_playlist_metadata_and_track_rows() {
        let response = json!({
            "header": {
                "musicDetailHeaderRenderer": {
                    "title": {"runs": [{"text": "Road Trip"}]},
                    "description": {"runs": [{"text": "Songs for the drive"}]},
                    "thumbnail": {"musicThumbnailRenderer": {"thumbnail": {"thumbnails": [
                        {"url": "https://example.com/cover.jpg", "width": 544}
                    ]}}}
                }
            },
            "contents": [{
                "musicPlaylistShelfRenderer": {
                    "contents": [{
                        "musicResponsiveListItemRenderer": {
                    "flexColumns": [
                        {"musicResponsiveListItemFlexColumnRenderer": {"text": {"runs": [{"text": "Track One"}]}}},
                        {"musicResponsiveListItemFlexColumnRenderer": {"text": {"runs": [{"text": "Artist One"}, {"text": " • "}, {"text": "Album One"}]}}}
                    ],
                    "playlistItemData": {"videoId": "video-123"}
                        }
                    }]
                }
            }]
        });

        let (title, description, thumbnail) = parse_playlist_header(&response);
        let tracks = parse_playlist_tracks(&response);
        assert_eq!(title, "Road Trip");
        assert_eq!(description, "Songs for the drive");
        assert_eq!(thumbnail, "https://example.com/cover.jpg");
        assert_eq!(tracks.len(), 1);
        assert_eq!(tracks[0].video_id, "video-123");
        assert_eq!(tracks[0].title, "Track One");
        assert_eq!(tracks[0].artist, "Artist One");
    }

    #[test]
    fn reads_playlist_continuation_token() {
        let response = json!({
            "continuations": [{
                "nextContinuationData": {"continuation": "next-page-token"}
            }]
        });
        assert_eq!(playlist_continuation(&response).as_deref(), Some("next-page-token"));
    }

    #[test]
    fn reads_continuation_shelf_tracks() {
        let response = json!({
            "continuationContents": {
                "musicPlaylistShelfContinuation": {
                    "contents": [{
                        "musicResponsiveListItemRenderer": {
                            "flexColumns": [{
                                "musicResponsiveListItemFlexColumnRenderer": {
                                    "text": {"runs": [{"text": "Track Two"}]}
                                }
                            }],
                            "playlistItemData": {"videoId": "video-456"}
                        }
                    }]
                }
            }
        });

        let tracks = parse_playlist_tracks(&response);
        assert_eq!(tracks.len(), 1);
        assert_eq!(tracks[0].video_id, "video-456");
        assert_eq!(tracks[0].title, "Track Two");
    }

    #[test]
    fn reads_continuation_token_next_to_playlist_shelf() {
        let response = json!({
            "contents": [{
                "musicPlaylistShelfRenderer": {
                    "contents": []
                }
            }],
            "continuations": [{
                "nextContinuationData": {"continuation": "next-page-token"}
            }]
        });

        assert_eq!(playlist_continuation(&response).as_deref(), Some("next-page-token"));
    }
}
