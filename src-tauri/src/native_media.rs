use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use serde::Deserialize;
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use souvlaki::{
    MediaControlEvent, MediaControls, MediaMetadata, MediaPlayback, MediaPosition,
    PlatformConfig, SeekDirection,
};
use tauri::{AppHandle, Emitter, Manager, State};

/// What the operating system currently shows, apart from the playback position.
#[derive(Clone, PartialEq)]
struct ShownMetadata {
    title: String,
    artist: String,
    album: Option<String>,
    cover_url: Option<String>,
    duration: Duration,
}

#[cfg(target_os = "macos")]
impl ShownMetadata {
    fn is_same_song(&self, other: &Self) -> bool {
        self.title == other.title && self.artist == other.artist && self.album == other.album
    }
}

struct Session {
    controls: Option<MediaControls>,
    shown: Option<ShownMetadata>,
}

const UNAVAILABLE: &str = "Native media controls are unavailable.";
const COVER_TOO_LARGE: &str = "The album artwork exceeds the 12 MB limit.";
const MAX_COVER_BYTES: usize = 12 * 1024 * 1024;

pub struct NativeMediaSession {
    session: Mutex<Session>,
    /// Cover of the latest update, which later updates of the same song refer to.
    cover_url: Mutex<Option<String>>,
    /// The latest cover fetched from the web and where it was saved, if that worked.
    /// Held while fetching, as every position update asks for it again.
    remote_cover: tokio::sync::Mutex<Option<(String, Option<String>)>>,
    generation: AtomicU64,
}

impl NativeMediaSession {
    pub fn new(app: &AppHandle) -> Self {
        // Covers are only needed while the app runs. Nothing uses the folder yet.
        if let Some(cache_dir) = cover_cache_dir(app) {
            let _ = std::fs::remove_dir_all(cache_dir);
        }
        Self {
            session: Mutex::new(Session { controls: create_controls(app), shown: None }),
            cover_url: Mutex::new(None),
            remote_cover: tokio::sync::Mutex::new(None),
            generation: AtomicU64::new(0),
        }
    }

    fn is_outdated(&self, generation: u64) -> bool {
        self.generation.load(Ordering::Acquire) != generation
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

fn cover_cache_dir(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_cache_dir().ok()?.join("media-session"))
}

fn create_controls(app: &AppHandle) -> Option<MediaControls> {
    #[cfg(target_os = "windows")]
    let hwnd = app
        .get_webview_window("main")
        .and_then(|window| window.hwnd().ok())
        .map(|handle| handle.0);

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
    artwork_url: Option<String>,
    /// The cover is the same as in the previous update and was therefore not sent.
    #[serde(default)]
    keep_artwork: bool,
    generation: u64,
}

fn safe_duration(seconds: f64) -> Duration {
    if seconds.is_finite() {
        Duration::from_secs_f64(seconds.max(0.0).min(86_400.0))
    } else {
        Duration::ZERO
    }
}

/// Extension of an image the operating systems can show, judged by its content.
fn image_extension(image: &[u8]) -> Option<&'static str> {
    match image {
        [0xFF, 0xD8, 0xFF, ..] => Some("jpg"),
        [0x89, b'P', b'N', b'G', ..] => Some("png"),
        [b'G', b'I', b'F', b'8', ..] => Some("gif"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some("webp"),
        [_, _, _, _, b'f', b't', b'y', b'p', b'a', b'v', b'i', b'f', ..] => Some("avif"),
        [b'B', b'M', ..] => Some("bmp"),
        _ => None,
    }
}

async fn fetch_cover(url: &str) -> Result<Vec<u8>, String> {
    let mut response = crate::http::client()
        .get(url)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|error| format!("Could not load the album artwork: {error}"))?;
    let mut image = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|error| error.to_string())? {
        if image.len() + chunk.len() > MAX_COVER_BYTES {
            return Err(COVER_TOO_LARGE.to_string());
        }
        image.extend_from_slice(&chunk);
    }
    Ok(image)
}

