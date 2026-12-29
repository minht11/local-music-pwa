use discord_rich_presence::{
    activity::{Activity, ActivityType, Assets, StatusDisplayType, Timestamps},
    DiscordIpc, DiscordIpcClient,
};
use std::net::IpAddr;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

pub struct DiscordPresence(Mutex<Option<DiscordIpcClient>>);

fn validated_artwork_url(value: Option<&str>) -> Option<&str> {
    let value = value?.trim();
    let url = reqwest::Url::parse(value).ok()?;
    let host = url.host_str()?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || host.eq_ignore_ascii_case("localhost")
        || host.parse::<IpAddr>().is_ok()
    {
        return None;
    }
    Some(value)
}

impl DiscordPresence {
    pub fn new() -> Self {
        Self(Mutex::new(None))
    }
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PresencePayload {
    title: String,
    artist: String,
    album: Option<String>,
    artwork_url: Option<String>,
    duration_seconds: f64,
    position_seconds: f64,
    playing: bool,
}

// Talking to Discord blocks, so the commands must not run on the main thread.
#[tauri::command(async)]
pub fn discord_presence_update(
    state: tauri::State<'_, DiscordPresence>,
    payload: PresencePayload,
) -> Result<(), String> {
    // Keep the app ID available in local builds as well as CI builds.
    const DEFAULT_DISCORD_CLIENT_ID: &str = "1219911045926223914";
    let client_id = option_env!("DISCORD_CLIENT_ID")
        .filter(|id| !id.trim().is_empty())
        .unwrap_or(DEFAULT_DISCORD_CLIENT_ID);

    let title = payload.title.trim();
    let artist = payload.artist.trim();
    if title.is_empty() || artist.is_empty() {
        return Err("Track title and artist are required.".into());
    }

    let mut guard = state.0.lock().map_err(|_| "Discord presence lock is unavailable.".to_string())?;
    if guard.is_none() {
        let mut client = DiscordIpcClient::new(client_id);
        client.connect().map_err(|e| format!("Could not connect to Discord. Make sure the Discord desktop app is running: {e}"))?;
        *guard = Some(client);
    }

    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_secs() as i64;
    let position = payload.position_seconds.max(0.0).floor() as i64;
    let duration = payload.duration_seconds.max(0.0).floor() as i64;
    let details = if payload.playing {
        title.to_string()
    } else {
        format!("Paused · {title}")
    };
    let limit = |value: String| value.chars().take(128).collect::<String>();
    let details = limit(details);
    // The Listening headline uses the activity name, not the state field.
    // Override the registered Discord application name with the current artist.
    let artist_name = limit(artist.to_string());
    let state_text = artist_name.clone();
    // Discord can fetch public HTTPS artwork URLs directly. Never send local blob/file URLs.
    let artwork_url = validated_artwork_url(payload.artwork_url.as_deref());
    // Discord shows the text of the large image as the album.
    let album_text = payload.album.as_deref().map(str::trim).filter(|album| !album.is_empty());
    let album_text = limit(album_text.unwrap_or(title).to_string());
    let mut assets = Assets::new();
    if let Some(url) = artwork_url {
        assets = assets.large_image(url).large_text(album_text);
    }

    let mut activity = Activity::new()
        .name(artist_name)
        .activity_type(ActivityType::Listening)
        // "Name" renders the registered application name. "State" makes the
        // artist the visible "Listening to …" headline instead.
        .status_display_type(StatusDisplayType::State)
        .details(details)
        .state(state_text)
        .assets(assets);

    if payload.playing && duration > position && duration > 0 {
        activity = activity.timestamps(
            Timestamps::new()
                .start(now - position)
                .end(now + duration - position),
        );
    }

    let client = guard.as_mut().expect("Discord client connected");
    if let Err(error) = client.set_activity(activity) {
        let _ = client.close();
        *guard = None;
        return Err(format!("Discord Rich Presence update failed: {error}"));
    }

    Ok(())
}

#[tauri::command(async)]
pub fn discord_presence_clear(state: tauri::State<'_, DiscordPresence>) -> Result<(), String> {
    let mut guard = state.0.lock().map_err(|_| "Discord presence lock is unavailable.".to_string())?;
    if let Some(client) = guard.as_mut() {
        let _ = client.clear_activity();
        let _ = client.close();
    }
    *guard = None;
    Ok(())
}
