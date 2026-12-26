use crate::secrets;
use lettre::message::{header::ContentType, Attachment, MultiPart};
use lettre::transport::smtp::authentication::Credentials;
use lettre::{Message, SmtpTransport, Transport};
use rusqlite::{
    backup::{Backup, StepResult},
    Connection, OpenFlags,
};
use serde::Serialize;
use std::collections::HashSet;
use std::ffi::OsString;
use std::fs::{self, File, OpenOptions};
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::Manager;

const MAX_FILENAME_LEN: usize = 128;
const SQLITE_BUSY_TIMEOUT: Duration = Duration::from_secs(5);
const BACKUP_DEADLINE: Duration = Duration::from_secs(15);
const BACKUP_STEP_PAUSE: Duration = Duration::from_millis(25);
const SMTP_TIMEOUT: Duration = Duration::from_secs(15);
const SQLITE_HEADER: &[u8; 16] = b"SQLite format 3\0";
const REQUIRED_TABLES: [&str; 6] = [
    "clients",
    "vehicles",
    "service_orders",
    "service_operations",
    "expenses",
    "settings",
];

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BackupInspection {
    pub file_name: String,
    pub file_size_bytes: u64,
    pub clients_count: i64,
    pub vehicles_count: i64,
    pub services_count: i64,
    pub expenses_count: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RestoreResult {
    pub safety_backup_path: Option<String>,
}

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

fn validate_source_file(source_path: &str, live_db: &Path) -> Result<(PathBuf, u64), String> {
    if source_path.trim().is_empty() {
        return Err("Backup file path cannot be empty.".to_string());
    }
    let canonical = fs::canonicalize(source_path)
        .map_err(|e| format!("Selected backup file cannot be accessed: {}", e))?;
    let metadata = fs::metadata(&canonical)
        .map_err(|e| format!("Failed to read backup file metadata: {}", e))?;
    if !metadata.is_file() {
        return Err("Selected backup path is not a regular file.".to_string());
    }
    if let Ok(live_canonical) = fs::canonicalize(live_db) {
        if canonical == live_canonical {
            return Err("Cannot restore the currently active database onto itself.".to_string());
        }
    }
    if metadata.len() < SQLITE_HEADER.len() as u64 {
        return Err("Selected file is not a valid SQLite database.".to_string());
    }

    let mut header = [0u8; 16];
    let mut file =
        File::open(&canonical).map_err(|e| format!("Failed to open backup file: {}", e))?;
    file.read_exact(&mut header)
        .map_err(|_| "Selected file is not a valid SQLite database.".to_string())?;
    if &header != SQLITE_HEADER {
        return Err("Selected file is not a valid SQLite database.".to_string());
    }

    Ok((canonical, metadata.len()))
}

fn verify_carjack_schema(conn: &Connection) -> Result<(), String> {
    let integrity: String = conn
        .query_row("PRAGMA integrity_check(1)", [], |r| r.get(0))
        .map_err(|e| format!("Backup database integrity check failed: {}", e))?;
    if !integrity.eq_ignore_ascii_case("ok") {
        return Err(format!(
            "Backup database failed integrity check: {}",
            integrity
        ));
    }

    let mut stmt = conn
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .map_err(|e| format!("Failed to inspect backup database schema: {}", e))?;
    let tables: HashSet<String> = stmt
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|e| format!("Failed to read backup database tables: {}", e))?
        .collect::<Result<HashSet<_>, _>>()
        .map_err(|e| format!("Failed to parse backup database tables: {}", e))?;

    let missing: Vec<&str> = REQUIRED_TABLES
        .iter()
        .copied()
        .filter(|table| !tables.contains(*table))
        .collect();
    if !missing.is_empty() {
        return Err(format!(
            "Selected database is not a valid Carjack backup (missing tables: {}).",
            missing.join(", ")
        ));
    }
    Ok(())
}

fn has_column(conn: &Connection, table: &str, column: &str) -> Result<bool, String> {
    let pragma = match table {
        "service_orders" => "PRAGMA table_info(service_orders)",
        _ => return Ok(false),
    };
    let mut stmt = conn
        .prepare(pragma)
        .map_err(|e| format!("Failed to inspect table columns: {}", e))?;
    let cols = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| format!("Failed to query table columns: {}", e))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Failed to read table columns: {}", e))?;
    Ok(cols.iter().any(|c| c == column))
}

