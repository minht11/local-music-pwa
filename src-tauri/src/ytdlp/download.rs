use serde::Deserialize;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Manager};

use super::artwork::embed_album_artwork;
use super::binary::{command, find_binary, js_runtime_args};
use super::{friendly_error, validate_video_id};
use crate::audio_response::{encode_audio, AudioInfo, MAX_AUDIO_BYTES};

/// Covers the whole run, so that a stalled connection cannot block a song forever.
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(10 * 60);

static ACTIVE_DOWNLOADS: LazyLock<Mutex<HashSet<String>>> =
    LazyLock::new(|| Mutex::new(HashSet::new()));

struct DownloadGuard {
    video_id: String,
}

impl DownloadGuard {
    fn acquire(video_id: &str) -> Result<Self, String> {
        let mut set = ACTIVE_DOWNLOADS
            .lock()
            .map_err(|_| "Download state lock poisoned".to_string())?;
        if set.contains(video_id) {
            return Err("This song is already being downloaded.".to_string());
        }
        set.insert(video_id.to_string());
        Ok(Self {
            video_id: video_id.to_string(),
        })
    }
}

impl Drop for DownloadGuard {
    fn drop(&mut self) {
        if let Ok(mut set) = ACTIVE_DOWNLOADS.lock() {
            set.remove(&self.video_id);
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct YtdlpDownloadOptions {
    pub video_id: String,
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    pub year: Option<String>,
    pub genre: Option<String>,
    pub artwork_url: Option<String>,
    pub format: Option<String>,
    pub save_to_music_dir: Option<bool>,
}

fn sanitize_filename_part(value: &str) -> String {
    let cleaned: String = value
        .chars()
        .map(|c| {
            if c.is_control() || r#"/\:*?"<>|"#.contains(c) {
                ' '
            } else {
                c
            }
        })
        .collect();
    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = collapsed.trim().chars().take(72).collect::<String>();
    if trimmed.is_empty() {
        "Unknown".to_string()
    } else {
        trimmed
    }
}

// yt-dlp passes postprocessor arguments as a single string. Quote metadata
// values so spaces and apostrophes remain part of the value, not new args.
fn quote_ffmpeg_metadata(value: &str) -> String {
    format!("'{}'", value.replace('\'', r#"'\''"#))
}

fn mime_for_extension(ext: &str) -> &'static str {
    match ext {
        "mp3" => "audio/mpeg",
        "opus" => "audio/opus",
        "ogg" => "audio/ogg",
        "webm" => "audio/webm",
        "flac" => "audio/flac",
        _ => "audio/mp4",
    }
}

/// Reads the values requested with `--print`: the file path and the duration in seconds.
fn parse_output(stdout: &str) -> (Option<PathBuf>, u64) {
    let value = |prefix: &str| stdout.lines().rev().find_map(|line| line.strip_prefix(prefix)).map(str::trim);
    let duration = value("duration:")
        .and_then(|duration| duration.parse::<f64>().ok())
        .map_or(0, |duration| duration.round().max(0.0) as u64);
    (value("filepath:").map(PathBuf::from), duration)
}

pub async fn download_audio(
    app: &AppHandle,
    options: YtdlpDownloadOptions,
) -> Result<Vec<u8>, String> {
    let clean_id = validate_video_id(&options.video_id)?.to_string();
    let _guard = DownloadGuard::acquire(&clean_id)?;

    let ytdlp_bin = find_binary("yt-dlp").ok_or_else(|| {
        "yt-dlp was not found on your computer. Install yt-dlp (and ffmpeg for metadata/artwork embedding) to download Discovery tracks."
            .to_string()
    })?;
    let ffmpeg_bin = find_binary("ffmpeg");

    let temp_dir = std::env::temp_dir().join(format!(
        "adi-music-ytdlp-{}-{}",
        clean_id,
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0)
    ));
    tokio::fs::create_dir_all(&temp_dir)
        .await
        .map_err(|e| format!("Could not prepare temporary download directory: {e}"))?;

    let result = run_ytdlp_download(
        app,
        &ytdlp_bin,
        ffmpeg_bin.as_deref(),
        &clean_id,
        &options,
        &temp_dir,
    )
    .await;

    let _ = tokio::fs::remove_dir_all(&temp_dir).await;
    result
}

async fn run_ytdlp_download(
    app: &AppHandle,
    ytdlp_bin: &Path,
    ffmpeg_bin: Option<&Path>,
    clean_id: &str,
    options: &YtdlpDownloadOptions,
    temp_dir: &Path,
) -> Result<Vec<u8>, String> {
    let requested_format = options
        .format
        .as_deref()
        .unwrap_or("m4a")
        .to_ascii_lowercase();
    let audio_format = match requested_format.as_str() {
        "mp3" | "opus" | "m4a" => requested_format.as_str(),
        _ => "m4a",
    };

    let output_template = temp_dir.join("track.%(ext)s");
    let url = format!("https://music.youtube.com/watch?v={clean_id}");

    let mut args: Vec<String> = vec![
        // Keep per-user yt-dlp config from changing an in-app single-track download.
        "--ignore-config".into(),
        "--no-playlist".into(),
        "--no-simulate".into(),
        "--print".into(),
        "after_move:filepath:%(filepath)s".into(),
        "--print".into(),
        "duration:%(duration)s".into(),
        "-o".into(),
        output_template.to_string_lossy().into_owned(),
    ];

    if let Some(ffmpeg) = ffmpeg_bin {
        if let Some(parent) = ffmpeg.parent() {
            args.push("--ffmpeg-location".into());
            args.push(parent.to_string_lossy().into_owned());
        }
        args.extend([
            "-f".into(),
            "bestaudio/best".into(),
            "-x".into(),
            "--audio-format".into(),
            audio_format.into(),
            "--audio-quality".into(),
            "0".into(),
            "--embed-metadata".into(),
        ]);

        let mut ff_meta = Vec::new();
        if !options.title.trim().is_empty() {
            ff_meta.push(format!("-metadata title={}", quote_ffmpeg_metadata(options.title.trim())));
        }
        if !options.artist.trim().is_empty() {
            ff_meta.push(format!("-metadata artist={}", quote_ffmpeg_metadata(options.artist.trim())));
        }
        if let Some(album) = options.album.as_deref().filter(|s| !s.trim().is_empty()) {
            ff_meta.push(format!("-metadata album={}", quote_ffmpeg_metadata(album.trim())));
        }
        if let Some(year) = options.year.as_deref().filter(|s| !s.trim().is_empty()) {
            ff_meta.push(format!("-metadata date={}", quote_ffmpeg_metadata(year.trim())));
        }
        if let Some(genre) = options.genre.as_deref().filter(|s| !s.trim().is_empty()) {
            ff_meta.push(format!("-metadata genre={}", quote_ffmpeg_metadata(genre.trim())));
        }
        if !ff_meta.is_empty() {
            args.push("--postprocessor-args".into());
            args.push(format!("Metadata:{}", ff_meta.join(" ")));
        }
    } else {
        args.extend([
            "-f".into(),
            "bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio/best".into(),
        ]);
    }

    args.push("--".into());
    args.push(url);

    let mut cmd = command(ytdlp_bin);
    cmd.args(js_runtime_args(ytdlp_bin).await).args(&args);
    let output = tokio::time::timeout(DOWNLOAD_TIMEOUT, cmd.output())
        .await
        .map_err(|_| "yt-dlp download timed out.".to_string())?
        .map_err(|e| format!("Failed to run yt-dlp: {e}"))?;
    if !output.status.success() {
        return Err(friendly_error(&String::from_utf8_lossy(&output.stderr)));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let (downloaded_path, duration_seconds) = parse_output(&stdout);

    let mut actual_path = match downloaded_path {
        Some(p) if p.is_file() => p,
        _ => find_downloaded_file(temp_dir)
            .await
            .ok_or_else(|| "yt-dlp finished without producing an audio file.".to_string())?,
    };

    if let (Some(ffmpeg), Some(artwork_url)) =
        (ffmpeg_bin, options.artwork_url.as_deref().filter(|url| !url.trim().is_empty()))
    {
        if let Some(artwork_path) =
            embed_album_artwork(ffmpeg, &actual_path, artwork_url, temp_dir).await
        {
            actual_path = artwork_path;
        }
    }

    let bytes_data = tokio::fs::read(&actual_path)
        .await
        .map_err(|e| format!("Could not read downloaded audio file: {e}"))?;
    if bytes_data.is_empty() {
        return Err("yt-dlp produced an empty audio file.".to_string());
    }
    if bytes_data.len() > MAX_AUDIO_BYTES {
        return Err("This track exceeds the 300 MB offline library limit.".to_string());
    }

    let ext = actual_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_else(|| "m4a".to_string());
    let mime_type = mime_for_extension(&ext).to_string();

    let mut saved_path: Option<String> = None;
    if options.save_to_music_dir.unwrap_or(true) {
        // Do not silently report success when the optional filesystem copy fails.
        // The IndexedDB/library copy is handled by the frontend, but users who
        // enabled the Music-folder export explicitly asked for a second copy.
        let base_dir = app
            .path()
            .audio_dir()
            .or_else(|_| app.path().download_dir())
            .map_err(|e| format!("Could not locate the Music or Downloads folder: {e}"))?;

        let artist_dir = sanitize_filename_part(&options.artist);
        let title_part = sanitize_filename_part(&options.title);
        let dest_dir = base_dir.join("Adi Music").join(&artist_dir);
        tokio::fs::create_dir_all(&dest_dir)
            .await
            .map_err(|e| format!("Could not create the Adi Music download folder: {e}"))?;

        let base_name = format!("{artist_dir} - {title_part}");
        let mut dest_file = dest_dir.join(format!("{base_name}.{ext}"));
        let mut suffix = 2_u32;
        while tokio::fs::try_exists(&dest_file)
            .await
            .map_err(|e| format!("Could not check the download destination: {e}"))?
        {
            dest_file = dest_dir.join(format!("{base_name} ({suffix}).{ext}"));
            suffix = suffix.saturating_add(1);
        }

        // Write beside the destination, then rename so interrupted writes never
        // leave a truncated file masquerading as a completed download.
        let temp_file = dest_dir.join(format!(
            ".{base_name}-{}-{suffix}.part",
            std::process::id()
        ));
        if let Err(error) = tokio::fs::write(&temp_file, &bytes_data).await {
            let _ = tokio::fs::remove_file(&temp_file).await;
            return Err(format!("Could not write the downloaded audio file: {error}"));
        }
        if let Err(error) = tokio::fs::rename(&temp_file, &dest_file).await {
            let _ = tokio::fs::remove_file(&temp_file).await;
            return Err(format!("Could not finalize the downloaded audio file: {error}"));
        }
        saved_path = Some(dest_file.to_string_lossy().into_owned());
    }

    encode_audio(
        &AudioInfo { duration_seconds, mime_type, extension: Some(ext), saved_path },
        &bytes_data,
    )
}

async fn find_downloaded_file(dir: &Path) -> Option<PathBuf> {
    let mut entries = tokio::fs::read_dir(dir).await.ok()?;
    while let Ok(Some(entry)) = entries.next_entry().await {
        let path = entry.path();
        if path.is_file() {
            let ext = path
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            if matches!(
                ext.as_str(),
                "m4a" | "mp3" | "opus" | "webm" | "ogg" | "flac" | "aac"
            ) {
                return Some(path);
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quotes_ffmpeg_metadata_values() {
        assert_eq!(quote_ffmpeg_metadata("Blinding Lights"), "'Blinding Lights'");
        assert_eq!(quote_ffmpeg_metadata("Guns N' Roses"), r#"'Guns N'\'' Roses'"#);
    }

    #[test]
    fn reads_printed_values() {
        let (path, duration) = parse_output("duration:158.6\nfilepath:/tmp/track.m4a\n");
        assert_eq!(path, Some(PathBuf::from("/tmp/track.m4a")));
        assert_eq!(duration, 159);
        assert_eq!(parse_output("duration:NA\n"), (None, 0));
    }
}
