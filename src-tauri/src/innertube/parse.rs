use serde::Serialize;
use serde_json::Value;

pub const UNKNOWN_TITLE: &str = "Unknown title";
pub const UNKNOWN_ARTIST: &str = "Unknown artist";
/// Placeholder shown for songs without a known album.
pub const UNKNOWN_ALBUM: &str = "Single";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MusicItem {
    pub video_id: String,
    pub title: String,
    pub artist: String,
    /// Separate names behind `artist`, empty when the source did not tell them apart.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub artists: Vec<String>,
    pub album: String,
    pub duration: String,
    pub thumbnail: String,
    pub browse_id: Option<String>,
    pub year: Option<String>,
    pub release_date: Option<String>,
    pub genre: Option<String>,
    pub itunes_track_id: Option<u64>,
    pub is_explicit: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchEntity {
    pub id: String,
    pub title: String,
    pub subtitle: String,
    pub thumbnail: String,
}

pub fn walk<'a>(value: &'a Value, key: &str, output: &mut Vec<&'a Value>) {
    match value {
        Value::Object(map) => {
            if let Some(found) = map.get(key) { output.push(found); }
            for child in map.values() { walk(child, key, output); }
        }
        Value::Array(items) => for child in items { walk(child, key, output); },
        _ => {}
    }
}

pub fn runs_text(value: &Value) -> String {
    value.get("runs").and_then(Value::as_array)
        .map(|runs| runs.iter().filter_map(|run| run.get("text").and_then(Value::as_str)).collect::<Vec<_>>().join(""))
        .or_else(|| value.get("simpleText").and_then(Value::as_str).map(str::to_string))
        .unwrap_or_default()
}

fn is_noise_metadata_part(part: &str) -> bool {
    let lower = part.trim().to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "song" | "video" | "ep" | "album" | "single" | "podcast" | "episode"
    ) || lower.ends_with(" plays")
        || lower.ends_with(" play")
        || lower.ends_with(" views")
        || lower.ends_with(" view")
        || lower.ends_with(" listeners")
        || lower.ends_with(" likes")
        || lower.ends_with(" like")
}

fn is_duration_part(part: &str) -> bool {
    let segments: Vec<&str> = part.trim().split(':').collect();
    (2..=3).contains(&segments.len())
        && segments.iter().all(|s| !s.is_empty() && s.chars().all(|c| c.is_ascii_digit()))
}

fn is_year_part(part: &str) -> bool {
    let trimmed = part.trim();
    trimmed.len() == 4
        && trimmed.chars().all(|c| c.is_ascii_digit())
        && (trimmed.starts_with("19") || trimmed.starts_with("20"))
}

fn upgrade_thumbnail_url(url: &str) -> String {
    if url.contains("googleusercontent.com") || url.contains("ggpht.com") {
        if let Some(eq_idx) = url.rfind('=') {
            let suffix = &url[eq_idx..];
            if suffix.contains("-w") || suffix.contains("=w") || suffix.contains("=s") {
                return format!("{}=w544-h544-l90-rj", &url[..eq_idx]);
            }
        }
    }
    url.to_string()
}

pub fn extract_best_thumbnail(renderer: &Value) -> String {
    let direct_paths = [
        "/thumbnail/musicThumbnailRenderer/thumbnail/thumbnails",
        "/thumbnailRenderer/musicThumbnailRenderer/thumbnail/thumbnails",
        "/thumbnail/thumbnails",
    ];
    for path in direct_paths {
        if let Some(list) = renderer.pointer(path).and_then(Value::as_array) {
            if let Some(url) = list
                .iter()
                .max_by_key(|thumb| thumb.get("width").and_then(Value::as_u64).unwrap_or(0))
                .and_then(|thumb| thumb.get("url").and_then(Value::as_str))
            {
                return upgrade_thumbnail_url(url);
            }
        }
    }

    let mut thumbnails = Vec::new();
    walk(renderer, "thumbnails", &mut thumbnails);
    thumbnails
        .iter()
        .filter_map(|value| value.as_array())
        .flat_map(|values| values.iter())
        .max_by_key(|thumb| thumb.get("width").and_then(Value::as_u64).unwrap_or(0))
        .and_then(|value| value.get("url").and_then(Value::as_str))
        .map(upgrade_thumbnail_url)
        .unwrap_or_default()
}

const PART_SEPARATORS: [&str; 2] = ["•", "·"];
const ARTIST_JOINERS: [&str; 8] = [",", "&", "and", "x", "feat.", "ft.", "with", ", &"];