fn count_active_rows(conn: &Connection, table: &str) -> Result<i64, String> {
    let query = match table {
        "clients" => "SELECT COUNT(*) FROM clients WHERE deleted_at IS NULL",
        "vehicles" => "SELECT COUNT(*) FROM vehicles WHERE deleted_at IS NULL",
        "expenses" => "SELECT COUNT(*) FROM expenses WHERE deleted_at IS NULL",
        "service_orders" => {
            if has_column(conn, "service_orders", "is_draft")? {
                "SELECT COUNT(*) FROM service_orders WHERE deleted_at IS NULL AND is_draft = 0"
            } else {
                "SELECT COUNT(*) FROM service_orders WHERE deleted_at IS NULL"
            }
        }
        _ => return Err("Unsupported table count request.".to_string()),
    };
    conn.query_row(query, [], |row| row.get(0))
        .map_err(|e| format!("Failed to read {} count from backup: {}", table, e))
}

pub fn inspect_backup_file(source_path: &str, live_db: &Path) -> Result<BackupInspection, String> {
    let (canonical, file_size_bytes) = validate_source_file(source_path, live_db)?;
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = Connection::open_with_flags(&canonical, flags)
        .map_err(|e| format!("Failed to open backup database: {}", e))?;
    conn.busy_timeout(SQLITE_BUSY_TIMEOUT)
        .map_err(|e| format!("Failed to set SQLite busy timeout: {}", e))?;

    verify_carjack_schema(&conn)?;

    let file_name = canonical
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("backup.db")
        .to_string();

    Ok(BackupInspection {
        file_name,
        file_size_bytes,
        clients_count: count_active_rows(&conn, "clients")?,
        vehicles_count: count_active_rows(&conn, "vehicles")?,
        services_count: count_active_rows(&conn, "service_orders")?,
        expenses_count: count_active_rows(&conn, "expenses")?,
    })
}

fn format_utc_stamp() -> Result<(String, u128), String> {
    let dur = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| format!("System clock error: {}", e))?;
    let secs = dur.as_secs() as i64;
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let (hour, min, sec) = (rem / 3_600, (rem % 3_600) / 60, rem % 60);

    // Civil date from Unix epoch days (Howard Hinnant algorithm)
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let mut year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    if month <= 2 {
        year += 1;
    }

    let formatted = format!(
        "{:04}{:02}{:02}_{:02}{:02}{:02}",
        year, month, day, hour, min, sec
    );
    Ok((formatted, dur.as_nanos()))
}

fn sqlite_sidecar_path(db_path: &Path, suffix: &str) -> PathBuf {
    let mut os = OsString::from(db_path.as_os_str());
    os.push(suffix);
    PathBuf::from(os)
}

fn remove_sqlite_sidecars(db_path: &Path) -> Result<(), String> {
    for suffix in ["-wal", "-shm"] {
        let sidecar = sqlite_sidecar_path(db_path, suffix);
        if let Err(err) = fs::remove_file(&sidecar) {
            if err.kind() != std::io::ErrorKind::NotFound {
                return Err(format!(
                    "Failed to clean up stale SQLite {} file: {}",
                    suffix, err
                ));
            }
        }
    }
    Ok(())
}

fn swap_database_file(
    staged_path: &Path,
    live_db: &Path,
    rollback_path: &Path,
) -> Result<(), String> {
    remove_sqlite_sidecars(live_db)?;

    if live_db.exists() {
        fs::rename(live_db, rollback_path).map_err(|e| {
            format!(
                "Could not replace active database (ensure no other process holds it open): {}",
                e
            )
        })?;

        if let Err(err) = fs::rename(staged_path, live_db) {
            let _ = fs::rename(rollback_path, live_db);
            return Err(format!(
                "Failed to install restored database (original database preserved): {}",
                err
            ));
        }

        let _ = fs::remove_file(rollback_path);
    } else {
        fs::rename(staged_path, live_db)
            .map_err(|e| format!("Failed to install restored database: {}", e))?;
    }

    remove_sqlite_sidecars(live_db)?;
    Ok(())
}

