//! Commands behind the Discover page.

use reqwest::header::{CONTENT_RANGE, CONTENT_TYPE, RANGE, USER_AGENT};
use reqwest::StatusCode;
use serde::{Deserialize, Serialize};
use std::time::Duration;
use tauri::ipc::Response;

use crate::audio_response::{encode_audio, AudioInfo, MAX_AUDIO_BYTES};
use crate::innertube::{self, MusicItem, PlayerInfo, PlaylistInfo, UNKNOWN_ALBUM, UNKNOWN_ARTIST, UNKNOWN_TITLE};
use crate::{http, itunes, music_folder, ytdlp};

const TOO_LARGE: &str = "This track is too large to store in the offline library.";
const RANGE_BYTES: usize = 8 * 1024 * 1024;
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(10 * 60);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InnerTubeDownloadMetadata {
    title: String,
    artist: String,
    album: Option<String>,
    year: Option<String>,
    genre: Option<String>,
    artwork_url: Option<String>,
}

fn audio_extension(mime_type: &str) -> &'static str {
    let mime_type = mime_type.to_ascii_lowercase();
    if mime_type.contains("webm") {
        "webm"
    } else if mime_type.contains("opus") {
        "opus"
    } else if mime_type.contains("mpeg") {
        "mp3"
    } else {
        "m4a"
    }
}

#[tauri::command]
pub async fn innertube_search(query: String) -> Result<Vec<MusicItem>, String> {
    let mut items = innertube::search(&query).await?;
    itunes::enrich(query.trim(), &mut items).await;
    Ok(items)
}

#[tauri::command]
pub async fn innertube_search_entities(
    query: String,
    kind: String,
) -> Result<Vec<innertube::SearchEntity>, String> {
    innertube::search_entities(&query, &kind).await
}

