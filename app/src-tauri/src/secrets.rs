use keyring::{Entry, Error as KeyringError};

const KEYRING_SERVICE: &str = "com.eduardofreitasf.carjack";
const SMTP_PASSWORD_KEY: &str = "smtp_backup_password";

fn smtp_entry() -> Result<Entry, String> {
    Entry::new(KEYRING_SERVICE, SMTP_PASSWORD_KEY)
        .map_err(|e| format!("System keychain unavailable: {}", e))
}

pub fn get_smtp_password() -> Result<String, String> {
    let entry = smtp_entry()?;
    match entry.get_password() {
        Ok(password) if !password.is_empty() => Ok(password),
        Ok(_) | Err(KeyringError::NoEntry) => {
            Err("No SMTP password is stored in the system keychain.".to_string())
        }
        Err(e) => Err(format!(
            "Failed to read SMTP password from system keychain: {}",
            e
        )),
    }
}

#[tauri::command]
pub fn save_smtp_password(password: String) -> Result<(), String> {
    if password.trim().is_empty() {
        return Err("SMTP password cannot be empty.".to_string());
    }
    let entry = smtp_entry()?;
    entry
        .set_password(&password)
        .map_err(|e| format!("Failed to save SMTP password to system keychain: {}", e))
}

#[tauri::command]
pub fn has_smtp_password() -> Result<bool, String> {
    let entry = smtp_entry()?;
    match entry.get_password() {
        Ok(password) => Ok(!password.is_empty()),
        Err(KeyringError::NoEntry) => Ok(false),
        Err(e) => Err(format!("System keychain unavailable: {}", e)),
    }
}

#[tauri::command]
pub fn clear_smtp_password() -> Result<(), String> {
    let entry = smtp_entry()?;
    match entry.delete_credential() {
        Ok(()) | Err(KeyringError::NoEntry) => Ok(()),
        Err(e) => Err(format!(
            "Failed to remove SMTP password from system keychain: {}",
            e
        )),
    }
}
