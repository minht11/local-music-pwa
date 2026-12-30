use serde::Deserialize;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::Duration;
use tauri::AppHandle;

use super::artwork::{embed_track_metadata, TrackMetadata};
use super::binary::{command, find_binary, js_runtime_args};
use super::{friendly_error, validate_video_id};
use crate::audio_response::{encode_audio, AudioInfo, MAX_AUDIO_BYTES};
use crate::music_folder;

/// Covers the whole run, so that a stalled connection cannot block a song forever.
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(10 * 60);

static ACTIVE_DOWNLOADS: LazyLock<Mutex<HashSet<String>>> =
    LazyLock::new(|| Mutex::new(HashSet::new()));

/// Held while a song is downloaded, by whichever method.
pub(crate) struct DownloadGuard {
    video_id: String,
}

impl DownloadGuard {
    pub(crate) fn acquire(video_id: &str) -> Result<Self, String> {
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

    let result = fetch_tagged_audio(
        &ytdlp_bin,
        ffmpeg_bin.as_deref(),
        &clean_id,
        &options,
        &temp_dir,
    )
    .await;
    let _ = tokio::fs::remove_dir_all(&temp_dir).await;
    let DownloadedAudio { audio, extension, duration_seconds } = result?;

    // The library keeps its own copy, so a song is not lost if this one cannot be written.
    let (saved_path, save_error) = if options.save_to_music_dir.unwrap_or(true) {
        music_folder::save_song(app, &options.artist, &options.title, &extension, &audio)
            .await
            .map_or_else(|error| (None, Some(error)), |path| (Some(path.to_string_lossy().into_owned()), None))
    } else {
        (None, None)
    };

    encode_audio(
        &AudioInfo {
            duration_seconds,
            mime_type: mime_for_extension(&extension).to_string(),
            extension: Some(extension),
            saved_path,
            save_error,
        },
        &audio,
    )
}

struct DownloadedAudio {
    audio: Vec<u8>,
    extension: String,
    duration_seconds: u64,
}

async fn fetch_tagged_audio(
    ytdlp_bin: &Path,
    ffmpeg_bin: Option<&Path>,
    clean_id: &str,
    options: &YtdlpDownloadOptions,
    temp_dir: &Path,
) -> Result<DownloadedAudio, String> {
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

    // yt-dlp cannot convert without ffprobe, which some ffmpeg downloads do not include.
    if let Some(ffmpeg_dir) = ffmpeg_bin.and_then(converter_dir) {
        args.extend([
            "--ffmpeg-location".into(),
            ffmpeg_dir.to_string_lossy().into_owned(),
            "-f".into(),
            "bestaudio/best".into(),
            "-x".into(),
            "--audio-format".into(),
            audio_format.into(),
            "--audio-quality".into(),
            "0".into(),
            "--embed-metadata".into(),
        ]);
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
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    let (printed_path, duration_seconds) = parse_output(&stdout);
    let downloaded_path = match printed_path {
        Some(path) if path.is_file() => Some(path),
        // yt-dlp also fails if only a later step such as tagging did, which leaves the audio intact.
        _ if output.status.success() || is_postprocessing_error(&stderr) => find_downloaded_file(temp_dir).await,
        _ => None,
    };
    let Some(mut actual_path) = downloaded_path else {
        return Err(if output.status.success() {
            "yt-dlp finished without producing an audio file.".to_string()
        } else {
            friendly_error(&stderr)
        });
    };
    if !output.status.success() {
        eprintln!("yt-dlp reported an error after downloading the audio: {stderr}");
    }

    if let Some(ffmpeg) = ffmpeg_bin {
        let metadata = TrackMetadata {
            title: &options.title,
            artist: &options.artist,
            album: options.album.as_deref(),
            year: options.year.as_deref(),
            genre: options.genre.as_deref(),
        };
        let artwork_url = options.artwork_url.as_deref();
        match embed_track_metadata(ffmpeg, &actual_path, artwork_url, &metadata, temp_dir).await {
            Some(tagged_path) => actual_path = tagged_path,
            None => eprintln!("ffmpeg could not tag the download, keeping it untagged."),
        }
    }

    let audio = tokio::fs::read(&actual_path)
        .await
        .map_err(|e| format!("Could not read downloaded audio file: {e}"))?;
    if audio.is_empty() {
        return Err("yt-dlp produced an empty audio file.".to_string());
    }
    if audio.len() > MAX_AUDIO_BYTES {
        return Err("This track exceeds the 300 MB offline library limit.".to_string());
    }

    let extension = actual_path
        .extension()
        .and_then(|e| e.to_str())
        .map_or_else(|| "m4a".to_string(), str::to_ascii_lowercase);
    Ok(DownloadedAudio { audio, extension, duration_seconds })
}

fn converter_dir(ffmpeg_bin: &Path) -> Option<&Path> {
    let ffprobe = if cfg!(windows) { "ffprobe.exe" } else { "ffprobe" };
    ffmpeg_bin.with_file_name(ffprobe).is_file().then(|| ffmpeg_bin.parent()).flatten()
}

fn is_postprocessing_error(stderr: &str) -> bool {
    stderr.lines().any(|line| line.starts_with("ERROR: Postprocessing:"))
}

/// Finds the finished audio, not the partial output of a step that failed (`track.temp.m4a`).
async fn find_downloaded_file(dir: &Path) -> Option<PathBuf> {
    let mut entries = tokio::fs::read_dir(dir).await.ok()?;
    while let Ok(Some(entry)) = entries.next_entry().await {
        let path = entry.path();
        if path.is_file() && path.file_stem().is_some_and(|stem| stem == "track") {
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
    fn reads_printed_values() {
        let (path, duration) = parse_output("duration:158.6\nfilepath:/tmp/track.m4a\n");
        assert_eq!(path, Some(PathBuf::from("/tmp/track.m4a")));
        assert_eq!(duration, 159);
        assert_eq!(parse_output("duration:NA\n"), (None, 0));
    }

    #[tokio::test]
    async fn finds_the_finished_audio_after_a_failed_step() {
        assert!(is_postprocessing_error("WARNING: x\nERROR: Postprocessing: Conversion failed!"));
        assert!(!is_postprocessing_error("ERROR: unable to download video data: HTTP Error 403: Forbidden"));

        let dir = std::env::temp_dir().join(format!("adi-music-find-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        for name in ["track.temp.m4a", "track.m4a.part", "album-cover-image"] {
            std::fs::write(dir.join(name), "partial").unwrap();
        }
        assert_eq!(find_downloaded_file(&dir).await, None);
        std::fs::write(dir.join("track.m4a"), "audio").unwrap();
        assert_eq!(find_downloaded_file(&dir).await, Some(dir.join("track.m4a")));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Runs a download with a script in place of yt-dlp. `$dir` is the output folder.
    #[cfg(unix)]
    async fn download_with_script(name: &str, script: &str) -> Result<DownloadedAudio, String> {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("adi-music-{name}-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let bin = dir.join("yt-dlp");
        std::fs::write(&bin, format!("#!/bin/sh\ndir='{}'\n{script}\n", dir.display())).unwrap();
        std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        let options = YtdlpDownloadOptions {
            video_id: "dQw4w9WgXcQ".into(),
            title: "Song".into(),
            artist: "Artist".into(),
            album: None,
            year: None,
            genre: None,
            artwork_url: None,
            format: None,
            save_to_music_dir: None,
        };
        let result = fetch_tagged_audio(&bin, None, "dQw4w9WgXcQ", &options, &dir).await;
        std::fs::remove_dir_all(&dir).unwrap();
        result
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn accepts_audio_although_a_later_step_failed() {
        let download = download_with_script(
            "postprocessing",
            "printf audio > \"$dir/track.webm\"; echo duration:12.4; echo 'ERROR: Postprocessing: Conversion failed!' >&2; exit 1",
        )
        .await
        .unwrap();
        assert_eq!(download.audio, b"audio");
        assert_eq!(download.extension, "webm");
        assert_eq!(download.duration_seconds, 12);

        let download = download_with_script(
            "moved",
            "printf audio > \"$dir/track.m4a\"; echo \"filepath:$dir/track.m4a\"; exit 1",
        )
        .await
        .unwrap();
        assert_eq!(download.extension, "m4a");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn reports_genuine_failures() {
        let blocked = download_with_script(
            "blocked",
            "printf partial > \"$dir/track.m4a\"; echo 'ERROR: unable to download video data: HTTP Error 403: Forbidden' >&2; exit 1",
        )
        .await;
        assert!(blocked.err().unwrap().contains("HTTP 403"));

        let nothing = download_with_script("nothing", "exit 0").await;
        assert!(nothing.err().unwrap().contains("without producing an audio file"));
    }
}
