mod innertube;
mod discord;
mod ytdlp;
mod native_media;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use serde::Serialize;
use std::path::PathBuf;
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;
use tokio::io::AsyncWriteExt;

struct YoutubeEmbedPort(u16);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DownloadResult {
    path: String,
    bytes: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DownloadBytes {
    data: String,
    bytes: u64,
    duration_seconds: u64,
    mime_type: String,
}

#[tauri::command]
fn youtube_embed_url(port: tauri::State<'_, YoutubeEmbedPort>) -> String {
    if cfg!(debug_assertions) {
        "http://localhost:5173/youtube-player.html".to_string()
    } else {
        format!("http://localhost:{}/youtube-player.html", port.0)
    }
}

#[tauri::command]
async fn innertube_search(query: String) -> Result<Vec<innertube::MusicItem>, String> {
    innertube::search(&query).await
}

#[tauri::command]
async fn innertube_playlist(playlist_id: String) -> Result<innertube::PlaylistInfo, String> {
    innertube::playlist(&playlist_id).await
}

#[tauri::command]
async fn innertube_player(video_id: String) -> Result<innertube::PlayerInfo, String> {
    innertube::player(&video_id).await
}

#[tauri::command]
async fn innertube_browse(browse_id: String) -> Result<serde_json::Value, String> {
    innertube::browse(&browse_id).await
}

#[tauri::command]
async fn innertube_next(video_id: String) -> Result<serde_json::Value, String> {
    innertube::next(&video_id).await
}

#[tauri::command]
async fn innertube_get_queue(video_id: String) -> Result<serde_json::Value, String> {
    innertube::get_queue(&video_id).await
}

#[tauri::command]
async fn innertube_lyrics(video_id: String) -> Result<serde_json::Value, String> {
    innertube::lyrics(&video_id).await
}

#[tauri::command]
async fn innertube_resolve_metadata(
    video_id: String,
    title_hint: Option<String>,
    artist_hint: Option<String>,
) -> Result<innertube::MusicItem, String> {
    let mut item = innertube::resolve_item_metadata(
        &video_id,
        title_hint.as_deref(),
        artist_hint.as_deref(),
    )
    .await?;

    if item.artist == "Unknown artist" || item.duration.is_empty() || item.album == "Single" {
        if let Ok(yt_meta) = ytdlp::fetch_metadata(&video_id).await {
            if item.title.is_empty() || item.title == "Unknown title" {
                item.title = yt_meta.title;
            }
            if item.artist == "Unknown artist" && !yt_meta.artist.is_empty() {
                item.artist = yt_meta.artist;
            }
            if (item.album.is_empty() || item.album == "Single") && yt_meta.album.is_some() {
                item.album = yt_meta.album.unwrap();
            }
            if item.duration.is_empty() && yt_meta.duration_seconds > 0 {
                item.duration = format!(
                    "{}:{:02}",
                    yt_meta.duration_seconds / 60,
                    yt_meta.duration_seconds % 60
                );
            }
            if item.year.is_none() {
                item.year = yt_meta.release_year;
            }
            if item.release_date.is_none() {
                item.release_date = yt_meta.release_date;
            }
            if item.genre.is_none() {
                item.genre = yt_meta.genre;
            }
            if item.thumbnail.is_empty() {
                if let Some(thumb) = yt_meta.thumbnail {
                    item.thumbnail = thumb;
                }
            }
        }
    }

    Ok(item)
}

#[tauri::command]
async fn ytdlp_status() -> ytdlp::YtdlpStatus {
    ytdlp::status().await
}

#[tauri::command]
async fn ytdlp_metadata(video_id: String) -> Result<ytdlp::YtdlpMetadata, String> {
    ytdlp::fetch_metadata(&video_id).await
}

#[tauri::command]
async fn ytdlp_download(
    app: tauri::AppHandle,
    options: ytdlp::YtdlpDownloadOptions,
) -> Result<ytdlp::YtdlpDownloadResult, String> {
    ytdlp::download_audio(&app, options).await
}

#[tauri::command]
async fn download_track(app: tauri::AppHandle, video_id: String, title: String, artist: String) -> Result<DownloadResult, String> {
    let player = innertube::player(&video_id).await?;
    let stream_url = player.audio_url.ok_or_else(|| {
        "YouTube Music did not provide a directly accessible audio URL. This track may require a signed or SABR stream, which this downloader will not bypass.".to_string()
    })?;
    let extension = if player.mime_type.as_deref().unwrap_or("").contains("webm") { "webm" } else { "m4a" };
    let safe = |value: &str| -> String {
        let cleaned: String = value.chars().map(|c| if c.is_control() || r#"/\\:*?"<>| "#.contains(c) { '_' } else { c }).collect();
        cleaned.trim_matches('_').chars().take(72).collect()
    };
    let filename = format!("{} - {}.{}", safe(&artist), safe(&title), extension);
    let chosen = app.dialog().file().set_file_name(&filename).add_filter("Audio", &[extension]).blocking_save_file();
    let Some(file_path) = chosen else { return Err("Download cancelled.".into()) };
    let path: PathBuf = file_path.into_path().map_err(|e| e.to_string())?;
    let response = reqwest::Client::new().get(stream_url).header("User-Agent", innertube::USER_AGENT).send().await.map_err(|e| e.to_string())?;
    if !response.status().is_success() { return Err(format!("Audio download failed: HTTP {}", response.status())); }
    let mut response = response;
    let mut file = tokio::fs::File::create(&path).await.map_err(|e| e.to_string())?;
    let mut downloaded = 0_u64;
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        downloaded += chunk.len() as u64;
        if downloaded > 500 * 1024 * 1024 {
            let _ = tokio::fs::remove_file(&path).await;
            return Err("The audio file exceeds the 500 MB safety limit.".into());
        }
        file.write_all(&chunk).await.map_err(|e| e.to_string())?;
    }
    file.flush().await.map_err(|e| e.to_string())?;
    if downloaded == 0 {
        let _ = tokio::fs::remove_file(&path).await;
        return Err("The audio source returned an empty file.".into());
    }
    Ok(DownloadResult { path: path.to_string_lossy().into_owned(), bytes: downloaded })
}


#[tauri::command]
async fn download_track_bytes(video_id: String) -> Result<DownloadBytes, String> {
    let player = innertube::player(&video_id).await?;
    let stream_url = player.audio_url.ok_or_else(|| {
        "YouTube Music did not provide a directly accessible audio stream for this track.".to_string()
    })?;
    let mime_type = player.mime_type.unwrap_or_else(|| "audio/mp4".to_string());
    let response = reqwest::Client::new()
        .get(stream_url)
        .header("User-Agent", innertube::USER_AGENT)
        .send()
        .await
        .map_err(|error| format!("Could not start the audio download: {error}"))?;
    if !response.status().is_success() {
        return Err(format!("Audio download failed: HTTP {}", response.status()));
    }
    if response.content_length().is_some_and(|length| length > 300 * 1024 * 1024) {
        return Err("This track is too large to store in the offline library.".into());
    }
    let mut response = response;
    let mut audio = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|error| error.to_string())? {
        if audio.len() + chunk.len() > 300 * 1024 * 1024 {
            return Err("This track is too large to store in the offline library.".into());
        }
        audio.extend_from_slice(&chunk);
    }
    if audio.is_empty() {
        return Err("The audio source returned an empty file.".into());
    }
    let bytes = audio.len() as u64;
    Ok(DownloadBytes {
        data: BASE64.encode(audio),
        bytes,
        duration_seconds: player.duration_seconds,
        mime_type,
    })
}