fn clean_artist(name: &str) -> &str {
    name.trim().trim_end_matches(" - Topic").trim_end_matches(" - VEVO")
}

fn links_to_artist(run: &Value) -> bool {
    let Some(endpoint) = run.pointer("/navigationEndpoint/browseEndpoint") else { return false; };
    endpoint.get("browseId").and_then(Value::as_str).is_some_and(|id| id.starts_with("UC"))
        || endpoint.pointer("/browseEndpointContextSupportedConfigs/browseEndpointContextMusicConfig/pageType")
            .and_then(Value::as_str) == Some("MUSIC_PAGE_TYPE_ARTIST")
}

/// Splits the credit `artist` the way YouTube Music does, one text run per artist. Only
/// trusted when a run links to an artist, since a name may contain a joiner itself.
fn parse_artists(text: &Value, artist: &str) -> Vec<String> {
    let Some(runs) = text.get("runs").and_then(Value::as_array) else { return Vec::new(); };
    let run_text = |run: &Value| run.get("text").and_then(Value::as_str).unwrap_or_default().to_string();
    runs.split(|run| PART_SEPARATORS.contains(&run_text(run).trim()))
        .find(|part| clean_artist(&part.iter().map(run_text).collect::<String>()) == artist)
        .filter(|part| part.iter().any(links_to_artist))
        .map(|part| {
            part.iter()
                .map(run_text)
                .map(|name| clean_artist(&name).to_string())
                .filter(|name| !name.is_empty() && !ARTIST_JOINERS.contains(&name.as_str()))
                .collect()
        })
        .unwrap_or_default()
}

pub fn parse_item(renderer: &Value) -> Option<MusicItem> {
    let columns = renderer.get("flexColumns").and_then(Value::as_array);
    let title = columns
        .and_then(|columns| columns.first())
        .and_then(|column| column.pointer("/musicResponsiveListItemFlexColumnRenderer/text"))
        .map(runs_text)
        .filter(|value| !value.trim().is_empty())
        .or_else(|| renderer.pointer("/title/runs/0/text").and_then(Value::as_str).map(str::to_string))
        .or_else(|| renderer.pointer("/title/simpleText").and_then(Value::as_str).map(str::to_string))
        .or_else(|| renderer.pointer("/musicTwoRowItemRenderer/title/runs/0/text").and_then(Value::as_str).map(str::to_string))?;
    if title.trim().is_empty() { return None; }

    let mut video_ids = Vec::new();
    walk(renderer, "videoId", &mut video_ids);
    let video_id = renderer.pointer("/playlistItemData/videoId").and_then(Value::as_str)
        .or_else(|| renderer.pointer("/navigationEndpoint/watchEndpoint/videoId").and_then(Value::as_str))
        .or_else(|| renderer.pointer("/overlay/musicItemThumbnailOverlayRenderer/content/musicPlayButtonRenderer/playNavigationEndpoint/watchEndpoint/videoId").and_then(Value::as_str))
        .or_else(|| video_ids.into_iter().find_map(Value::as_str))?;

    let metadata_text = columns
        .and_then(|columns| columns.get(1))
        .map(|column| &column["musicResponsiveListItemFlexColumnRenderer"]["text"])
        .filter(|text| !runs_text(text).trim().is_empty())
        .or_else(|| renderer.get("subtitle"))
        .or_else(|| renderer.get("longBylineText"))
        .or_else(|| renderer.get("shortBylineText"))
        .unwrap_or(&Value::Null);
    let metadata = runs_text(metadata_text);

    let mut extracted_duration = String::new();
    let mut extracted_year: Option<String> = None;
    let mut clean_parts: Vec<&str> = Vec::new();

    for raw_part in metadata.split(" • ").flat_map(|s| s.split(" · ")) {
        let part = raw_part.trim();
        if part.is_empty() || is_noise_metadata_part(part) {
            continue;
        }
        if is_duration_part(part) {
            if extracted_duration.is_empty() {
                extracted_duration = part.to_string();
            }
            continue;
        }
        if is_year_part(part) {
            if extracted_year.is_none() {
                extracted_year = Some(part.to_string());
            }
            continue;
        }
        clean_parts.push(part);
    }

    let artist = clean_artist(clean_parts.first().copied().unwrap_or(UNKNOWN_ARTIST)).to_string();
    let artists = parse_artists(metadata_text, &artist);
    let album = clean_parts.get(1).copied().unwrap_or(UNKNOWN_ALBUM).to_string();

    let duration = renderer.get("fixedColumns").and_then(Value::as_array)
        .and_then(|values| values.first())
        .map(|value| runs_text(&value["musicResponsiveListItemFixedColumnRenderer"]["text"]))
        .filter(|value| !value.is_empty())
        .or_else(|| renderer.get("lengthText").map(runs_text))
        .or_else(|| renderer.get("duration").map(runs_text))
        .filter(|value| !value.is_empty())
        .unwrap_or(extracted_duration);

    let thumbnail = extract_best_thumbnail(renderer);
    let browse_id = renderer.pointer("/navigationEndpoint/browseEndpoint/browseId")
        .and_then(Value::as_str).map(str::to_string);

    let mut explicit_badges = Vec::new();
    walk(renderer, "musicExplicitBadgeRenderer", &mut explicit_badges);
    let mut accessibility = Vec::new();
    walk(renderer, "accessibilityData", &mut accessibility);
    let is_explicit = !explicit_badges.is_empty() || accessibility.iter().any(|data| {
        data.get("label").and_then(Value::as_str)
            .is_some_and(|label| label.eq_ignore_ascii_case("explicit"))
    });

    Some(MusicItem {
        video_id: video_id.to_string(),
        title,
        artist,
        artists,
        album,
        duration,
        thumbnail,
        browse_id,
        year: extracted_year,
        release_date: None,
        genre: None,
        itunes_track_id: None,
        is_explicit,
    })
}

