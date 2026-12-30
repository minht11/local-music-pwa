//! Copies of downloaded songs in the user's Music folder.

use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};
use tokio::sync::Mutex;

/// Songs with the same name must not pick the same free file name at the same time.
static SAVING: Mutex<()> = Mutex::const_new(());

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

/// Stores a song as `Music/Adi Music/<artist>/<artist> - <title>.<extension>`.
pub async fn save_song(
    app: &AppHandle,
    artist: &str,
    title: &str,
    extension: &str,
    audio: &[u8],
) -> Result<PathBuf, String> {
    let base_dir = app
        .path()
        .audio_dir()
        .or_else(|_| app.path().download_dir())
        .map_err(|e| format!("Could not locate the Music or Downloads folder: {e}"))?;
    save_song_in(&base_dir.join("Adi Music"), artist, title, extension, audio).await
}

async fn save_song_in(
    folder: &Path,
    artist: &str,
    title: &str,
    extension: &str,
    audio: &[u8],
) -> Result<PathBuf, String> {
    let _saving = SAVING.lock().await;
    let artist = sanitize_filename_part(artist);
    let folder = folder.join(&artist);
    tokio::fs::create_dir_all(&folder)
        .await
        .map_err(|e| format!("Could not create the Adi Music download folder: {e}"))?;

    let base_name = format!("{artist} - {}", sanitize_filename_part(title));
    let mut destination = folder.join(format!("{base_name}.{extension}"));
    let mut suffix = 2_u32;
    while tokio::fs::try_exists(&destination)
        .await
        .map_err(|e| format!("Could not check the download destination: {e}"))?
    {
        if is_same_file(&destination, audio).await {
            return Ok(destination);
        }
        destination = folder.join(format!("{base_name} ({suffix}).{extension}"));
        suffix = suffix.saturating_add(1);
    }

    // Write beside the destination, then rename so interrupted writes never
    // leave a truncated file masquerading as a completed download.
    let partial = folder.join(format!(".{base_name}-{}.part", std::process::id()));
    if let Err(error) = tokio::fs::write(&partial, audio).await {
        let _ = tokio::fs::remove_file(&partial).await;
        return Err(format!("Could not write the downloaded audio file: {error}"));
    }
    if let Err(error) = tokio::fs::rename(&partial, &destination).await {
        let _ = tokio::fs::remove_file(&partial).await;
        return Err(format!("Could not finalize the downloaded audio file: {error}"));
    }
    Ok(destination)
}

async fn is_same_file(path: &Path, content: &[u8]) -> bool {
    let has_same_size = tokio::fs::metadata(path)
        .await
        .is_ok_and(|metadata| metadata.len() == content.len() as u64);
    has_same_size && tokio::fs::read(path).await.is_ok_and(|existing| existing == content)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn saves_a_song_once() {
        let folder = std::env::temp_dir().join(format!("adi-music-folder-test-{}", std::process::id()));
        let save = |audio: &'static [u8]| save_song_in(&folder, "Guns N' Roses", "What? / Why", "m4a", audio);

        let first = save(b"one").await.unwrap();
        assert_eq!(first, folder.join("Guns N' Roses/Guns N' Roses - What Why.m4a"));
        assert_eq!(save(b"one").await.unwrap(), first);

        let other = save(b"two").await.unwrap();
        assert_eq!(other, folder.join("Guns N' Roses/Guns N' Roses - What Why (2).m4a"));
        assert_eq!(std::fs::read(&first).unwrap(), b"one");
        assert_eq!(std::fs::read_dir(first.parent().unwrap()).unwrap().count(), 2);

        std::fs::remove_dir_all(&folder).unwrap();
    }
}