pub fn run() {
    let youtube_port = portpicker::pick_unused_port().expect("Could not reserve a local port for YouTube playback");

    tauri::Builder::default()
        .plugin(tauri_plugin_localhost::Builder::new(youtube_port).host("127.0.0.1").build())
        .manage(YoutubeEmbedPort(youtube_port))
        .manage(discord::DiscordPresence::new())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            youtube_embed_url,
            innertube_search,
            innertube_playlist,
            innertube_player,
            innertube_browse,
            innertube_next,
            innertube_get_queue,
            innertube_lyrics,
            innertube_resolve_metadata,
            ytdlp_status,
            ytdlp_metadata,
            ytdlp_download,
            download_track,
            download_track_bytes,
            discord::discord_presence_update,
            discord::discord_presence_clear,
            native_media::native_media_update,
            native_media::native_media_clear
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            // Build the configured window here so the macOS initialization script
            // also runs inside the cross-origin YouTube player frame.
            let window_config = app.config().app.windows[0].clone();
            let window = tauri::WebviewWindowBuilder::from_config(app.handle(), &window_config)?;
            #[cfg(target_os = "macos")]
            let window = window.initialization_script_for_all_frames(include_str!("youtube_media.js"));
            window.build()?;
            app.manage(native_media::NativeMediaSession::new(&handle));
            tauri::async_runtime::spawn(async move {
                use tauri_plugin_updater::UpdaterExt;
                if let Ok(updater) = handle.updater() {
                    if let Ok(Some(update)) = updater.check().await {
                        if update.download_and_install(|_, _| {}, || {}).await.is_ok() {
                            handle.restart();
                        }
                    }
                }
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Adi Music");
}