/// Writes a cover to the cache and returns the URL the operating system can load it from.
async fn save_cover(app: &AppHandle, image: &[u8]) -> Result<String, String> {
    if image.len() > MAX_COVER_BYTES {
        return Err(COVER_TOO_LARGE.to_string());
    }
    let extension =
        image_extension(image).ok_or_else(|| "The album artwork is not an image.".to_string())?;
    let cache_dir = cover_cache_dir(app)
        .ok_or_else(|| "Could not locate the media artwork cache.".to_string())?;
    tokio::fs::create_dir_all(&cache_dir)
        .await
        .map_err(|error| format!("Could not create the media artwork cache: {error}"))?;

    let mut hasher = DefaultHasher::new();
    image.hash(&mut hasher);
    let name = format!("now-playing-cover-{:016x}", hasher.finish());
    let cover_path = cache_dir.join(format!("{name}.{extension}"));

    // Content-addressed filenames avoid overwriting a file that Windows or
    // macOS may still be reading for the current media session.
    if !tokio::fs::try_exists(&cover_path)
        .await
        .map_err(|error| format!("Could not check the media artwork cache: {error}"))?
    {
        static NEXT_FILE: AtomicU64 = AtomicU64::new(0);
        let temp_path = cache_dir.join(format!("{name}-{}.tmp", NEXT_FILE.fetch_add(1, Ordering::Relaxed)));
        tokio::fs::write(&temp_path, image)
            .await
            .map_err(|error| format!("Could not save the media artwork: {error}"))?;
        if let Err(error) = tokio::fs::rename(&temp_path, &cover_path).await {
            let _ = tokio::fs::remove_file(&temp_path).await;
            if !tokio::fs::try_exists(&cover_path).await.unwrap_or(false) {
                return Err(format!("Could not update the media artwork: {error}"));
            }
        }
    }

    file_url(&cover_path).ok_or_else(|| "Could not address the media artwork.".to_string())
}