pub fn restore_database_from_file(
    source_path: &str,
    live_db: &Path,
    config_dir: &Path,
) -> Result<RestoreResult, String> {
    // Re-validate integrity and Carjack schema before touching any files.
    let _ = inspect_backup_file(source_path, live_db)?;
    let (canonical_src, _) = validate_source_file(source_path, live_db)?;

    fs::create_dir_all(config_dir)
        .map_err(|e| format!("Failed to ensure app config directory: {}", e))?;
    let (stamp, nanos) = format_utc_stamp()?;
    let pid = std::process::id();

    let safety_backup_path = if live_db.exists() {
        let safety_dir = config_dir.join("pre_restore_backups");
        ensure_private_dir(&safety_dir)?;
        let safety_file = safety_dir.join(format!("carjack_pre_restore_{}_{}.db", stamp, pid));
        create_private_file(&safety_file)?;
        create_online_sqlite_backup(live_db, &safety_file)?;
        Some(safety_file.to_string_lossy().to_string())
    } else {
        None
    };

    let staged_path = config_dir.join(format!(".carjack_restore_stage_{}_{}.db", pid, nanos));
    create_private_file(&staged_path)?;
    let _staged_guard = TempFileGuard(staged_path.clone());
    create_online_sqlite_backup(&canonical_src, &staged_path)?;

    let rollback_path = config_dir.join(format!(".carjack_restore_rollback_{}_{}.db", pid, nanos));
    swap_database_file(&staged_path, live_db, &rollback_path)?;

    Ok(RestoreResult { safety_backup_path })
}

#[tauri::command]
pub fn inspect_backup_db(
    app: tauri::AppHandle,
    source_path: String,
) -> Result<BackupInspection, String> {
    let db_path = crate::resolve_db_path(&app)?;
    inspect_backup_file(&source_path, &db_path)
}

