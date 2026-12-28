use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use reqwest::header::{HeaderMap, HeaderValue, ACCEPT, CONTENT_TYPE, USER_AGENT as USER_AGENT_HEADER};
use serde::Serialize;
use serde_json::{json, Value};
use std::sync::OnceLock;
use std::time::Duration;
use tokio::sync::OnceCell;

pub const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const HOME: &str = "https://music.youtube.com/";
const API: &str = "https://music.youtube.com/youtubei/v1";

static HTTP_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
static CLIENT_CONFIG: OnceCell<ClientConfig> = OnceCell::const_new();

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MusicItem {
    pub video_id: String,
    pub title: String,
    pub artist: String,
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
pub struct PlayerInfo {
    pub video_id: String,
    pub title: String,
    pub duration_seconds: u64,
    pub audio_url: Option<String>,
    pub mime_type: Option<String>,
}

#[derive(Clone)]
struct ClientConfig {
    key: String,
    version: String,
    visitor_data: Option<String>,
}

fn client() -> reqwest::Client {
    HTTP_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent(USER_AGENT)
            .timeout(Duration::from_secs(25))
            .build()
            .expect("valid HTTP client")
    }).clone()
}

async fn config() -> Result<ClientConfig, String> {
    CLIENT_CONFIG.get_or_try_init(|| async {
        let html = client().get(HOME).header("Accept-Language", "en-US,en;q=0.9").send().await
            .map_err(|e| format!("Could not load YouTube Music client config: {e}"))?
            .error_for_status().map_err(|e| e.to_string())?
            .text().await.map_err(|e| e.to_string())?;
        let key = extract_string(&html, "INNERTUBE_API_KEY").ok_or("YouTube Music did not expose its InnerTube API key.")?;
        let version = extract_string(&html, "INNERTUBE_CLIENT_VERSION").ok_or("YouTube Music did not expose its client version.")?;
        let visitor_data = extract_string(&html, "VISITOR_DATA");
        Ok(ClientConfig { key, version, visitor_data })
    }).await.cloned()
}

fn extract_string(source: &str, key: &str) -> Option<String> {
    let needle = format!("\"{key}\":\"");
    let start = source.find(&needle)? + needle.len();
    let tail = &source[start..];
    let end = tail.find('"')?;
    Some(tail[..end].to_string())
}

fn context(cfg: &ClientConfig) -> Value {
    let mut client = json!({
        "clientName": "WEB_REMIX",
        "clientVersion": cfg.version,
        "hl": "en",
        "gl": "US"
    });
    if let Some(visitor) = &cfg.visitor_data {
        client["visitorData"] = json!(visitor);
    }
    json!({ "client": client })
}

async fn post(endpoint: &str, body: Value, cfg: &ClientConfig) -> Result<Value, String> {
    let url = format!("{API}/{endpoint}?key={}&prettyPrint=false", cfg.key);
    let mut headers = HeaderMap::new();
    headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    headers.insert("x-goog-api-format-version", HeaderValue::from_static("1"));
    headers.insert(ACCEPT, HeaderValue::from_static("*/*"));
    headers.insert(USER_AGENT_HEADER, HeaderValue::from_static(USER_AGENT));
    headers.insert("x-origin", HeaderValue::from_static("https://music.youtube.com"));
    headers.insert("referer", HeaderValue::from_static(HOME));
    headers.insert("x-youtube-client-name", HeaderValue::from_static("67"));
    headers.insert("x-youtube-client-version", HeaderValue::from_str(&cfg.version).map_err(|e| e.to_string())?);
    let response = client().post(url).headers(headers).json(&body).send().await
        .map_err(|e| format!("InnerTube {endpoint} request failed: {e}"))?;
    let status = response.status();
    let value: Value = response.json().await.map_err(|e| format!("InnerTube returned invalid JSON: {e}"))?;
    if !status.is_success() {
        let reason = value.pointer("/error/message").and_then(Value::as_str).unwrap_or("request rejected");
        return Err(format!("InnerTube {endpoint} returned HTTP {status}: {reason}"));
    }
    Ok(value)
}

