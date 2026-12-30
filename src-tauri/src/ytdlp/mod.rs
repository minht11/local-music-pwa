//! Optional integration with a yt-dlp installation found on the computer.

mod artwork;
mod binary;
mod download;

pub(crate) use artwork::{embed_track_metadata, TrackMetadata};
pub(crate) use binary::find_binary;
pub use binary::{status, YtdlpStatus};
pub(crate) use download::DownloadGuard;
pub use download::{download_audio, YtdlpDownloadOptions};

fn validate_video_id(video_id: &str) -> Result<&str, String> {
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

pub(crate) const BOT_CHECK: &str = "YouTube is asking this connection to prove it is not a bot, so downloads are blocked for now. Wait a while before trying again.";

fn friendly_error(stderr: &str) -> String {
    // Warnings mention skipped formats, for example those with DRM, that did not cause the error.
    let errors: Vec<&str> = stderr.lines().filter(|line| line.starts_with("ERROR:")).collect();
    let stderr = if errors.is_empty() { stderr.to_string() } else { errors.join("\n") };
    let lower = stderr.to_ascii_lowercase();
    if lower.contains("drm") || lower.contains("widevine") {
        return "This track is DRM-protected and cannot be downloaded.".to_string();
    }
    if lower.contains("not a bot") {
        return BOT_CHECK.to_string();
    }
    if lower.contains("private video") || lower.contains("members-only") || lower.contains("sign in") {
        return "This track requires authorization or is private and cannot be downloaded.".to_string();
    }
    if lower.contains("not available in your country") || lower.contains("geo restriction") || lower.contains("geo-restricted") {
        return "This track is not available in your region.".to_string();
    }
    if lower.contains("video unavailable") || lower.contains("removed") {
        return "This track is no longer available on YouTube Music.".to_string();
    }
    if lower.contains("http error 429") || lower.contains("too many requests") {
        return "Rate limited by YouTube. Please try again in a moment.".to_string();
    }
    if lower.contains("http error 403") {
        return "YouTube refused the audio download (HTTP 403). Update yt-dlp, then try again.".to_string();
    }
    let last_line = stderr
        .lines()
        .rev()
        .find(|line| !line.trim().is_empty())
        .unwrap_or("yt-dlp failed to download the audio.");
    last_line.trim_start_matches("ERROR:").trim().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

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
    fn maps_friendly_ytdlp_errors() {
        assert!(friendly_error("ERROR: This video is DRM protected")
            .to_lowercase()
            .contains("drm"));
        assert!(friendly_error("ERROR: [youtube] id: Sign in to confirm you’re not a bot")
            .contains("blocked for now"));
        assert!(friendly_error("ERROR: Private video")
            .to_lowercase()
            .contains("private"));
        assert!(friendly_error("ERROR: HTTP Error 429: Too Many Requests")
            .to_lowercase()
            .contains("rate limited"));
        assert!(friendly_error("ERROR: unable to download video data: HTTP Error 403: Forbidden")
            .contains("Update yt-dlp"));
    }

    #[test]
    fn ignores_warnings_when_explaining_an_error() {
        let stderr = "WARNING: Some formats have been skipped as they are DRM protected\nERROR: [youtube] id: Video unavailable\n";
        assert!(friendly_error(stderr).contains("no longer available"));
    }
}
