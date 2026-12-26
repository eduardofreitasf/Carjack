use crate::secrets;
use lettre::message::{header::ContentType, Attachment, MultiPart};
use lettre::transport::smtp::authentication::Credentials;
use lettre::{Message, SmtpTransport, Transport};
use rusqlite::{
    backup::{Backup, StepResult},
    Connection, OpenFlags,
};
use std::fs::{self, OpenOptions};
use std::path::{Component, Path, PathBuf};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::Manager;

const MAX_FILENAME_LEN: usize = 128;
const SQLITE_BUSY_TIMEOUT: Duration = Duration::from_secs(5);
const BACKUP_DEADLINE: Duration = Duration::from_secs(15);
const BACKUP_STEP_PAUSE: Duration = Duration::from_millis(25);
const SMTP_TIMEOUT: Duration = Duration::from_secs(15);

struct TempFileGuard(PathBuf);

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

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

pub fn create_online_sqlite_backup_with_deadline(
    src_db: &Path,
    dst_db: &Path,
    deadline: Duration,
) -> Result<(), String> {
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

    let expires_at = Instant::now() + deadline;
    loop {
        match backup
            .step(100)
            .map_err(|e| format!("SQLite online backup failed: {}", e))?
        {
            StepResult::Done => return Ok(()),
            StepResult::More | StepResult::Busy | StepResult::Locked => {
                if Instant::now() >= expires_at {
                    return Err(
                        "SQLite online backup timed out waiting for database lock.".to_string()
                    );
                }
                thread::sleep(BACKUP_STEP_PAUSE);
            }
            _ => return Err("Unexpected SQLite backup step result.".to_string()),
        }
    }
}

pub fn create_online_sqlite_backup(src_db: &Path, dst_db: &Path) -> Result<(), String> {
    create_online_sqlite_backup_with_deadline(src_db, dst_db, BACKUP_DEADLINE)
}

fn ensure_private_dir(dir: &Path) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
        if !dir.exists() {
            fs::DirBuilder::new()
                .recursive(true)
                .mode(0o700)
                .create(dir)
                .map_err(|e| format!("Failed to create private backup directory: {}", e))?;
        }
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700))
            .map_err(|e| format!("Failed to secure private backup directory: {}", e))?;
    }
    #[cfg(not(unix))]
    {
        fs::create_dir_all(dir)
            .map_err(|e| format!("Failed to create private backup directory: {}", e))?;
    }
    Ok(())
}

fn create_private_file(path: &Path) -> Result<(), String> {
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    opts.open(path)
        .map_err(|e| format!("Failed to create private backup snapshot file: {}", e))?;
    Ok(())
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

fn read_temp_backup_bytes(db_path: &Path, private_root: &Path) -> Result<Vec<u8>, String> {
    let snapshot_dir = private_root.join("tmp_backups");
    ensure_private_dir(&snapshot_dir)?;

    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| format!("System clock error: {}", e))?
        .as_nanos();
    let temp_file = snapshot_dir.join(format!(
        "carjack_email_backup_{}_{}.db",
        std::process::id(),
        stamp
    ));
    create_private_file(&temp_file)?;
    let _guard = TempFileGuard(temp_file.clone());

    create_online_sqlite_backup(db_path, &temp_file)?;
    let bytes =
        fs::read(&temp_file).map_err(|e| format!("Failed to read backup snapshot: {}", e))?;
    if let Err(err) = fs::remove_file(&temp_file) {
        eprintln!(
            "Warning: failed to remove temporary email backup snapshot: {}",
            err
        );
    }
    Ok(bytes)
}

#[tauri::command]
pub fn backup_local_db(
    app: tauri::AppHandle,
    target_dir: String,
    filename: String,
) -> Result<(), String> {
    let db_path = crate::resolve_db_path(&app)?;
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
    let password = secrets::get_smtp_password(&host, &username)?;
    let db_path = crate::resolve_db_path(&app)?;
    let private_root = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("Failed to resolve app config directory: {}", e))?;

    let db_data = read_temp_backup_bytes(&db_path, &private_root)?;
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

    #[test]
    fn temp_backup_uses_private_directory_and_cleans_up() {
        let base =
            std::env::temp_dir().join(format!("carjack_priv_bkp_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();

        let src_path = base.join("carjack.db");
        let conn = Connection::open(&src_path).unwrap();
        conn.execute_batch("CREATE TABLE t (id INTEGER PRIMARY KEY); INSERT INTO t VALUES (1);")
            .unwrap();
        drop(conn);

        let bytes = read_temp_backup_bytes(&src_path, &base).unwrap();
        assert!(bytes.starts_with(b"SQLite format 3\0"));

        let snap_dir = base.join("tmp_backups");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&snap_dir).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o700);
        }
        assert_eq!(fs::read_dir(&snap_dir).unwrap().count(), 0);

        let _ = fs::remove_dir_all(&base);
    }
}