/// Finds the row of one video in a `next` response, which may also list related songs.
pub fn parse_queue_song(response: &Value, video_id: &str) -> Option<MusicItem> {
    let mut renderers = Vec::new();
    walk(response, "playlistPanelVideoRenderer", &mut renderers);
    renderers.into_iter().filter_map(parse_item).find(|item| item.video_id == video_id)
}

pub fn parse_search_items(response: &Value) -> Vec<MusicItem> {
    let mut renderers = Vec::new();
    walk(response, "musicResponsiveListItemRenderer", &mut renderers);
    // Some YouTube Music shelves use compact two-row song cards instead of
    // responsive list rows. They still carry a playable videoId.
    walk(response, "musicTwoRowItemRenderer", &mut renderers);

    let mut items = Vec::new();
    for renderer in renderers {
        if let Some(item) = parse_item(renderer) {
            let title = item.title.to_lowercase();
            let album = item.album.to_lowercase();
            let chart_terms = [
                "top 100", "top 50", "top songs", "global top", "worldwide",
                "global chart", "viral chart", "music chart", "daily chart",
                "weekly chart", "charts", "playlist", "mix", "radio",
            ];
            if chart_terms.iter().any(|term| title.contains(term) || album.contains(term)) {
                continue;
            }
            if !items.iter().any(|existing: &MusicItem| existing.video_id == item.video_id) {
                items.push(item);
            }
        }
    }
    items
}

