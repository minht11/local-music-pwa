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
    if host == "ytimg.com"
        || host.ends_with(".ytimg.com")
        || host == "youtube.com"
        || host.ends_with(".youtube.com")
        || host == "googlevideo.com"
        || host.ends_with(".googlevideo.com")
    {
        return false;
    }

    let is_google_image_host = host == "googleusercontent.com"
        || host.ends_with(".googleusercontent.com")
        || host == "ggpht.com"
        || host.ends_with(".ggpht.com");
    if !is_google_image_host {
        return true;
    }

    let path = parsed.path().to_ascii_lowercase();
    let query = format!(
        "{}{}",
        parsed.query().unwrap_or_default(),
        parsed.fragment().unwrap_or_default()
    )
    .to_ascii_lowercase();
    let path_and_query = format!("{path}{query}");
    let has_avatar_size = path_and_query.split('=').any(|value| {
        let value = value.strip_prefix('s').unwrap_or("");
        let digits = value
            .chars()
            .take_while(|character| character.is_ascii_digit())
            .count();
        digits >= 2 && value[digits..].starts_with("-c")
    });
    let is_avatar_path = path.starts_with("/a/")
        || path.starts_with("/a-/")
        || path.starts_with("/ytc/")
        || has_avatar_size;
    !is_avatar_path
}

pub struct TrackMetadata<'a> {
    pub title: &'a str,
    pub artist: &'a str,
    pub album: Option<&'a str>,
    pub year: Option<&'a str>,
    pub genre: Option<&'a str>,
}

impl TrackMetadata<'_> {
    /// One argument per tag, so that spaces and quotes need no escaping.
    fn ffmpeg_args(&self) -> Vec<String> {
        [
            ("title", Some(self.title)),
            ("artist", Some(self.artist)),
            ("album", self.album),
            ("date", self.year),
            ("genre", self.genre),
        ]
        .into_iter()
        .filter_map(|(tag, value)| Some((tag, value?.trim())))
        .filter(|(_, value)| !value.is_empty())
        .flat_map(|(tag, value)| ["-metadata".to_string(), format!("{tag}={value}")])
        .collect()
    }
}

async fn fetch_album_artwork(artwork_url: &str, temp_dir: &Path) -> Option<PathBuf> {
    if !is_valid_album_artwork_url(artwork_url) {
        return None;
    }

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .user_agent("Adi Music/0.1 album artwork")
        .build()
        .ok()?;
    let response = client.get(artwork_url).send().await.ok()?;
    if !response.status().is_success()
        || response.content_length().is_some_and(|length| length > 12 * 1024 * 1024)
    {
        return None;
    }
    let image = response.bytes().await.ok()?;
    if image.is_empty() || image.len() > 12 * 1024 * 1024 {
        return None;
    }

    let path = temp_dir.join("album-cover-image");
    tokio::fs::write(&path, &image).await.ok()?;
    Some(path)
}

async fn run_metadata_ffmpeg(
    ffmpeg_bin: &Path,
    audio_path: &Path,
    artwork_path: Option<&Path>,
    output_path: &Path,
    metadata: &TrackMetadata<'_>,
) -> bool {
    let mut ffmpeg = command(ffmpeg_bin);
    ffmpeg
        .args(["-hide_banner", "-loglevel", "error", "-i"])
        .arg(audio_path);
    if let Some(artwork_path) = artwork_path {
        ffmpeg.args(["-i"]).arg(artwork_path);
    }
    ffmpeg.args(["-map", "0:a:0", "-map_metadata", "0", "-c:a", "copy"]);
    ffmpeg.args(metadata.ffmpeg_args());
    if artwork_path.is_some() {
        ffmpeg.args([
            "-map",
            "1:v:0",
            "-c:v",
            "mjpeg",
            "-disposition:v:0",
            "attached_pic",
            "-metadata:s:v:0",
            "title=Album cover",
            "-metadata:s:v:0",
            "comment=Cover (front)",
        ]);
    }
    let output = ffmpeg.arg("-y").arg(output_path);

    let output = tokio::time::timeout(std::time::Duration::from_secs(30), output.output())
        .await
        .ok()
        .and_then(|result| result.ok());
    output.is_some_and(|output| output.status.success())
}

