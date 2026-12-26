use crate::{secrets, DB_FILENAME};
use lettre::message::{header::ContentType, Attachment, MultiPart};
use lettre::transport::smtp::authentication::Credentials;
use lettre::{Message, SmtpTransport, Transport};
use rusqlite::{backup::Backup, Connection, OpenFlags};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::Manager;

const MAX_FILENAME_LEN: usize = 128;
const SQLITE_BUSY_TIMEOUT: Duration = Duration::from_secs(5);
const SMTP_TIMEOUT: Duration = Duration::from_secs(15);

pub fn validate_backup_filename(filename: &str) -> Result<String, String> {
    if filename.is_empty() || filename.len() > MAX_FILENAME_LEN {
        return Err("Invalid backup filename length.".to_string());
    }
    if filename.starts_with('.') || !filename.ends_with(".db") || filename.contains("..") {
        return Err("Backup filename must be a safe .db filename.".to_string());
    }
    let valid_chars = filename
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'));
    if !valid_chars {
        return Err("Backup filename contains invalid characters.".to_string());
    }
    let mut components = Path::new(filename).components();
    match (components.next(), components.next()) {
        (Some(Component::Normal(_)), None) => Ok(filename.to_string()),
        _ => Err("Backup filename must not contain path separators.".to_string()),
    }
}

pub fn validate_target_dir(target_dir: &str) -> Result<PathBuf, String> {
    if target_dir.trim().is_empty() {
        return Err("Backup target directory cannot be empty.".to_string());
    }
    let canonical = fs::canonicalize(target_dir)
        .map_err(|e| format!("Invalid backup target directory: {}", e))?;
    if !canonical.is_dir() {
        return Err("Backup target path is not a directory.".to_string());
    }
    Ok(canonical)
}

pub fn create_online_sqlite_backup(src_db: &Path, dst_db: &Path) -> Result<(), String> {
    if !src_db.exists() {
        return Err("Active database file does not exist.".to_string());
    }
    let src_flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let src = Connection::open_with_flags(src_db, src_flags)
        .map_err(|e| format!("Failed to open source database: {}", e))?;
    src.busy_timeout(SQLITE_BUSY_TIMEOUT)
        .map_err(|e| format!("Failed to set SQLite busy timeout: {}", e))?;

    let mut dst = Connection::open(dst_db)
        .map_err(|e| format!("Failed to open backup destination: {}", e))?;
    let backup =
        Backup::new(&src, &mut dst).map_err(|e| format!("Failed to initialize backup: {}", e))?;
    backup
        .run_to_completion(100, Duration::from_millis(20), None)
        .map_err(|e| format!("SQLite online backup failed: {}", e))
}

fn build_smtp_transport(
    host: &str,
    port: u16,
    creds: Credentials,
) -> Result<SmtpTransport, String> {
    let trimmed_host = host.trim();
    if trimmed_host.is_empty() || trimmed_host.chars().any(char::is_whitespace) {
        return Err("Invalid SMTP host.".to_string());
    }
    if port == 0 {
        return Err("Invalid SMTP port.".to_string());
    }
    let builder = if port == 465 {
        SmtpTransport::relay(trimmed_host)
    } else {
        SmtpTransport::starttls_relay(trimmed_host)
    }
    .map_err(|e| format!("Invalid SMTP host: {}", e))?;

    Ok(builder
        .port(port)
        .credentials(creds)
        .timeout(Some(SMTP_TIMEOUT))
        .build())
}

fn read_temp_backup_bytes(db_path: &Path, temp_dir: &Path) -> Result<Vec<u8>, String> {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| format!("System clock error: {}", e))?
        .as_nanos();
    let temp_file = temp_dir.join(format!(
        "carjack_email_backup_{}_{}.db",
        std::process::id(),
        stamp
    ));

    let backup_result = create_online_sqlite_backup(db_path, &temp_file);
    if let Err(err) = backup_result {
        let _ = fs::remove_file(&temp_file);
        return Err(err);
    }

    let read_result =
        fs::read(&temp_file).map_err(|e| format!("Failed to read backup file: {}", e));
    let _ = fs::remove_file(&temp_file);
    read_result
}