pub fn parse_search_entities(response: &Value, kind: &str) -> Vec<SearchEntity> {
    let mut renderers = Vec::new();
    walk(response, "musicTwoRowItemRenderer", &mut renderers);
    walk(response, "musicResponsiveListItemRenderer", &mut renderers);

    let mut seen = std::collections::HashSet::new();
    renderers
        .into_iter()
        .filter_map(|renderer| {
            let title = renderer
                .get("title")
                .map(runs_text)
                .filter(|title| !title.trim().is_empty())
                .or_else(|| {
                    renderer
                        .pointer("/flexColumns/0/musicResponsiveListItemFlexColumnRenderer/text")
                        .map(runs_text)
                })
                .unwrap_or_default();
            if title.trim().is_empty() {
                return None;
            }

            let mut browse_endpoints = Vec::new();
            walk(renderer, "browseEndpoint", &mut browse_endpoints);
            let browse_id = renderer
                .pointer("/navigationEndpoint/browseEndpoint/browseId")
                .and_then(Value::as_str)
                .or_else(|| {
                    browse_endpoints
                        .iter()
                        .find_map(|endpoint| endpoint.get("browseId").and_then(Value::as_str))
                });
            let mut watch_endpoints = Vec::new();
            walk(renderer, "watchEndpoint", &mut watch_endpoints);
            let playlist_id = renderer
                .pointer("/navigationEndpoint/watchEndpoint/playlistId")
                .and_then(Value::as_str)
                .or_else(|| {
                    let endpoint_id = watch_endpoints.iter().find_map(|endpoint| {
                        endpoint.get("playlistId").and_then(Value::as_str)
                    });
                    endpoint_id.or_else(|| {
                        let id = browse_id?;
                        (id.starts_with("VL") || id.starts_with("PL")).then_some(id)
                    })
                });
            let id = if kind == "playlists" {
                playlist_id
            } else {
                browse_id
            }?;
            let id = if kind == "playlists" {
                id.strip_prefix("VL").unwrap_or(id)
            } else {
                id
            };
            let mut music_configs = Vec::new();
            walk(renderer, "browseEndpointContextMusicConfig", &mut music_configs);
            let page_type = music_configs
                .iter()
                .find_map(|config| config.get("pageType").and_then(Value::as_str));
            let valid_kind = match kind {
                "artists" => {
                    id.starts_with("UC") || page_type == Some("MUSIC_PAGE_TYPE_ARTIST")
                }
                "albums" => {
                    id.starts_with("MPRE") || page_type == Some("MUSIC_PAGE_TYPE_ALBUM")
                }
                "playlists" => playlist_id.is_some(),
                _ => false,
            };
            if !valid_kind {
                return None;
            }
            if !seen.insert(id.to_string()) {
                return None;
            }

            let subtitle = renderer
                .get("subtitle")
                .or_else(|| renderer.get("longBylineText"))
                .or_else(|| {
                    renderer.pointer(
                        "/flexColumns/1/musicResponsiveListItemFlexColumnRenderer/text",
                    )
                })
                .map(runs_text)
                .unwrap_or_default();

            Some(SearchEntity {
                id: id.to_string(),
                title,
                subtitle,
                thumbnail: extract_best_thumbnail(renderer),
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_sparse_playable_song_rows_without_duration() {
        let response = json!({
            "musicShelfRenderer": {
                "contents": [{
                    "musicResponsiveListItemRenderer": {
                        "flexColumns": [
                            {"musicResponsiveListItemFlexColumnRenderer": {"text": {"runs": [{"text": "STFU"}]}}},
                            {"musicResponsiveListItemFlexColumnRenderer": {"text": {"runs": [{"text": "Drake"}]}}}
                        ],
                        "playlistItemData": {"videoId": "video-123"}
                    }
                }]
            }
        });
        let songs = parse_search_items(&response);
        assert_eq!(songs.len(), 1);
        assert_eq!(songs[0].video_id, "video-123");
        assert_eq!(songs[0].title, "STFU");
        assert_eq!(songs[0].artist, "Drake");
        assert_eq!(songs[0].duration, "");
    }

    #[test]
    fn parses_two_row_song_cards() {
        let response = json!({
            "musicTwoRowItemRenderer": {
                "title": {"runs": [{"text": "Example Song"}]},
                "subtitle": {"runs": [{"text": "Example Artist"}, {"text": " • "}, {"text": "Example Album"}]},
                "navigationEndpoint": {"watchEndpoint": {"videoId": "video-456"}}
            }
        });
        let songs = parse_search_items(&response);
        assert_eq!(songs.len(), 1);
        assert_eq!(songs[0].video_id, "video-456");
        assert_eq!(songs[0].title, "Example Song");
        assert_eq!(songs[0].artist, "Example Artist");
        assert_eq!(songs[0].album, "Example Album");
    }

    #[test]
    fn parses_artist_search_entities() {
        let response = json!({
            "musicTwoRowItemRenderer": {
                "title": {"runs": [{"text": "Example Artist"}]},
                "subtitle": {"runs": [{"text": "Artist"}]},
                "navigationEndpoint": {"browseEndpoint": {"browseId": "UCartist"}},
                "thumbnail": {
                    "thumbnails": [{"url": "https://yt3.ggpht.com/artist=s512", "width": 512}]
                }
            }
        });

        let entities = parse_search_entities(&response, "artists");
        assert_eq!(entities.len(), 1);
        assert_eq!(entities[0].id, "UCartist");
        assert_eq!(entities[0].title, "Example Artist");
    }

    #[test]
    fn parses_playlist_ids_from_playlist_results() {
        let response = json!({
            "contents": [
                {"musicTwoRowItemRenderer": {
                    "title": {"simpleText": "Road Trip"},
                    "subtitle": {"simpleText": "Playlist"},
                    "navigationEndpoint": {"watchEndpoint": {"playlistId": "PL1234567890"}}
                }},
                {"musicTwoRowItemRenderer": {
                    "title": {"simpleText": "Morning Drive"},
                    "navigationEndpoint": {"browseEndpoint": {"browseId": "VLPLabcdefghij"}}
                }}
            ]
        });

        let entities = parse_search_entities(&response, "playlists");
        assert_eq!(entities.len(), 2);
        assert_eq!(entities[0].id, "PL1234567890");
        assert_eq!(entities[1].id, "PLabcdefghij");
    }

    #[test]
    fn parses_media_type_and_play_count_without_corrupting_artist_or_album() {
        let response = json!({
            "musicShelfRenderer": {
                "contents": [{
                    "musicResponsiveListItemRenderer": {
                        "flexColumns": [
                            {"musicResponsiveListItemFlexColumnRenderer": {"text": {"runs": [{"text": "Sunflower (Spider-Man: Into the Spider-Verse)"}]}}},
                            {"musicResponsiveListItemFlexColumnRenderer": {"text": {"runs": [
                                {"text": "Song"}, {"text": " • "},
                                {"text": "Post Malone & Swae Lee"}, {"text": " • "},
                                {"text": "Spider-Man: Into the Spider-Verse"}, {"text": " • "},
                                {"text": "2.1B plays"}, {"text": " • "},
                                {"text": "2:38"}
                            ]}}}
                        ],
                        "thumbnail": {
                            "musicThumbnailRenderer": {
                                "thumbnail": {
                                    "thumbnails": [
                                        {"url": "https://lh3.googleusercontent.com/abc=w60-h60-l90-rj", "width": 60, "height": 60},
                                        {"url": "https://lh3.googleusercontent.com/abc=w120-h120-l90-rj", "width": 120, "height": 120}
                                    ]
                                }
                            }
                        },
                        "playlistItemData": {"videoId": "ApXoWvfEYVU"}
                    }
                }]
            }
        });
        let songs = parse_search_items(&response);
        assert_eq!(songs.len(), 1);
        assert_eq!(songs[0].artist, "Post Malone & Swae Lee");
        assert_eq!(songs[0].album, "Spider-Man: Into the Spider-Verse");
        assert_eq!(songs[0].duration, "2:38");
        assert_eq!(songs[0].thumbnail, "https://lh3.googleusercontent.com/abc=w544-h544-l90-rj");
    }

    #[test]
    fn parses_the_current_queue_row() {
        let response = json!({"playlistPanelVideoRenderer": {
            "title": {"runs": [{"text": "Sunflower"}]},
            "longBylineText": {"runs": [
                {"text": "Post Malone", "navigationEndpoint": {"browseEndpoint": {"browseId": "UC1"}}},
                {"text": " & "},
                {"text": "Swae Lee", "navigationEndpoint": {"browseEndpoint": {"browseId": "UC2"}}},
                {"text": " • "}, {"text": "3.2B views"}, {"text": " • "}, {"text": "18M likes"}
            ]},
            "lengthText": {"runs": [{"text": "2:42"}]},
            "videoId": "ApXoWvfEYVU"
        }});
        let song = parse_queue_song(&response, "ApXoWvfEYVU").unwrap();
        assert_eq!(song.title, "Sunflower");
        assert_eq!(song.artists, ["Post Malone", "Swae Lee"]);
        assert_eq!(song.album, UNKNOWN_ALBUM);
        assert_eq!(song.duration, "2:42");
        assert!(parse_queue_song(&response, "another-id").is_none());
    }

    #[test]
    fn separates_linked_artists() {
        let artist = |name: &str| json!({"text": name, "navigationEndpoint": {"browseEndpoint": {"browseId": "UC123"}}});
        let text = json!({"runs": [
            {"text": "Song"}, {"text": " • "},
            artist("Earth, Wind & Fire"), {"text": ", "}, {"text": "Guest"}, {"text": " & "}, artist("Drake"),
            {"text": " • "}, {"text": "Album"}
        ]});
        assert_eq!(
            parse_artists(&text, "Earth, Wind & Fire, Guest & Drake"),
            ["Earth, Wind & Fire", "Guest", "Drake"]
        );
    }

    #[test]
    fn does_not_guess_artists_without_links() {
        let text = json!({"runs": [{"text": "Simon"}, {"text": " & "}, {"text": "Garfunkel"}]});
        assert!(parse_artists(&text, "Simon & Garfunkel").is_empty());
    }
}
