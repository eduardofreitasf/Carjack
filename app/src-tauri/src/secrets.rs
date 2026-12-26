use keyring::{Entry, Error as KeyringError};

const KEYRING_SERVICE: &str = "com.eduardofreitasf.carjack";
const LEGACY_SMTP_PASSWORD_KEY: &str = "smtp_backup_password";

fn scoped_account_key(host: &str, username: &str) -> Result<String, String> {
    let h = host.trim().to_ascii_lowercase();
    let u = username.trim().to_ascii_lowercase();
    if h.is_empty() || u.is_empty() {
        return Err(
            "SMTP host and username are required to access keychain credentials.".to_string(),
        );
    }
    Ok(format!("smtp:{}:{}", h, u))
}

fn entry_for_key(key: &str) -> Result<Entry, String> {
    Entry::new(KEYRING_SERVICE, key).map_err(|e| format!("System keychain unavailable: {}", e))
}

pub fn get_smtp_password(host: &str, username: &str) -> Result<String, String> {
    let key = scoped_account_key(host, username)?;
    let entry = entry_for_key(&key)?;
    match entry.get_password() {
        Ok(password) if !password.is_empty() => Ok(password),
        Ok(_) | Err(KeyringError::NoEntry) => Err(
            "No SMTP password is stored in the system keychain for this host and account."
                .to_string(),
        ),
        Err(e) => Err(format!(
            "Failed to read SMTP password from system keychain: {}",
            e
        )),
    }
}

#[tauri::command]
pub fn save_smtp_password(host: String, username: String, password: String) -> Result<(), String> {
    if password.trim().is_empty() {
        return Err("SMTP password cannot be empty.".to_string());
    }
    let key = scoped_account_key(&host, &username)?;
    let entry = entry_for_key(&key)?;
    entry
        .set_password(&password)
        .map_err(|e| format!("Failed to save SMTP password to system keychain: {}", e))?;

    // Best-effort cleanup of any legacy unscoped entry
    if let Ok(legacy) = entry_for_key(LEGACY_SMTP_PASSWORD_KEY) {
        let _ = legacy.delete_credential();
    }
    Ok(())
}

#[tauri::command]
pub fn has_smtp_password(host: String, username: String) -> Result<bool, String> {
    let Ok(key) = scoped_account_key(&host, &username) else {
        return Ok(false);
    };
    let entry = entry_for_key(&key)?;
    match entry.get_password() {
        Ok(password) => Ok(!password.is_empty()),
        Err(KeyringError::NoEntry) => Ok(false),
        Err(e) => Err(format!("System keychain unavailable: {}", e)),
    }
}

#[tauri::command]
pub fn clear_smtp_password(host: String, username: String) -> Result<(), String> {
    if let Ok(key) = scoped_account_key(&host, &username) {
        let entry = entry_for_key(&key)?;
        match entry.delete_credential() {
            Ok(()) | Err(KeyringError::NoEntry) => {}
            Err(e) => {
                return Err(format!(
                    "Failed to remove SMTP password from system keychain: {}",
                    e
                ))
            }
        }
    }

    if let Ok(legacy) = entry_for_key(LEGACY_SMTP_PASSWORD_KEY) {
        let _ = legacy.delete_credential();
    }
    Ok(())
}
