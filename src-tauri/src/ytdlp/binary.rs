use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::process::Command;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct YtdlpStatus {
    pub available: bool,
    pub version: Option<String>,
    pub ffmpeg_available: bool,
    pub ffmpeg_version: Option<String>,
}

/// Prepares a child process without input or a console window that ends with its owner.
pub fn command(program: &Path) -> Command {
    let mut command = Command::new(program);
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);
    command
}

/// First yt-dlp release that knows `--js-runtimes`.
const JS_RUNTIMES_VERSION: [u32; 3] = [2025, 11, 12];

fn supports_js_runtimes(version: &str) -> bool {
    let parts: Vec<u32> = version.split('.').map_while(|part| part.parse().ok()).collect();
    parts.as_slice() >= JS_RUNTIMES_VERSION.as_slice()
}

/// yt-dlp needs a JavaScript runtime to read YouTube's audio formats, but by itself only
/// looks for Deno, and only on a `PATH` that desktop apps often do not receive.
pub async fn js_runtime_args(ytdlp: &Path) -> Vec<String> {
    if !probe_version(ytdlp, "--version").await.is_some_and(|version| supports_js_runtimes(&version)) {
        return Vec::new();
    }
    ["deno", "node", "bun"]
        .into_iter()
        .filter_map(|runtime| Some((runtime, find_binary(runtime)?)))
        .flat_map(|(runtime, path)| ["--js-runtimes".to_string(), format!("{runtime}:{}", path.display())])
        .collect()
}

/// The `bin` folder of every Python version, newest first.
fn python_script_dirs(versions_dir: &Path) -> Vec<PathBuf> {
    let version = |path: &PathBuf| -> Vec<u32> {
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        name.split('.').map_while(|part| part.parse().ok()).collect()
    };
    let mut versions: Vec<PathBuf> = std::fs::read_dir(versions_dir)
        .into_iter()
        .flatten()
        .filter_map(|entry| Some(entry.ok()?.path()))
        .collect();
    versions.sort_by_key(|path| std::cmp::Reverse(version(path)));
    versions.into_iter().map(|path| path.join("bin")).collect()
}

pub fn find_binary(name: &str) -> Option<PathBuf> {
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
        extra_dirs.extend(python_script_dirs(Path::new("/Library/Frameworks/Python.framework/Versions")));
    } else if cfg!(target_os = "linux") {
        extra_dirs.push(PathBuf::from("/usr/local/bin"));
        extra_dirs.push(PathBuf::from("/usr/bin"));
    }
    if let Ok(home) = std::env::var("HOME") {
        let home_path = PathBuf::from(home);
        extra_dirs.push(home_path.join(".local/bin"));
        extra_dirs.push(home_path.join("bin"));
        extra_dirs.push(home_path.join(".deno/bin"));
        extra_dirs.push(home_path.join(".bun/bin"));
        extra_dirs.push(home_path.join(".volta/bin"));
        // `pip install --user` with the Python of macOS or python.org.
        extra_dirs.extend(python_script_dirs(&home_path.join("Library/Python")));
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

/// The first start of a yt-dlp binary unpacks it and lets the system scan it, which takes
/// far longer than the later ones.
const PROBE_TIMEOUT: Duration = Duration::from_secs(30);

async fn probe_version(bin: &Path, arg: &str) -> Option<String> {
    let mut cmd = command(bin);
    cmd.arg(arg);
    let output = tokio::time::timeout(PROBE_TIMEOUT, cmd.output())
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

    let probe = |bin: Option<PathBuf>, arg: &'static str| async move { probe_version(&bin?, arg).await };
    let (version, ffmpeg_version) =
        tokio::join!(probe(ytdlp_bin.clone(), "--version"), probe(ffmpeg_bin.clone(), "-version"));

    YtdlpStatus {
        available: ytdlp_bin.is_some() && version.is_some(),
        version,
        ffmpeg_available: ffmpeg_bin.is_some() && ffmpeg_version.is_some(),
        ffmpeg_version,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_support_for_js_runtimes() {
        assert!(supports_js_runtimes("2025.11.12"));
        assert!(supports_js_runtimes("2026.12.06"));
        assert!(supports_js_runtimes("2026.12.06.232512"));
        assert!(!supports_js_runtimes("2025.10.22"));
        assert!(!supports_js_runtimes("unknown"));
    }
}
