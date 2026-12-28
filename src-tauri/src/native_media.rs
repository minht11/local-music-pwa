use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use serde::Deserialize;
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use souvlaki::{
    MediaControlEvent, MediaControls, MediaMetadata, MediaPlayback, MediaPosition,
    PlatformConfig, SeekDirection,
};
use tauri::{AppHandle, Emitter, Manager, State};

pub struct NativeMediaSession {
    controls: Mutex<Option<MediaControls>>,
    generation: AtomicU64,
}

impl NativeMediaSession {
    pub fn new(app: &AppHandle) -> Self {
        Self {
            controls: Mutex::new(create_controls(app)),
            generation: AtomicU64::new(0),
        }
    }

    fn accept_generation(&self, generation: u64) -> bool {
        let mut current = self.generation.load(Ordering::Acquire);
        loop {
            if generation <= current {
                return false;
            }
            match self.generation.compare_exchange_weak(
                current,
                generation,
                Ordering::AcqRel,
                Ordering::Acquire,
            ) {
                Ok(_) => return true,
                Err(actual) => current = actual,
            }
        }
    }
}

fn create_controls(app: &AppHandle) -> Option<MediaControls> {
    #[cfg(target_os = "windows")]
    let hwnd = app
        .get_webview_window("main")
        .and_then(|window| window.hwnd().ok())
        .map(|handle| handle.0 as *mut std::ffi::c_void);

    #[cfg(not(target_os = "windows"))]
    let hwnd = None;

    let config = PlatformConfig {
        dbus_name: "adi_music",
        display_name: "Adi Music",
        hwnd,
    };

    let mut controls = MediaControls::new(config).ok()?;
    let event_app = app.clone();
    if controls.attach(move |event| {
        let payload = match event {
            MediaControlEvent::Play => serde_json::json!({"action": "play"}),
            MediaControlEvent::Pause => serde_json::json!({"action": "pause"}),
            MediaControlEvent::Toggle => serde_json::json!({"action": "toggle"}),
            MediaControlEvent::Next => serde_json::json!({"action": "next"}),
            MediaControlEvent::Previous => serde_json::json!({"action": "previous"}),
            MediaControlEvent::Stop => serde_json::json!({"action": "stop"}),
            MediaControlEvent::Seek(direction) => serde_json::json!({
                "action": "seekBy",
                "seconds": if direction == SeekDirection::Forward { 10.0 } else { -10.0 }
            }),
            MediaControlEvent::SeekBy(direction, amount) => {
                let seconds = amount.as_secs_f64();
                let seconds = if direction == SeekDirection::Forward {
                    seconds
                } else {
                    -seconds
                };
                serde_json::json!({
                    "action": "seekBy",
                    "seconds": seconds
                })
            },
            MediaControlEvent::SetPosition(position) => serde_json::json!({
                "action": "seekTo",
                "seconds": position.0.as_secs_f64()
            }),
            _ => return,
        };
        let _ = event_app.emit("native-media-control", payload);
    }).is_err() {
        return None;
    }
    Some(controls)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeMediaPayload {
    title: String,
    artist: String,
    album: Option<String>,
    duration_seconds: f64,
    position_seconds: f64,
    playing: bool,
    artwork_data: Option<String>,
    artwork_mime_type: Option<String>,
    artwork_url: Option<String>,
    generation: u64,
}

fn safe_duration(seconds: f64) -> Duration {
    if seconds.is_finite() {
        Duration::from_secs_f64(seconds.max(0.0).min(86_400.0))
    } else {
        Duration::ZERO
    }
}

#[tauri::command]
pub async fn native_media_update(
    app: AppHandle,
    state: State<'_, NativeMediaSession>,
    payload: NativeMediaPayload,
) -> Result<(), String> {
    if !state.accept_generation(payload.generation) {
        return Ok(());
    }

    let cover_url = if let Some(encoded) = payload.artwork_data.as_deref() {
        let decoded = BASE64
            .decode(encoded)
            .map_err(|_| "The album artwork data was invalid.".to_string())?;
        if decoded.is_empty() || decoded.len() > 12 * 1024 * 1024 {
            return Err("The album artwork exceeds the 12 MB limit.".to_string());
        }

        let extension = match payload.artwork_mime_type.as_deref() {
            Some("image/png") => "png",
            Some("image/webp") => "webp",
            Some("image/gif") => "gif",
            _ => "jpg",
        };
        let cache_dir = app
            .path()
            .app_cache_dir()
            .map_err(|error| format!("Could not locate the media artwork cache: {error}"))?
            .join("media-session");
        tokio::fs::create_dir_all(&cache_dir)
            .await
            .map_err(|error| format!("Could not create the media artwork cache: {error}"))?;

        let mut hasher = DefaultHasher::new();
        decoded.hash(&mut hasher);
        let artwork_hash = hasher.finish();
        let cover_path: PathBuf =
            cache_dir.join(format!("now-playing-cover-{artwork_hash:016x}.{extension}"));

        // Content-addressed filenames avoid overwriting a file that Windows or
        // macOS may still be reading for the current media session.
        if !tokio::fs::try_exists(&cover_path)
            .await
            .map_err(|error| format!("Could not check the media artwork cache: {error}"))?
        {
            let temp_path = cache_dir.join(format!(
                "now-playing-cover-{artwork_hash:016x}-{}.tmp",
                payload.generation
            ));
            tokio::fs::write(&temp_path, decoded)
                .await
                .map_err(|error| format!("Could not save the media artwork: {error}"))?;
            if let Err(error) = tokio::fs::rename(&temp_path, &cover_path).await {
                let _ = tokio::fs::remove_file(&temp_path).await;
                if !tokio::fs::try_exists(&cover_path).await.unwrap_or(false) {
                    return Err(format!("Could not update the media artwork: {error}"));
                }
            }
        }

        #[cfg(target_os = "windows")]
        {
            // souvlaki 0.9.3 strips file:// and expects a native Windows path.
            Some(format!("file://{}", cover_path.display()))
        }
        #[cfg(not(target_os = "windows"))]
        {
            reqwest::Url::from_file_path(&cover_path)
                .ok()
                .map(|url| url.to_string())
        }
    } else {
        payload
            .artwork_url
            .as_deref()
            .filter(|url| url.starts_with("https://"))
            .map(str::to_string)
    };

    let mut controls = state
        .controls
        .lock()
        .map_err(|_| "Native media controls are unavailable.".to_string())?;
    if controls.is_none() {
        *controls = create_controls(&app);
    }
    let controls = controls
        .as_mut()
        .ok_or_else(|| "The operating system media session could not be initialized.".to_string())?;

    let duration = safe_duration(payload.duration_seconds);
    let position = safe_duration(payload.position_seconds).min(duration);
    controls
        .set_metadata(MediaMetadata {
            title: Some(payload.title.trim()),
            artist: Some(payload.artist.trim()),
            album: payload.album.as_deref().filter(|value| !value.trim().is_empty()),
            cover_url: cover_url.as_deref(),
            duration: if duration.is_zero() { None } else { Some(duration) },
        })
        .map_err(|error| format!("Could not update native media metadata: {error}"))?;

    let progress = if duration.is_zero() {
        None
    } else {
        Some(MediaPosition(position))
    };
    let playback = if payload.playing {
        MediaPlayback::Playing { progress }
    } else {
        MediaPlayback::Paused { progress }
    };
    controls
        .set_playback(playback)
        .map_err(|error| format!("Could not update native media playback state: {error}"))?;

    Ok(())
}

#[tauri::command]
pub fn native_media_clear(
    state: State<'_, NativeMediaSession>,
    generation: u64,
) -> Result<(), String> {
    if !state.accept_generation(generation) {
        return Ok(());
    }
    let mut controls = state
        .controls
        .lock()
        .map_err(|_| "Native media controls are unavailable.".to_string())?;
    if let Some(controls) = controls.as_mut() {
        // macOS can retain the previous Now Playing title unless metadata is cleared too.
        #[cfg(target_os = "macos")]
        controls
            .set_metadata(MediaMetadata::default())
            .map_err(|error| format!("Could not clear native media metadata: {error}"))?;
        controls
            .set_playback(MediaPlayback::Stopped)
            .map_err(|error| format!("Could not clear native media playback: {error}"))?;
    }
    Ok(())
}