/// Embed title, artist, album and a verified album cover when ffmpeg supports them.
pub async fn embed_track_metadata(
    ffmpeg_bin: &Path,
    audio_path: &Path,
    artwork_url: Option<&str>,
    metadata: &TrackMetadata<'_>,
    temp_dir: &Path,
) -> Option<PathBuf> {
    let extension = audio_path.extension()?.to_str()?;
    let output_path = temp_dir.join(format!("track-with-metadata.{extension}"));

    let artwork_path = if let Some(url) = artwork_url {
        fetch_album_artwork(url, temp_dir).await
    } else {
        None
    };

    let with_artwork = artwork_path.as_deref();
    let embedded = run_metadata_ffmpeg(
        ffmpeg_bin,
        audio_path,
        with_artwork,
        &output_path,
        metadata,
    )
    .await;
    if !embedded {
        let _ = tokio::fs::remove_file(&output_path).await;
        if with_artwork.is_none() {
            return None;
        }
        let tagged_without_artwork = run_metadata_ffmpeg(
            ffmpeg_bin,
            audio_path,
            None,
            &output_path,
            metadata,
        )
        .await;
        if !tagged_without_artwork {
            return None;
        }
    }

    // The audio is copied as is, so a noticeably smaller file lost part of the song.
    let original_size = tokio::fs::metadata(audio_path).await.ok()?.len();
    let tagged_size = tokio::fs::metadata(&output_path).await.ok()?.len();
    (tagged_size > 0 && tagged_size >= original_size / 10 * 9).then_some(output_path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn passes_tags_as_whole_arguments() {
        let metadata = TrackMetadata {
            title: "Sweet Child O' Mine",
            artist: "Guns N' Roses",
            album: Some(" Appetite for \"Destruction\" "),
            year: None,
            genre: Some(""),
        };
        assert_eq!(
            metadata.ffmpeg_args(),
            [
                "-metadata",
                "title=Sweet Child O' Mine",
                "-metadata",
                "artist=Guns N' Roses",
                "-metadata",
                "album=Appetite for \"Destruction\"",
            ]
        );
    }

    #[test]
    fn rejects_video_frames_as_album_artwork() {
        assert!(is_valid_album_artwork_url("https://is1-ssl.mzstatic.com/image.jpg"));
        assert!(is_valid_album_artwork_url("https://cdn.example.com/cover.webp"));
        assert!(is_valid_album_artwork_url(
            "https://lh3.googleusercontent.com/album-cover=w544-h544-l90-rj"
        ));
        assert!(is_valid_album_artwork_url(
            "https://yt3.ggpht.com/album-cover=w544-h544-l90-rj"
        ));
        assert!(!is_valid_album_artwork_url("http://cdn.example.com/cover.jpg"));
        assert!(!is_valid_album_artwork_url("https://i.ytimg.com/vi/example/hqdefault.jpg"));
        assert!(!is_valid_album_artwork_url("https://music.youtube.com/cover.jpg"));
        assert!(!is_valid_album_artwork_url(
            "http://lh3.googleusercontent.com/album-cover=w544-h544-l90-rj"
        ));
        assert!(!is_valid_album_artwork_url("https://lh3.googleusercontent.com/a-/avatar=w96"));
        assert!(!is_valid_album_artwork_url(
            "https://yt3.ggpht.com/ytc/avatar=s88-c-k-c0x00ffffff-no-rj"
        ));
        assert!(!is_valid_album_artwork_url("file:///tmp/cover.jpg"));
        assert!(!is_valid_album_artwork_url("not a url"));
    }
}
