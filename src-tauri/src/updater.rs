use tauri::AppHandle;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tauri_plugin_updater::UpdaterExt;

async fn confirm_update(app: &AppHandle, version: &str) -> bool {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    app.dialog()
        .message(format!("Adi Music {version} is available. Installing it restarts the app."))
        .title("Update available")
        .buttons(MessageDialogButtons::OkCancelCustom("Install and restart".into(), "Later".into()))
        .show(move |accepted| {
            let _ = sender.send(accepted);
        });
    receiver.await.unwrap_or(false)
}

async fn offer_update(app: &AppHandle) -> tauri_plugin_updater::Result<()> {
    let Some(update) = app.updater()?.check().await? else { return Ok(()); };
    if confirm_update(app, &update.version).await {
        update.download_and_install(|_, _| {}, || {}).await?;
        app.restart();
    }
    Ok(())
}

/// Looks for a newer release in the background and installs it if the user agrees.
pub fn check_on_startup(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        if let Err(error) = offer_update(&app).await {
            eprintln!("Could not update Adi Music: {error}");
        }
    });
}