#[tauri::command]
pub fn backup_local_db(
    app: tauri::AppHandle,
    target_dir: String,
    filename: String,
) -> Result<(), String> {
    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app data directory: {}", e))?;
    let db_path = app_data_dir.join(DB_FILENAME);
    let canonical_dir = validate_target_dir(&target_dir)?;
    let safe_filename = validate_backup_filename(&filename)?;
    let target_path = canonical_dir.join(&safe_filename);

    if let Ok(live_canonical) = fs::canonicalize(&db_path) {
        if target_path == live_canonical {
            return Err("Backup destination cannot overwrite the live database.".to_string());
        }
    }

    create_online_sqlite_backup(&db_path, &target_path)
}

#[tauri::command]
pub async fn send_email_backup(
    app: tauri::AppHandle,
    host: String,
    port: u16,
    username: String,
    to_email: String,
) -> Result<(), String> {
    let password = secrets::get_smtp_password()?;
    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app data directory: {}", e))?;
    let temp_dir = app
        .path()
        .temp_dir()
        .map_err(|e| format!("Failed to resolve temp directory: {}", e))?;
    let db_path = app_data_dir.join(DB_FILENAME);

    let db_data = read_temp_backup_bytes(&db_path, &temp_dir)?;
    let content_type = ContentType::parse("application/octet-stream")
        .map_err(|e| format!("Failed to construct MIME type: {}", e))?;
    let attachment = Attachment::new(String::from("carjack_backup.db")).body(db_data, content_type);

    let email = Message::builder()
        .from(
            username
                .parse()
                .map_err(|_| "Invalid sender email format.")?,
        )
        .to(to_email
            .parse()
            .map_err(|_| "Invalid recipient email format.")?)
        .subject("Carjack Database Backup")
        .multipart(
            MultiPart::mixed()
                .singlepart(lettre::message::SinglePart::plain(String::from(
                    "Attached is your scheduled Carjack database backup.",
                )))
                .singlepart(attachment),
        )
        .map_err(|e| format!("Failed to build email: {}", e))?;

    let creds = Credentials::new(username, password);
    let mailer = build_smtp_transport(&host, port, creds)?;

    tauri::async_runtime::spawn_blocking(move || {
        mailer
            .send(&email)
            .map_err(|e| format!("Failed to send email: {}", e))
    })
    .await
    .map_err(|_| "Email backup worker task failed.".to_string())??;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_path_traversal_and_invalid_filenames() {
        let invalid = [
            "",
            "../evil.db",
            "sub/backup.db",
            "sub\\backup.db",
            ".hidden.db",
            "backup.sql",
            "bad name.db",
            "a..b.db",
        ];
        for name in invalid {
            assert!(
                validate_backup_filename(name).is_err(),
                "expected filename '{}' to be rejected",
                name
            );
        }
    }

    #[test]
    fn accepts_safe_backup_filename() {
        let name = "carjack_backup_2026-12-26_14-30.db";
        assert_eq!(validate_backup_filename(name).unwrap(), name);
    }

    #[test]
    fn online_sqlite_backup_preserves_wal_data() {
        let base = std::env::temp_dir().join(format!("carjack_bkp_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();

        let src_path = base.join("carjack.db");
        let dst_path = base.join("backup.db");

        let conn = Connection::open(&src_path).unwrap();
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             CREATE TABLE clients (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
             INSERT INTO clients (name) VALUES ('Joao Silva');",
        )
        .unwrap();

        create_online_sqlite_backup(&src_path, &dst_path).unwrap();

        let verify = Connection::open(&dst_path).unwrap();
        let count: i64 = verify
            .query_row(
                "SELECT COUNT(*) FROM clients WHERE name = 'Joao Silva'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(count, 1);

        drop(verify);
        drop(conn);
        let _ = fs::remove_dir_all(&base);
    }
}