fn file_url(path: &Path) -> Option<String> {
    if cfg!(target_os = "windows") {
        // souvlaki 0.9.3 strips file:// and expects a native Windows path.
        Some(format!("file://{}", path.display()))
    } else {
        reqwest::Url::from_file_path(path).ok().map(|url| url.to_string())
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

    let cover_url = if payload.keep_artwork {
        state.cover_url.lock().map_err(|_| UNAVAILABLE.to_string())?.clone()
    } else if let Some(encoded) = payload.artwork_data.as_deref() {
        let decoded = BASE64
            .decode(encoded)
            .map_err(|_| "The album artwork data was invalid.".to_string())?;
        Some(save_cover(&app, &decoded).await?)
    } else if let Some(url) = payload.artwork_url.as_deref().filter(|url| url.starts_with("https://")) {
        let mut remote_cover = state.remote_cover.lock().await;
        if state.is_outdated(payload.generation) {
            return Ok(());
        }
        match remote_cover.as_ref() {
            Some((source, cover)) if source == url => cover.clone(),
            _ => {
                let cover = match fetch_cover(url).await {
                    Ok(image) => save_cover(&app, &image).await,
                    Err(error) => Err(error),
                };
                if let Err(error) = &cover {
                    eprintln!("Now Playing stays without a cover: {error}");
                }
                let cover = cover.ok();
                *remote_cover = Some((url.to_string(), cover.clone()));
                cover
            }
        }
    } else {
        None
    };

    let mut session = state.session.lock().map_err(|_| UNAVAILABLE.to_string())?;
    // Saving the cover takes time, a newer song can have been published meanwhile.
    if state.is_outdated(payload.generation) {
        return Ok(());
    }
    *state.cover_url.lock().map_err(|_| UNAVAILABLE.to_string())? = cover_url.clone();

    let Session { controls, shown } = &mut *session;
    if controls.is_none() {
        *controls = create_controls(&app);
        *shown = None;
    }
    let controls = controls
        .as_mut()
        .ok_or_else(|| "The operating system media session could not be initialized.".to_string())?;

    let duration = safe_duration(payload.duration_seconds);
    let position = safe_duration(payload.position_seconds).min(duration);
    let metadata = ShownMetadata {
        title: payload.title.trim().to_string(),
        artist: payload.artist.trim().to_string(),
        album: payload.album.filter(|value| !value.trim().is_empty()),
        cover_url,
        duration,
    };
    publish(controls, shown, metadata, position, payload.playing)
}

fn publish(
    controls: &mut MediaControls,
    shown: &mut Option<ShownMetadata>,
    metadata: ShownMetadata,
    position: Duration,
    is_playing: bool,
) -> Result<(), String> {
    // Setting it again makes the system reload the cover, although only the position changed.
    if shown.as_ref() != Some(&metadata) {
        // On macOS the previous cover stays until the next one is loaded, unless the
        // new song is announced without a cover first.
        #[cfg(target_os = "macos")]
        if metadata.cover_url.is_some() && !shown.as_ref().is_some_and(|shown| shown.is_same_song(&metadata)) {
            set_metadata(controls, &metadata, None)?;
        }
        set_metadata(controls, &metadata, metadata.cover_url.as_deref())?;
        *shown = Some(metadata.clone());
    }

    let progress = (!metadata.duration.is_zero()).then_some(MediaPosition(position));
    let playback = if is_playing {
        MediaPlayback::Playing { progress }
    } else {
        MediaPlayback::Paused { progress }
    };
    controls
        .set_playback(playback)
        .map_err(|error| format!("Could not update native media playback state: {error}"))
}

fn set_metadata(
    controls: &mut MediaControls,
    metadata: &ShownMetadata,
    cover_url: Option<&str>,
) -> Result<(), String> {
    controls
        .set_metadata(MediaMetadata {
            title: Some(&metadata.title),
            artist: Some(&metadata.artist),
            album: metadata.album.as_deref(),
            cover_url,
            duration: (!metadata.duration.is_zero()).then_some(metadata.duration),
        })
        .map_err(|error| format!("Could not update native media metadata: {error}"))
}

#[tauri::command]
pub fn native_media_clear(
    state: State<'_, NativeMediaSession>,
    generation: u64,
) -> Result<(), String> {
    if !state.accept_generation(generation) {
        return Ok(());
    }
    let mut session = state.session.lock().map_err(|_| UNAVAILABLE.to_string())?;
    session.shown = None;
    if let Some(controls) = session.controls.as_mut() {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_images_by_their_content() {
        assert_eq!(image_extension(&[0xFF, 0xD8, 0xFF, 0xE0]), Some("jpg"));
        assert_eq!(image_extension(b"RIFF\0\0\0\0WEBPVP8 "), Some("webp"));
        assert_eq!(image_extension(b"<html>Not found</html>"), None);
        assert_eq!(image_extension(&[]), None);
    }

    /// Reads back what this process handed to the Now Playing center of macOS.
    #[cfg(target_os = "macos")]
    mod now_playing_center {
        use super::*;
        use objc::runtime::Object;
        use objc::{class, msg_send, sel, sel_impl};
        use std::ffi::CStr;
        use std::time::Instant;

        type Id = *mut Object;

        extern "C" {
            static MPMediaItemPropertyTitle: Id;
            static MPMediaItemPropertyArtist: Id;
            static MPMediaItemPropertyAlbumTitle: Id;
            static MPMediaItemPropertyArtwork: Id;
            static MPMediaItemPropertyPlaybackDuration: Id;
            static MPNowPlayingInfoPropertyElapsedPlaybackTime: Id;
        }

        unsafe fn value(key: Id) -> Id {
            let center: Id = msg_send![class!(MPNowPlayingInfoCenter), defaultCenter];
            let info: Id = msg_send![center, nowPlayingInfo];
            msg_send![info, objectForKey: key]
        }

        unsafe fn text(key: Id) -> String {
            let text: *const std::os::raw::c_char = msg_send![value(key), UTF8String];
            CStr::from_ptr(text).to_string_lossy().into_owned()
        }

        unsafe fn number(key: Id) -> f64 {
            msg_send![value(key), doubleValue]
        }

        unsafe fn playback_state() -> usize {
            let center: Id = msg_send![class!(MPNowPlayingInfoCenter), defaultCenter];
            msg_send![center, playbackState]
        }

        fn song(title: &str, cover_url: Option<String>) -> ShownMetadata {
            ShownMetadata {
                title: title.into(),
                artist: "Artist".into(),
                album: Some("Album".into()),
                cover_url,
                duration: Duration::from_secs(200),
            }
        }

        #[test]
        fn shows_the_song_its_cover_and_playback_state() {
            let cover = Path::new(env!("CARGO_MANIFEST_DIR")).join("icons/icon-128.png");
            let cover_url = file_url(&cover);
            assert!(cover_url.is_some());
            let mut controls = MediaControls::new(PlatformConfig {
                dbus_name: "test",
                display_name: "Test",
                hwnd: None,
            })
            .unwrap();
            let mut shown = None;

            publish(&mut controls, &mut shown, song("First", cover_url), Duration::from_secs(12), true).unwrap();
            unsafe {
                assert_eq!(text(MPMediaItemPropertyTitle), "First");
                assert_eq!(text(MPMediaItemPropertyArtist), "Artist");
                assert_eq!(text(MPMediaItemPropertyAlbumTitle), "Album");
                assert_eq!(number(MPMediaItemPropertyPlaybackDuration), 200.0);
                assert_eq!(number(MPNowPlayingInfoPropertyElapsedPlaybackTime), 12.0);
                assert_eq!(playback_state(), 1);

                let started = Instant::now();
                while value(MPMediaItemPropertyArtwork).is_null() {
                    assert!(started.elapsed() < Duration::from_secs(10), "the cover was never shown");
                    std::thread::sleep(Duration::from_millis(20));
                }
            }

            // The next song must not inherit the cover.
            publish(&mut controls, &mut shown, song("Second", None), Duration::ZERO, false).unwrap();
            unsafe {
                assert_eq!(text(MPMediaItemPropertyTitle), "Second");
                assert!(value(MPMediaItemPropertyArtwork).is_null());
                assert_eq!(playback_state(), 2);
            }
        }
    }
}