#[tauri::command]
pub async fn innertube_artist_artwork(artist_name: String) -> Result<Option<String>, String> {
    innertube::artist_artwork(&artist_name).await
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

/// Must look like it comes from the app which was given the URL.
fn audio_range_request(url: &str, range: &str, user_agent: &str) -> reqwest::RequestBuilder {
    http::client().get(url).header(RANGE, range).header(USER_AGENT, user_agent)
}

/// YouTube slows down whoever requests a whole file at once, so it is read in parts.
async fn fetch_in_ranges(url: &str, user_agent: &str) -> Result<Vec<u8>, String> {
    let mut audio = Vec::new();
    loop {
        let range = format!("bytes={}-{}", audio.len(), audio.len() + RANGE_BYTES - 1);
        let mut response = audio_range_request(url, &range, user_agent)
            .timeout(DOWNLOAD_TIMEOUT)
            .send()
            .await
            .map_err(|error| format!("Could not start the audio download: {error}"))?;
        if !response.status().is_success() {
            return Err(format!("Audio download failed: HTTP {}", response.status()));
        }
        let is_text = response
            .headers()
            .get(CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .is_some_and(|content_type| content_type.starts_with("text/"));
        if is_text {
            return Err("YouTube answered with a page instead of audio.".into());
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

/// Asks one app after the other, because YouTube can refuse to serve the URL it gave out.
async fn fetch_audio(video_id: &str) -> Result<(PlayerInfo, Vec<u8>), String> {
    let mut errors = Vec::new();
    for app in &innertube::STREAM_CLIENTS {
        let result = async {
            let player = innertube::player(video_id, app).await?;
            let audio = fetch_in_ranges(&player.audio_url, app.user_agent).await?;
            Ok::<_, String>((player, audio))
        }
        .await;
        match result {
            Ok((_, audio)) if audio.is_empty() => errors.push("The audio source returned an empty file.".into()),
            Ok(found) => return Ok(found),
            Err(error) if error == TOO_LARGE => return Err(error),
            Err(error) => {
                eprintln!("No audio for {video_id} as {}: {error}", app.name);
                errors.push(error);
            }
        }
    }
    Err(explain_failure(&errors, ytdlp::find_binary("yt-dlp").is_some()))
}

fn explain_failure(errors: &[String], has_ytdlp: bool) -> String {
    let has = |text: &str| errors.iter().any(|error| error.contains(text));
    if has("not a bot") {
        return ytdlp::BOT_CHECK.to_string();
    }
    if has("HTTP 403") {
        let remedy = if has_ytdlp { "Update yt-dlp" } else { "Install yt-dlp" };
        return format!("YouTube refused the audio download (HTTP 403). {remedy}, then try again.");
    }
    // The first app is the most capable one, so its reason is the most accurate.
    errors.first().cloned().unwrap_or_else(|| "YouTube returned no audio for this track.".to_string())
}

#[tauri::command]
pub async fn download_track_bytes(
    app: tauri::AppHandle,
    video_id: String,
    metadata: InnerTubeDownloadMetadata,
) -> Result<Response, String> {
    let _guard = ytdlp::DownloadGuard::acquire(&video_id)?;
    let (player, mut audio) = tokio::time::timeout(DOWNLOAD_TIMEOUT, fetch_audio(&video_id))
        .await
        .map_err(|_| "The audio download timed out.".to_string())??;
    let mut mime_type = player.mime_type;
    let extension = audio_extension(&mime_type).to_string();
    if let Some(ffmpeg_bin) = ytdlp::find_binary("ffmpeg") {
        let temp_dir = std::env::temp_dir().join(format!(
            "adi-music-stream-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|duration| duration.as_nanos())
                .unwrap_or(0)
        ));
        if let Err(error) = tokio::fs::create_dir_all(&temp_dir).await {
            eprintln!("Could not prepare metadata embedding: {error}");
        } else {
            let audio_path = temp_dir.join(format!("track.{extension}"));
            if let Err(error) = tokio::fs::write(&audio_path, &audio).await {
                eprintln!("Could not stage audio for metadata embedding: {error}");
            } else {
                let track_metadata = ytdlp::TrackMetadata {
                    title: &metadata.title,
                    artist: &metadata.artist,
                    album: metadata.album.as_deref(),
                    year: metadata.year.as_deref(),
                    genre: metadata.genre.as_deref(),
                };
                let embedded_path = ytdlp::embed_track_metadata(
                    &ffmpeg_bin,
                    &audio_path,
                    metadata.artwork_url.as_deref(),
                    &track_metadata,
                    &temp_dir,
                )
                .await;
                if let Some(embedded_path) = embedded_path {
                    match tokio::fs::read(&embedded_path).await {
                        Ok(embedded_audio) if !embedded_audio.is_empty() => {
                            audio = embedded_audio;
                            mime_type = match extension.as_str() {
                                "webm" => "audio/webm".to_string(),
                                "opus" => "audio/opus".to_string(),
                                "mp3" => "audio/mpeg".to_string(),
                                _ => "audio/mp4".to_string(),
                            };
                        }
                        Ok(_) => eprintln!("Metadata embedding produced an empty audio file."),
                        Err(error) => eprintln!("Could not read tagged audio: {error}"),
                    }
                } else {
                    eprintln!("ffmpeg could not embed metadata in this audio format.");
                }
            }
            let _ = tokio::fs::remove_dir_all(&temp_dir).await;
        }
    } else {
        eprintln!("ffmpeg was not found; returning the audio without embedded metadata.");
    }

    if audio.len() > MAX_AUDIO_BYTES {
        return Err(TOO_LARGE.into());
    }
    let (saved_path, save_error) =
        music_folder::save_song(&app, &metadata.artist, &metadata.title, &extension, &audio)
            .await
            .map_or_else(|error| (None, Some(error)), |path| (Some(path.to_string_lossy().into_owned()), None));
    let info = AudioInfo {
        duration_seconds: player.duration_seconds,
        mime_type,
        extension: Some(extension),
        saved_path,
        save_error,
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

    #[test]
    fn selects_audio_extensions_from_the_mime_type() {
        assert_eq!(audio_extension("audio/webm; codecs=opus"), "webm");
        assert_eq!(audio_extension("audio/opus"), "opus");
        assert_eq!(audio_extension("audio/mpeg"), "mp3");
        assert_eq!(audio_extension("audio/mp4"), "m4a");
    }

    /// Serves one response per entry and returns the requests it received.
    fn serve(responses: Vec<&'static str>) -> (String, std::thread::JoinHandle<Vec<String>>) {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/audio", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            responses
                .into_iter()
                .map(|response| {
                    let (mut stream, _) = listener.accept().unwrap();
                    let mut request = Vec::new();
                    let mut buffer = [0; 1024];
                    while !request.ends_with(b"\r\n\r\n") {
                        let length = stream.read(&mut buffer).unwrap();
                        request.extend_from_slice(&buffer[..length]);
                    }
                    stream.write_all(response.as_bytes()).unwrap();
                    String::from_utf8(request).unwrap().to_ascii_lowercase()
                })
                .collect()
        });
        (url, server)
    }

    #[tokio::test]
    async fn joins_ranges_requested_with_the_user_agent_of_the_app() {
        let (url, server) = serve(vec![
            "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 0-2/5\r\nContent-Length: 3\r\nConnection: close\r\n\r\nabc",
            "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 3-4/5\r\nContent-Length: 2\r\nConnection: close\r\n\r\nde",
        ]);
        assert_eq!(fetch_in_ranges(&url, "app/1.2").await.unwrap(), b"abcde");
        let requests = server.join().unwrap();
        assert!(requests[0].contains("range: bytes=0-"));
        assert!(requests[1].contains("range: bytes=3-"));
        assert!(requests.iter().all(|request| request.contains("user-agent: app/1.2") && !request.contains("referer:")));
    }

    #[tokio::test]
    async fn rejects_responses_that_are_not_audio() {
        let (url, server) = serve(vec![
            "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 4\r\nConnection: close\r\n\r\npage",
        ]);
        assert!(fetch_in_ranges(&url, "app").await.unwrap_err().contains("HTTP 403"));
        assert!(fetch_in_ranges(&url, "app").await.unwrap_err().contains("page instead of audio"));
        server.join().unwrap();
    }

    #[test]
    fn explains_failed_downloads() {
        let errors = ["No stream.", "Audio download failed: HTTP 403 Forbidden"].map(String::from);
        assert!(explain_failure(&errors, false).contains("Install yt-dlp"));
        assert!(explain_failure(&errors, true).contains("Update yt-dlp"));
        assert_eq!(explain_failure(&errors[..1], false), "No stream.");
        assert_eq!(explain_failure(&["Sign in to confirm you’re not a bot".into()], false), ytdlp::BOT_CHECK);
    }
}
