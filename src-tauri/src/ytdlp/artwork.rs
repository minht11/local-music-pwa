use std::path::{Path, PathBuf};

use super::binary::command;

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
pub async fn embed_album_artwork(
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
    let mut ffmpeg = command(ffmpeg_bin);
    ffmpeg.args([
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
    ]).arg(&output_path);

    let output = tokio::time::timeout(std::time::Duration::from_secs(30), ffmpeg.output())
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
}