#[tauri::command]
pub fn restore_local_db(
    app: tauri::AppHandle,
    source_path: String,
) -> Result<RestoreResult, String> {
    let db_path = crate::resolve_db_path(&app)?;
    let config_dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("Failed to resolve app config directory: {}", e))?;
    restore_database_from_file(&source_path, &db_path, &config_dir)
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

    fn create_carjack_db(path: &Path, client_name: &str, with_draft: bool) {
        let conn = Connection::open(path).unwrap();
        conn.execute_batch(
            "CREATE TABLE clients (id INTEGER PRIMARY KEY, name TEXT NOT NULL, phone TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, deleted_at DATETIME);
             CREATE TABLE vehicles (id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL, plate TEXT NOT NULL, brand TEXT NOT NULL, model TEXT NOT NULL, year INTEGER, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, deleted_at DATETIME);
             CREATE TABLE service_orders (id INTEGER PRIMARY KEY, vehicle_id INTEGER NOT NULL, mileage INTEGER NOT NULL, hours REAL NOT NULL, hourly_rate REAL NOT NULL, observations TEXT, total_price REAL NOT NULL, hide_labor_in_pdf INTEGER NOT NULL DEFAULT 0, is_draft INTEGER NOT NULL DEFAULT 0, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, deleted_at DATETIME);
             CREATE TABLE service_operations (id INTEGER PRIMARY KEY, service_order_id INTEGER NOT NULL, description TEXT NOT NULL, price REAL NOT NULL, hide_price_in_pdf INTEGER NOT NULL DEFAULT 0);
             CREATE TABLE expenses (id INTEGER PRIMARY KEY, date TEXT NOT NULL, description TEXT, cost REAL NOT NULL, receipt_no TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, deleted_at DATETIME);
             CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP);",
        )
        .unwrap();
        conn.execute("INSERT INTO clients (name) VALUES (?1)", [client_name])
            .unwrap();
        conn.execute(
            "INSERT INTO vehicles (client_id, plate, brand, model, year) VALUES (1, 'AA-11-BB', 'Toyota', 'Yaris', 2020)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO service_orders (vehicle_id, mileage, hours, hourly_rate, total_price, is_draft) VALUES (1, 10000, 1.0, 30.0, 30.0, 0)",
            [],
        )
        .unwrap();
        if with_draft {
            conn.execute(
                "INSERT INTO service_orders (vehicle_id, mileage, hours, hourly_rate, total_price, is_draft) VALUES (1, 10050, 2.0, 30.0, 60.0, 1)",
                [],
            )
            .unwrap();
        }
        conn.execute(
            "INSERT INTO expenses (date, description, cost) VALUES ('2026-12-01', 'Oil', 50.0)",
            [],
        )
        .unwrap();
    }

    #[test]
    fn inspect_rejects_non_sqlite_and_missing_tables_and_self_restore() {
        let base =
            std::env::temp_dir().join(format!("carjack_inspect_invalid_{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();

        let live_db = base.join("carjack.db");
        create_carjack_db(&live_db, "Live Client", false);

        // 1. Plaintext non-SQLite file
        let txt_path = base.join("not_a_db.db");
        fs::write(&txt_path, b"this is not a sqlite database file").unwrap();
        assert!(inspect_backup_file(txt_path.to_str().unwrap(), &live_db).is_err());

        // 2. Valid SQLite file missing Carjack tables
        let partial_path = base.join("other.db");
        let conn = Connection::open(&partial_path).unwrap();
        conn.execute_batch("CREATE TABLE unrelated (id INTEGER PRIMARY KEY);")
            .unwrap();
        drop(conn);
        let err = inspect_backup_file(partial_path.to_str().unwrap(), &live_db).unwrap_err();
        assert!(err.contains("missing tables"));

        // 3. Restoring live DB onto itself
        let self_err = inspect_backup_file(live_db.to_str().unwrap(), &live_db).unwrap_err();
        assert!(self_err.contains("currently active database"));

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn restore_replaces_live_db_cleans_sidecars_and_keeps_safety_copy() {
        let base = std::env::temp_dir().join(format!("carjack_restore_ok_{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let config_dir = base.join("config");
        fs::create_dir_all(&config_dir).unwrap();

        let live_db = config_dir.join("carjack.db");
        let backup_db = base.join("incoming_backup.db");
        create_carjack_db(&live_db, "Original Live Client", false);
        create_carjack_db(&backup_db, "Restored Backup Client", true);

        // Simulate stale WAL/SHM sidecar files next to live DB
        let wal_path = sqlite_sidecar_path(&live_db, "-wal");
        let shm_path = sqlite_sidecar_path(&live_db, "-shm");
        fs::write(&wal_path, b"stale-wal-bytes").unwrap();
        fs::write(&shm_path, b"stale-shm-bytes").unwrap();

        let inspection = inspect_backup_file(backup_db.to_str().unwrap(), &live_db).unwrap();
        assert_eq!(inspection.clients_count, 1);
        assert_eq!(inspection.vehicles_count, 1);
        assert_eq!(inspection.services_count, 1); // excludes draft
        assert_eq!(inspection.expenses_count, 1);

        let result =
            restore_database_from_file(backup_db.to_str().unwrap(), &live_db, &config_dir).unwrap();

        assert!(!wal_path.exists());
        assert!(!shm_path.exists());

        // Live DB now has restored backup data
        let live_conn = Connection::open(&live_db).unwrap();
        let restored_name: String = live_conn
            .query_row("SELECT name FROM clients WHERE id = 1", [], |r| r.get(0))
            .unwrap();
        assert_eq!(restored_name, "Restored Backup Client");
        drop(live_conn);

        // Safety backup preserves original live data
        let safety_path = PathBuf::from(result.safety_backup_path.expect("safety backup path"));
        assert!(safety_path.exists());
        let safety_conn = Connection::open(&safety_path).unwrap();
        let original_name: String = safety_conn
            .query_row("SELECT name FROM clients WHERE id = 1", [], |r| r.get(0))
            .unwrap();
        assert_eq!(original_name, "Original Live Client");
        drop(safety_conn);

        let _ = fs::remove_dir_all(&base);
    }
}