fn walk<'a>(value: &'a Value, key: &str, output: &mut Vec<&'a Value>) {
    match value {
        Value::Object(map) => {
            if let Some(found) = map.get(key) { output.push(found); }
            for child in map.values() { walk(child, key, output); }
        }
        Value::Array(items) => for child in items { walk(child, key, output); },
        _ => {}
    }
}

fn runs_text(value: &Value) -> String {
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

fn extract_best_thumbnail(renderer: &Value) -> String {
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

fn parse_item(renderer: &Value) -> Option<MusicItem> {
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

    let metadata = columns
        .and_then(|columns| columns.get(1))
        .map(|column| runs_text(&column["musicResponsiveListItemFlexColumnRenderer"]["text"]))
        .filter(|value| !value.trim().is_empty())
        .or_else(|| renderer.get("subtitle").map(runs_text))
        .or_else(|| renderer.get("longBylineText").map(runs_text))
        .or_else(|| renderer.get("shortBylineText").map(runs_text))
        .unwrap_or_default();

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

    let artist = clean_parts
        .first()
        .copied()
        .unwrap_or("Unknown artist")
        .trim_end_matches(" - Topic")
        .trim_end_matches(" - VEVO")
        .to_string();
    let album = clean_parts.get(1).copied().unwrap_or("Single").to_string();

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

    if item.album.is_empty() || item.album == "Single" || normalize_title_for_match(&item.album) == normalize_title_for_match(&item.title) {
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

async fn query_itunes(term: &str, limit: usize) -> Vec<Value> {
    let url = format!(
        "https://itunes.apple.com/search?term={}&entity=song&limit={}&country=us",
        urlencoding::encode(term),
        limit
    );
    let response = match client().get(url).timeout(Duration::from_secs(4)).send().await {
        Ok(response) if response.status().is_success() => response,
        _ => return Vec::new(),
    };
    let payload: Value = match response.json().await {
        Ok(payload) => payload,
        Err(_) => return Vec::new(),
    };
    payload
        .get("results")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}

async fn enrich_with_itunes(query: &str, items: &mut [MusicItem]) {
    let is_generic_chart = query.eq_ignore_ascii_case("top songs") || query.eq_ignore_ascii_case("trending");
    if !is_generic_chart {
        let batch_results = query_itunes(query, 30).await;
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
        if item.itunes_track_id.is_some() || item.artist == "Unknown artist" {
            continue;
        }
        let clean_title = strip_brackets(&item.title);
        let primary_artist = item.artist.split([',', '&']).next().unwrap_or(&item.artist).trim().to_string();
        let term = format!("{} {}", clean_title.trim(), primary_artist);
        let sem = semaphore.clone();
        tasks.push(tokio::spawn(async move {
            let _permit = sem.acquire().await.ok()?;
            let results = query_itunes(&term, 5).await;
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

pub async fn resolve_item_metadata(video_id: &str, title_hint: Option<&str>, artist_hint: Option<&str>) -> Result<MusicItem, String> {
    let info = player(video_id).await?;
    let title = if !info.title.is_empty() {
        info.title
    } else {
        title_hint.unwrap_or("Unknown title").to_string()
    };
    let artist = artist_hint.unwrap_or("Unknown artist").to_string();
    let duration = if info.duration_seconds > 0 {
        format!("{}:{:02}", info.duration_seconds / 60, info.duration_seconds % 60)
    } else {
        String::new()
    };
    let mut item = MusicItem {
        video_id: video_id.to_string(),
        title,
        artist,
        album: "Single".to_string(),
        duration,
        thumbnail: format!("https://i.ytimg.com/vi/{video_id}/hqdefault.jpg"),
        browse_id: None,
        year: None,
        release_date: None,
        genre: None,
        itunes_track_id: None,
        is_explicit: false,
    };
    let term = format!("{} {}", strip_brackets(&item.title).trim(), item.artist);
    let results = query_itunes(&term, 5).await;
    if let Some(matched) = results.iter().find(|r| itunes_result_matches(&item, r)) {
        apply_itunes_match(&mut item, matched);
    }
    Ok(item)
}

fn parse_search_items(response: &Value) -> Vec<MusicItem> {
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
pub async fn search(query: &str) -> Result<Vec<MusicItem>, String> {
    let query = query.trim();
    if query.is_empty() { return Ok(Vec::new()); }
    let cfg = config().await?;

    // Try the Songs-filtered shelf first. Some anonymous WEB_REMIX sessions
    // reject this filter entirely, so a failed request must not abort search.
    let filtered = post("search", json!({
        "context": context(&cfg),
        "query": query,
        "params": "EgWKAQIIAWoKEAoQAxAEEAkQBQ%3D%3D"
    }), &cfg).await;
    let mut items = filtered.as_ref().map(parse_search_items).unwrap_or_default();

    // Always retry with the unfiltered response when the filtered shelf fails
    // or cannot be decoded into playable songs.
    if items.is_empty() {
        let fallback = post("search", json!({
            "context": context(&cfg),
            "query": query
        }), &cfg).await.map_err(|fallback_error| {
            match &filtered {
                Err(filtered_error) => format!(
                    "YouTube Music search failed. Filtered request: {filtered_error}. Fallback request: {fallback_error}"
                ),
                Ok(_) => fallback_error,
            }
        })?;
        items = parse_search_items(&fallback);
    }

    enrich_with_itunes(query, &mut items).await;
    Ok(items)
}
pub async fn player(video_id: &str) -> Result<PlayerInfo, String> {
    let cfg = config().await?;
    let web_response = post("player", json!({
        "context": context(&cfg),
        "videoId": video_id,
        "contentCheckOk": true,
        "racyCheckOk": true
    }), &cfg).await?;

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
        }), &cfg).await.unwrap_or(web_response)
    };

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
    let title = response.pointer("/videoDetails/title").and_then(Value::as_str).unwrap_or("").to_string();
    Ok(PlayerInfo { video_id: video_id.to_string(), title, duration_seconds, audio_url, mime_type })
}
pub async fn browse(browse_id: &str) -> Result<Value, String> {
    let cfg = config().await?;
    post("browse", json!({ "context": context(&cfg), "browseId": browse_id }), &cfg).await
}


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
    walk(response, "musicPlaylistShelfRenderer", &mut shelves);
    shelves
}

fn playlist_continuation(response: &Value) -> Option<String> {
    let shelves = playlist_shelves(response);
    let sources: Vec<&Value> = if shelves.is_empty() {
        vec![response]
    } else {
        shelves
    };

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

    let cfg = config().await?;
    let browse_id = if id.starts_with("VL") { id.to_string() } else { format!("VL{id}") };
    let mut response = post("browse", json!({
        "context": context(&cfg),
        "browseId": browse_id
    }), &cfg).await?;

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

        response = post("browse", json!({
            "context": context(&cfg),
            "continuation": token
        }), &cfg).await?;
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

pub async fn next(video_id: &str) -> Result<Value, String> {
    let cfg = config().await?;
    post("next", json!({ "context": context(&cfg), "videoId": video_id }), &cfg).await
}

pub async fn lyrics(video_id: &str) -> Result<Value, String> {
    let cfg = config().await?;
    let params = BASE64.encode(format!("\n\u{000b}{video_id}"));
    let response = post("get_transcript", json!({
        "context": context(&cfg),
        "params": params
    }), &cfg).await?;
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

pub async fn get_queue(video_id: &str) -> Result<Value, String> {
    let cfg = config().await?;
    post("music/get_queue", json!({
        "context": context(&cfg),
        "videoIds": [video_id]
    }), &cfg).await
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
    fn matches_itunes_with_normalized_title_and_duration() {
        let item = MusicItem {
            video_id: "ApXoWvfEYVU".into(),
            title: "Sunflower (Spider-Man: Into the Spider-Verse)".into(),
            artist: "Post Malone & Swae Lee".into(),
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
