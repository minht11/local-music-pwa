pub struct YoutubeEmbedPort(pub u16);

/// The player needs an `http` origin, which YouTube requires of embedding pages.
#[tauri::command]
pub fn youtube_embed_url(port: tauri::State<'_, YoutubeEmbedPort>) -> String {
    if cfg!(debug_assertions) {
        "http://localhost:5173/youtube-player.html".to_string()
    } else {
        format!("http://localhost:{}/youtube-player.html", port.0)
    }
}
