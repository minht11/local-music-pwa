mod audio_response;
mod discord;
mod discovery;
mod http;
mod innertube;
mod itunes;
mod music_folder;
mod native_media;
mod updater;
mod youtube_embed;
mod ytdlp;

use tauri::Manager;

pub fn run() {
    let youtube_port = portpicker::pick_unused_port().expect("Could not reserve a local port for YouTube playback");

    tauri::Builder::default()
        .plugin(tauri_plugin_localhost::Builder::new(youtube_port).host("127.0.0.1").build())
        .manage(youtube_embed::YoutubeEmbedPort(youtube_port))
        .manage(discord::DiscordPresence::new())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .on_window_event(|window, event| {
            #[cfg(target_os = "macos")]
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                if let Err(error) = window.minimize() {
                    eprintln!("Could not minimize the window on close: {error}");
                }
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (window, event);
        })
        .invoke_handler(tauri::generate_handler![
            youtube_embed::youtube_embed_url,
            discovery::innertube_search,
            discovery::innertube_search_entities,
            discovery::innertube_artist_artwork,
            discovery::innertube_playlist,
            discovery::innertube_lyrics,
            discovery::innertube_resolve_metadata,
            discovery::ytdlp_status,
            discovery::ytdlp_download,
            discovery::download_track_bytes,
            discord::discord_presence_update,
            discord::discord_presence_clear,
            native_media::native_media_update,
            native_media::native_media_clear
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            // Build the configured window here so the macOS initialization script
            // also runs inside the cross-origin YouTube player frame.
            let window_config = app.config().app.windows[0].clone();
            let window = tauri::WebviewWindowBuilder::from_config(app.handle(), &window_config)?;
            #[cfg(target_os = "macos")]
            let window = window.initialization_script_for_all_frames(include_str!("youtube-media.js"));
            window.build()?;
            app.manage(native_media::NativeMediaSession::new(&handle));
            updater::check_on_startup(handle);
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Adi Music");
}
