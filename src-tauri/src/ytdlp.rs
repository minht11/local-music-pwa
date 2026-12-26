use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{LazyLock, Mutex};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;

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

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct YtdlpStatus {
    pub available: bool,
    pub version: Option<String>,
    pub ffmpeg_available: bool,
    pub ffmpeg_version: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct YtdlpMetadata {
    pub video_id: String,
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    pub duration_seconds: u64,
    pub thumbnail: Option<String>,
    pub release_year: Option<String>,
    pub release_date: Option<String>,
    pub genre: Option<String>,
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

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct YtdlpDownloadProgress {
    pub video_id: String,
    pub stage: String,
    pub progress: f64,
    pub downloaded_bytes: Option<u64>,
    pub total_bytes: Option<u64>,
    pub speed: Option<String>,
    pub eta: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct YtdlpDownloadResult {
    pub data: String,
    pub bytes: u64,
    pub duration_seconds: u64,
    pub mime_type: String,
    pub extension: String,
    pub saved_path: Option<String>,
}

pub fn validate_video_id(video_id: &str) -> Result<&str, String> {
    let trimmed = video_id.trim();
    if trimmed.len() < 6
        || trimmed.len() > 20
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("Invalid track identifier.".to_string());
    }
    Ok(trimmed)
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

fn find_binary(name: &str) -> Option<PathBuf> {
    let exe_name = if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_string()
    };

    if let Ok(path_var) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let candidate = dir.join(&exe_name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    let mut extra_dirs: Vec<PathBuf> = Vec::new();
    if cfg!(target_os = "macos") {
        extra_dirs.push(PathBuf::from("/opt/homebrew/bin"));
        extra_dirs.push(PathBuf::from("/usr/local/bin"));
        extra_dirs.push(PathBuf::from("/opt/local/bin"));
    } else if cfg!(target_os = "linux") {
        extra_dirs.push(PathBuf::from("/usr/local/bin"));
        extra_dirs.push(PathBuf::from("/usr/bin"));
    }
    if let Ok(home) = std::env::var("HOME") {
        let home_path = PathBuf::from(home);
        extra_dirs.push(home_path.join(".local/bin"));
        extra_dirs.push(home_path.join("bin"));
    }
    #[cfg(windows)]
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        let base = PathBuf::from(local_app_data);
        extra_dirs.push(base.join("Microsoft/WinGet/Links"));
        extra_dirs.push(base.join("Programs/yt-dlp"));
    }

    for dir in extra_dirs {
        let candidate = dir.join(&exe_name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

async fn probe_version(bin: &Path, arg: &str) -> Option<String> {
    let mut cmd = Command::new(bin);
    cmd.arg(arg)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let output = tokio::time::timeout(std::time::Duration::from_secs(5), cmd.output())
        .await
        .ok()?
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let line = String::from_utf8_lossy(&output.stdout)
        .lines()
        .next()?
        .trim()
        .to_string();
    if line.is_empty() {
        None
    } else {
        Some(line)
    }
}

pub async fn status() -> YtdlpStatus {
    let ytdlp_bin = find_binary("yt-dlp");
    let ffmpeg_bin = find_binary("ffmpeg");

    let version = match &ytdlp_bin {
        Some(bin) => probe_version(bin, "--version").await,
        None => None,
    };
    let ffmpeg_version = match &ffmpeg_bin {
        Some(bin) => probe_version(bin, "-version").await,
        None => None,
    };

    YtdlpStatus {
        available: ytdlp_bin.is_some() && version.is_some(),
        version,
        ffmpeg_available: ffmpeg_bin.is_some() && ffmpeg_version.is_some(),
        ffmpeg_version,
    }
}

pub async fn fetch_metadata(video_id: &str) -> Result<YtdlpMetadata, String> {
    let clean_id = validate_video_id(video_id)?;
    let ytdlp_bin = find_binary("yt-dlp")
        .ok_or_else(|| "yt-dlp is not installed on this system.".to_string())?;

    let url = format!("https://music.youtube.com/watch?v={clean_id}");
    let mut cmd = Command::new(ytdlp_bin);
    cmd.args([
        "--dump-single-json",
        "--no-download",
        "--no-playlist",
        "--no-warnings",
        "--",
        &url,
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);

    let output = tokio::time::timeout(std::time::Duration::from_secs(20), cmd.output())
        .await
        .map_err(|_| "yt-dlp metadata lookup timed out.".to_string())?
        .map_err(|e| format!("Failed to run yt-dlp: {e}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(friendly_ytdlp_error(&stderr));
    }

    let info: Value = serde_json::from_slice(&output.stdout)
        .map_err(|e| format!("yt-dlp returned invalid metadata JSON: {e}"))?;

    let title = info
        .get("track")
        .and_then(Value::as_str)
        .or_else(|| info.get("title").and_then(Value::as_str))
        .unwrap_or("Unknown title")
        .trim()
        .to_string();

    let artist = info
        .get("artist")
        .and_then(Value::as_str)
        .or_else(|| info.get("uploader").and_then(Value::as_str))
        .or_else(|| info.get("channel").and_then(Value::as_str))
        .unwrap_or("Unknown artist")
        .trim_end_matches(" - Topic")
        .trim()
        .to_string();

    let album = info
        .get("album")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let duration_seconds = info
        .get("duration")
        .and_then(Value::as_u64)
        .or_else(|| info.get("duration").and_then(Value::as_f64).map(|d| d.round() as u64))
        .unwrap_or(0);

    let thumbnail = info
        .get("thumbnail")
        .and_then(Value::as_str)
        .map(str::to_string);

    let release_date = info
        .get("release_date")
        .and_then(Value::as_str)
        .or_else(|| info.get("upload_date").and_then(Value::as_str))
        .map(str::to_string);

    let release_year = info
        .get("release_year")
        .and_then(Value::as_u64)
        .map(|y| y.to_string())
        .or_else(|| {
            release_date
                .as_deref()
                .and_then(|d| d.get(..4))
                .map(str::to_string)
        });

    let genre = info
        .get("genre")
        .and_then(Value::as_str)
        .or_else(|| info.get("categories").and_then(|c| c.get(0)).and_then(Value::as_str))
        .map(str::to_string);

    Ok(YtdlpMetadata {
        video_id: clean_id.to_string(),
        title,
        artist,
        album,
        duration_seconds,
        thumbnail,
        release_year,
        release_date,
        genre,
    })
}

fn friendly_ytdlp_error(stderr: &str) -> String {
    let lower = stderr.to_ascii_lowercase();
    if lower.contains("drm") || lower.contains("widevine") {
        return "This track is DRM-protected and cannot be downloaded.".to_string();
    }
    if lower.contains("private video") || lower.contains("members-only") || lower.contains("sign in") {
        return "This track requires authorization or is private and cannot be downloaded.".to_string();
    }
    if lower.contains("not available in your country") || lower.contains("geo") {
        return "This track is not available in your region.".to_string();
    }
    if lower.contains("video unavailable") || lower.contains("removed") {
        return "This track is no longer available on YouTube Music.".to_string();
    }
    if lower.contains("http error 429") || lower.contains("too many requests") {
        return "Rate limited by YouTube. Please try again in a moment.".to_string();
    }
    let last_line = stderr
        .lines()
        .rev()
        .find(|line| !line.trim().is_empty())
        .unwrap_or("yt-dlp failed to download the audio.");
    last_line.trim_start_matches("ERROR:").trim().to_string()
}

fn parse_progress_line(video_id: &str, line: &str) -> Option<YtdlpDownloadProgress> {
    let payload = line.strip_prefix("download:")?;
    let parts: Vec<&str> = payload.split('|').collect();
    if parts.len() < 5 {
        return None;
    }
    let percent = parts[0]
        .trim()
        .trim_end_matches('%')
        .parse::<f64>()
        .unwrap_or(0.0)
        .clamp(0.0, 100.0);
    let downloaded_bytes = parts[1].trim().parse::<u64>().ok();
    let total_bytes = parts[2].trim().parse::<u64>().ok();
    let speed = {
        let s = parts[3].trim();
        if s.is_empty() || s == "NA" { None } else { Some(s.to_string()) }
    };
    let eta = {
        let s = parts[4].trim();
        if s.is_empty() || s == "NA" { None } else { Some(s.to_string()) }
    };
    Some(YtdlpDownloadProgress {
        video_id: video_id.to_string(),
        stage: "downloading".to_string(),
        progress: percent,
        downloaded_bytes,
        total_bytes,
        speed,
        eta,
    })
}

// yt-dlp passes postprocessor arguments as a single string. Quote metadata
// values so spaces and apostrophes remain part of the value, not new args.
fn quote_ffmpeg_metadata(value: &str) -> String {
    format!("'{}'", value.replace('\'', r#"'\''"#))
}

fn is_valid_album_artwork_url(artwork_url: &str) -> bool {
    let Ok(parsed) = reqwest::Url::parse(artwork_url) else {
        return false;
    };
    if parsed.scheme() != "https" {
        return false;
    }
    let Some(host) = parsed.host_str().map(str::to_ascii_lowercase) else {
        return false;
    };
    !(host == "ytimg.com"
        || host.ends_with(".ytimg.com")
        || host == "youtube.com"
        || host.ends_with(".youtube.com")
        || host == "googlevideo.com"
        || host.ends_with(".googlevideo.com")
        // YouTube Music's high-resolution album/video thumbnails also use
        // Googleusercontent and ggpht hosts, not only i.ytimg.com.
        || host == "googleusercontent.com"
        || host.ends_with(".googleusercontent.com")
        || host == "ggpht.com"
        || host.ends_with(".ggpht.com"))
}

/// Embed a verified album-cover image without ever using the YouTube video frame.
async fn embed_album_artwork(
    ffmpeg_bin: &Path,
    audio_path: &Path,
    artwork_url: &str,
    temp_dir: &Path,
) -> Option<PathBuf> {
    if !is_valid_album_artwork_url(artwork_url) {
        return None;
    }
    let parsed = reqwest::Url::parse(artwork_url).ok()?;

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .user_agent("Adi Music/0.1 album artwork")
        .build()
        .ok()?;
    let response = client.get(parsed).send().await.ok()?;
    if !response.status().is_success()
        || response.content_length().is_some_and(|length| length > 12 * 1024 * 1024)
    {
        return None;
    }
    let image = response.bytes().await.ok()?;
    if image.is_empty() || image.len() > 12 * 1024 * 1024 {
        return None;
    }

    let cover_path = temp_dir.join("album-cover-image");
    tokio::fs::write(&cover_path, &image).await.ok()?;

    let extension = audio_path.extension()?.to_str()?;
    let output_path = temp_dir.join(format!("track-with-artwork.{extension}"));
    let mut command = Command::new(ffmpeg_bin);
    command.args([
        "-hide_banner",
        "-loglevel", "error",
        "-i",
    ]).arg(audio_path).args([
        "-i",
    ]).arg(&cover_path).args([
        "-map", "0:a:0",
        "-map", "1:v:0",
        "-map_metadata", "0",
        "-c:a", "copy",
        "-c:v", "mjpeg",
        "-disposition:v:0", "attached_pic",
        "-metadata:s:v:0", "title=Album cover",
        "-metadata:s:v:0", "comment=Cover (front)",
        "-y",
    ]).arg(&output_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    command.creation_flags(0x08000000);

    let output = tokio::time::timeout(std::time::Duration::from_secs(30), command.output())
        .await
        .ok()?
        .ok()?;
    if output.status.success() {
        let metadata = tokio::fs::metadata(&output_path).await.ok()?;
        if metadata.len() > 0 {
            return Some(output_path);
        }
    }
    let _ = tokio::fs::remove_file(&output_path).await;
    None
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

pub async fn download_audio(
    app: &AppHandle,
    options: YtdlpDownloadOptions,
) -> Result<YtdlpDownloadResult, String> {
    let clean_id = validate_video_id(&options.video_id)?.to_string();
    let _guard = DownloadGuard::acquire(&clean_id)?;

    let ytdlp_bin = find_binary("yt-dlp").ok_or_else(|| {
        "yt-dlp was not found on your computer. Install yt-dlp (and ffmpeg for metadata/artwork embedding) to download Discovery tracks."
            .to_string()
    })?;
    let ffmpeg_bin = find_binary("ffmpeg");

    let emit_progress = |stage: &str, progress: f64| {
        let _ = app.emit(
            "discovery://download-progress",
            YtdlpDownloadProgress {
                video_id: clean_id.clone(),
                stage: stage.to_string(),
                progress,
                downloaded_bytes: None,
                total_bytes: None,
                speed: None,
                eta: None,
            },
        );
    };

    emit_progress("resolving", 0.0);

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
) -> Result<YtdlpDownloadResult, String> {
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
        "--max-downloads".into(),
        "1".into(),
        "--playlist-items".into(),
        "1".into(),
        "--newline".into(),
        "--progress".into(),
        "--progress-template".into(),
        "download:%(progress._percent_str)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.speed)s|%(progress.eta)s".into(),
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

    let mut cmd = Command::new(ytdlp_bin);
    cmd.args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start yt-dlp: {e}"))?;

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    let mut downloaded_filepath: Option<PathBuf> = None;
    let mut duration_seconds: u64 = 0;

    // yt-dlp writes its live progress template to stderr; --print metadata
    // (filepath/duration) is written to stdout. Consume both streams concurrently.
    let stderr_app = app.clone();
    let stderr_video_id = clean_id.to_string();
    let stderr_handle = tokio::spawn(async move {
        let mut buf = String::new();
        if let Some(err) = stderr {
            let mut reader = BufReader::new(err).lines();
            while let Ok(Some(line)) = reader.next_line().await {
                if let Some(progress) = parse_progress_line(&stderr_video_id, &line) {
                    let _ = stderr_app.emit("discovery://download-progress", progress);
                }
                buf.push_str(&line);
                buf.push('\\n');
            }
        }
        buf
    });

    if let Some(out) = stdout {
        let mut reader = BufReader::new(out).lines();
        while let Ok(Some(line)) = reader.next_line().await {
            if let Some(progress) = parse_progress_line(clean_id, &line) {
                let _ = app.emit("discovery://download-progress", progress);
            } else if line.starts_with("[ExtractAudio]") || line.starts_with("[EmbedThumbnail]") || line.starts_with("[Metadata]") {
                let _ = app.emit(
                    "discovery://download-progress",
                    YtdlpDownloadProgress {
                        video_id: clean_id.to_string(),
                        stage: "embedding".to_string(),
                        progress: 96.0,
                        downloaded_bytes: None,
                        total_bytes: None,
                        speed: None,
                        eta: None,
                    },
                );
            } else if let Some(path_str) = line.strip_prefix("filepath:") {
                downloaded_filepath = Some(PathBuf::from(path_str.trim()));
            } else if let Some(dur_str) = line.strip_prefix("duration:") {
                if let Ok(d) = dur_str.trim().parse::<f64>() {
                    duration_seconds = d.round().max(0.0) as u64;
                }
            }
        }
    }

    let status = tokio::time::timeout(std::time::Duration::from_secs(300), child.wait())
        .await
        .map_err(|_| "yt-dlp download timed out.".to_string())?
        .map_err(|e| format!("yt-dlp process error: {e}"))?;
    let stderr_text = stderr_handle.await.unwrap_or_default();

    if !status.success() {
        return Err(friendly_ytdlp_error(&stderr_text));
    }

    let mut actual_path = match downloaded_filepath {
        Some(p) if p.is_file() => p,
        _ => find_downloaded_file(temp_dir)
            .await
            .ok_or_else(|| "yt-dlp finished without producing an audio file.".to_string())?,
    };

    if let (Some(ffmpeg), Some(artwork_url)) =
        (ffmpeg_bin, options.artwork_url.as_deref().filter(|url| !url.trim().is_empty()))
    {
        emit_embedding_progress(app, clean_id);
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
    if bytes_data.len() > 300 * 1024 * 1024 {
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

    let _ = app.emit(
        "discovery://download-progress",
        YtdlpDownloadProgress {
            video_id: clean_id.to_string(),
            stage: "completed".to_string(),
            progress: 100.0,
            downloaded_bytes: Some(bytes_data.len() as u64),
            total_bytes: Some(bytes_data.len() as u64),
            speed: None,
            eta: None,
        },
    );

    Ok(YtdlpDownloadResult {
        data: BASE64.encode(&bytes_data),
        bytes: bytes_data.len() as u64,
        duration_seconds,
        mime_type,
        extension: ext,
        saved_path,
    })
}

fn emit_embedding_progress(app: &AppHandle, video_id: &str) {
    let _ = app.emit(
        "discovery://download-progress",
        YtdlpDownloadProgress {
            video_id: video_id.to_string(),
            stage: "embedding".to_string(),
            progress: 96.0,
            downloaded_bytes: None,
            total_bytes: None,
            speed: None,
            eta: None,
        },
    );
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
    fn rejects_video_frames_as_album_artwork() {
        assert!(is_valid_album_artwork_url("https://is1-ssl.mzstatic.com/image.jpg"));
        assert!(is_valid_album_artwork_url("https://cdn.example.com/cover.webp"));
        assert!(!is_valid_album_artwork_url("http://cdn.example.com/cover.jpg"));
        assert!(!is_valid_album_artwork_url("https://i.ytimg.com/vi/example/hqdefault.jpg"));
        assert!(!is_valid_album_artwork_url("https://music.youtube.com/cover.jpg"));
        assert!(!is_valid_album_artwork_url("https://lh3.googleusercontent.com/yt-thumbnail.jpg"));
        assert!(!is_valid_album_artwork_url("https://yt3.ggpht.com/yt-thumbnail.jpg"));
        assert!(!is_valid_album_artwork_url("file:///tmp/cover.jpg"));
        assert!(!is_valid_album_artwork_url("not a url"));
    }

    #[test]
    fn quotes_ffmpeg_metadata_values() {
        assert_eq!(quote_ffmpeg_metadata("Blinding Lights"), "'Blinding Lights'");
        assert_eq!(quote_ffmpeg_metadata("Guns N' Roses"), r#"'Guns N'\'' Roses'"#);
    }

    #[test]
    fn validates_youtube_video_ids() {
        assert!(validate_video_id("ApXoWvfEYVU").is_ok());
        assert!(validate_video_id("dQw4w9WgXcQ").is_ok());
        assert!(validate_video_id("abc_123-XYZ").is_ok());
        assert!(validate_video_id("").is_err());
        assert!(validate_video_id("abc").is_err());
        assert!(validate_video_id("id;rm -rf /").is_err());
        assert!(validate_video_id("../etc/passwd").is_err());
    }

    #[test]
    fn parses_ytdlp_progress_template() {
        let parsed = parse_progress_line(
            "ApXoWvfEYVU",
            "download:45.2%|1572864|3479787|1.2MiB/s|00:02",
        )
        .expect("should parse the exact yt-dlp progress-template output");
        assert_eq!(parsed.video_id, "ApXoWvfEYVU");
        assert!((parsed.progress - 45.2).abs() < 0.01);
        assert_eq!(parsed.downloaded_bytes, Some(1572864));
        assert_eq!(parsed.total_bytes, Some(3479787));
        assert_eq!(parsed.speed.as_deref(), Some("1.2MiB/s"));
        assert_eq!(parsed.eta.as_deref(), Some("00:02"));
    }

    #[test]
    fn maps_friendly_ytdlp_errors() {
        assert!(friendly_ytdlp_error("ERROR: This video is DRM protected")
            .to_lowercase()
            .contains("drm"));
        assert!(friendly_ytdlp_error("ERROR: Private video")
            .to_lowercase()
            .contains("private"));
        assert!(friendly_ytdlp_error("ERROR: HTTP Error 429: Too Many Requests")
            .to_lowercase()
            .contains("rate limited"));
    }
}
