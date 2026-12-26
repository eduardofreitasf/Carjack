mod backup;
mod db_tx;
mod secrets;

use std::fs;
use std::path::PathBuf;
use tauri::Manager;

const LEGACY_APP_IDENTIFIER: &str = "com.asus.mechanicpro";
const LEGACY_DB_FILENAME: &str = "mechanicpro.db";
pub const DB_FILENAME: &str = "carjack.db";

/// Resolves the SQLite database path using `app_config_dir()`, matching
/// `tauri-plugin-sql`'s SQLite path resolution across Windows, macOS, and Linux.
pub fn resolve_db_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let config_dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("Failed to resolve app config directory: {}", e))?;
    Ok(config_dir.join(DB_FILENAME))
}

fn migrate_legacy_database(app_config_dir: &std::path::Path) -> Result<(), String> {
    let new_db_path = app_config_dir.join(DB_FILENAME);
    if new_db_path.exists() {
        return Ok(());
    }

    let Some(parent_dir) = app_config_dir.parent() else {
        return Ok(());
    };
    let legacy_db_path = parent_dir
        .join(LEGACY_APP_IDENTIFIER)
        .join(LEGACY_DB_FILENAME);
    if !legacy_db_path.exists() {
        return Ok(());
    }

    fs::create_dir_all(app_config_dir)
        .map_err(|e| format!("Failed to create Carjack config directory: {}", e))?;
    fs::copy(&legacy_db_path, &new_db_path)
        .map_err(|e| format!("Failed to migrate legacy database: {}", e))?;

    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            if let Ok(app_config_dir) = app.path().app_config_dir() {
                if let Err(err) = migrate_legacy_database(&app_config_dir) {
                    eprintln!("Legacy database migration warning: {}", err);
                }
            }
            Ok(())
        })
        .plugin(tauri_plugin_sql::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            backup::backup_local_db,
            backup::send_email_backup,
            backup::inspect_backup_db,
            backup::restore_local_db,
            secrets::save_smtp_password,
            secrets::has_smtp_password,
            secrets::clear_smtp_password,
            db_tx::create_service_order_tx,
            db_tx::update_service_order_tx
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
