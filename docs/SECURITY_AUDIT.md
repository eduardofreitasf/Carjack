# Carjack Security Audit Report (v2.0.0)

**Date:** December 2026  
**Scope:** `app/src/` (React/TypeScript frontend), `app/src-tauri/` (Tauri v2 Rust backend & configuration), and `website/` (static landing page)  
**Tracking Issue:** #63

---

## Executive Summary

A full-stack security review of Carjack v2.0.0 identified **5 High**, **5 Medium**, and **1 Low/Info** findings across Tauri configuration, Rust backend commands, SQL query construction and atomicity, secret storage, CSV import/export, logo rendering, and third-party dependencies.

All **High** and **Medium** findings have been remediated on branch `security/comprehensive-review`, accompanied by Rust unit tests covering path-traversal rejection, online SQLite WAL backups, and ACID transaction rollback, as well as automated `npm audit` and `cargo audit` gates in GitHub Actions CI.

---

## Findings & Remediation Matrix

| ID | Severity | Component | Summary | Status |
|---|---|---|---|---|
| **SEC-01** | **High** | Tauri Config / `app/index.html` | `"csp": null` disabled WebView CSP; external Google Fonts loaded in offline desktop app | **Fixed** |
| **SEC-02** | **High** | Secrets / `useSettingsStore.ts` | SMTP backup password stored in plaintext JSON in SQLite `settings` and passed over IPC | **Fixed** |
| **SEC-03** | **High** | Rust Backend / `backup.rs` | Unvalidated `filename`/`target_dir` path join (traversal risk) and unsafe live-DB `fs::copy` / `fs::read` | **Fixed** |
| **SEC-04** | **High** | SQL / `serviceOrderService.ts` | Multi-statement `createServiceOrder` and `updateServiceOrder` executed without ACID transactions | **Fixed** |
| **SEC-05** | **High** | Dependencies (`app/`, `website/`) | 14 npm vulnerabilities in `app/` (1 Critical, 7 High) and 8 in `website/` (1 Critical, 2 High) | **Fixed** |
| **SEC-06** | **Medium** | SQL / Services | Unallowlisted runtime `ORDER BY` interpolation in `serviceOrderService.ts` and `expenseService.ts` | **Fixed** |
| **SEC-07** | **Medium** | Tauri Capabilities / `lib.rs` | Overly broad `dialog:default`, unused `opener:default`, and exposed boilerplate `greet` command | **Fixed** |
| **SEC-08** | **Medium** | Rust Backend / `backup.rs` | `.unwrap()` panics on `app_data_dir()` and `ContentType::parse()`; missing SMTP timeout & port 465/587 TLS selection | **Fixed** |
| **SEC-09** | **Medium** | CSV Import / Export | Missing spreadsheet formula neutralization on export; missing size/row limits and multiline quote handling on import | **Fixed** |
| **SEC-10** | **Medium** | Logo Upload / `PrintTemplate.tsx` | Arbitrary `image/*` uploads (including `image/svg+xml`) with no size cap or data-URL validation | **Fixed** |
| **SEC-11** | **Low** | Data Integrity / `expenseService.ts` | Side finding: `expenseService.ts` includes draft orders (`is_draft = 1`) in revenue totals (unlike `dashboardService.ts`) | **Tracked (Follow-up)** |

---

## Detailed Findings

### SEC-01 — Disabled Content Security Policy & External Font Loading (High)
- **Location:** `app/src-tauri/tauri.conf.json`, `app/index.html`
- **Risk:** `"csp": null` removed defense-in-depth against script injection, data exfiltration, and unexpected remote resource loading. Loading Google Fonts from `fonts.googleapis.com` also leaked network metadata from an offline-first desktop application.
- **Remediation:**
  - Installed `@fontsource/inter` locally in `app/` and imported weights `400`, `500`, `600`, `700` in `app/src/main.tsx`.
  - Removed all external Google Fonts `<link>` tags from `app/index.html`.
  - Enabled a strict offline CSP in `app/src-tauri/tauri.conf.json`:
    `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ipc: http://ipc.localhost; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'`.

### SEC-02 — Plaintext SMTP Credential Storage (High)
- **Location:** `app/src/store/useSettingsStore.ts`, `app/src/types/config.ts`, `app/src/hooks/useBackupScheduler.ts`, `app/src-tauri/src/secrets.rs`
- **Risk:** `backupConfig.emailPass` was stored unencrypted inside `carjack.db` (`settings.backup_config`), meaning any copy or backup of `carjack.db` exposed the shop's SMTP App Password.
- **Remediation:**
  - Implemented OS native keychain storage in `app/src-tauri/src/secrets.rs` using `keyring` (Windows Credential Manager, macOS Keychain, Linux Secret Service via pure-Rust D-Bus).
  - Removed `emailPass` from `BackupConfig` and SQLite persistence.
  - Added automatic one-time migration on `loadSettings()` that moves any legacy plaintext `emailPass` into the OS keychain and strips it from SQLite.
  - `send_email_backup` reads the password directly from the OS keychain in Rust so persisted credentials never cross JS IPC.
  - Fails closed with an explicit UI error if no OS keyring daemon is available.

### SEC-03 — Path Traversal & Unsafe Live SQLite File Copy in Backups (High)
- **Location:** `app/src-tauri/src/backup.rs`
- **Risk:** `backup_local_db` joined `filename` directly into `target_dir` without validation, allowing `../` traversal or overwriting the live database. Both `backup_local_db` and `send_email_backup` copied/read `carjack.db` directly while open, risking database corruption when SQLite WAL frames exist.
- **Remediation:**
  - Canonicalized `target_dir` and verified it is an existing directory.
  - Strictly validated `filename` (`[A-Za-z0-9._-]+.db`, single `Component::Normal`, no `..`, no path separators, max 128 chars) and blocked overwriting the live `carjack.db`.
  - Replaced raw `fs::copy` / `fs::read` with SQLite's online backup API (`rusqlite::backup::Backup`) with a 5-second busy timeout; email backups write to a unique temp file that is deleted immediately after reading.
  - Added Rust unit tests covering traversal rejection and WAL-mode online backup integrity.

### SEC-04 — Non-Transactional Multi-Statement Service Order Mutations (High)
- **Location:** `app/src/services/serviceOrderService.ts`, `app/src-tauri/src/db_tx.rs`
- **Risk:** `createServiceOrder` and `updateServiceOrder` executed separate `INSERT`/`UPDATE`/`DELETE` calls over `@tauri-apps/plugin-sql` without a transaction. A failure mid-loop could leave orphaned orders without operations or wipe existing operations permanently.
- **Remediation:**
  - Implemented `create_service_order_tx` and `update_service_order_tx` in `app/src-tauri/src/db_tx.rs` using `rusqlite` `TransactionBehavior::Immediate`, `PRAGMA foreign_keys = ON`, input validation, and server-side invariant `total_price` calculation.
  - Added Rust unit tests verifying atomic commit and full rollback on mid-transaction failure.

### SEC-05 — Third-Party Dependency Vulnerabilities (High)
- **Location:** `app/package-lock.json`, `website/package-lock.json`, `app/src-tauri/Cargo.toml`, `app/src-tauri/Cargo.lock`, `.github/workflows/ci.yml`
- **Risk:**
  - `npm audit` reported 14 vulnerabilities in `app/` (including Critical in `vite` and High in `react-router`, `postcss`, `source-map-js`) and 8 vulnerabilities in `website/` (including Critical in `cross-spawn` and High in `browserslist`, `zod`).
  - `cargo audit` reported 7 vulnerabilities in `app/src-tauri/Cargo.lock` (2 High in `quick-xml`, Medium in `libsqlite3-sys`, `cookie`, `rsa`, plus `rkyv` and `url`) and 13 warnings.
- **Remediation:**
  - Ran `npm audit fix` in both `app/` and `website/` -> **0 vulnerabilities** reported in both packages.
  - Upgraded `rusqlite` to `0.41` (updating `libsqlite3-sys` to `0.39.1`, fixing `CVE-2026-119375`) and ran `cargo update` -> `cargo audit` now reports **0 vulnerabilities** (only 6 upstream informational `unmaintained` warnings on transitive Linux D-Bus `zbus_names`/`zvariant` crates with no upstream replacement yet).
  - Added `npm audit --audit-level=high` to both frontend CI jobs and `rustsec/audit-check@v2` to the Rust CI job in `.github/workflows/ci.yml`.

### SEC-06 — Unallowlisted Dynamic `ORDER BY` Clauses (Medium)
- **Location:** `app/src/services/serviceOrderService.ts`, `app/src/services/expenseService.ts`, `app/src/utils/security.ts`
- **Risk:** `sortOrder` was interpolated directly into SQL `ORDER BY` clauses, relying solely on TypeScript compile-time unions rather than runtime enforcement.
- **Remediation:** Added strict runtime allowlist assertions (`assertSortOrder`, `assertExpenseSortColumn`) in `app/src/utils/security.ts`.

### SEC-07 — Overly Broad Tauri Capabilities & Unused Command Surface (Medium)
- **Location:** `app/src-tauri/capabilities/default.json`, `app/src-tauri/src/lib.rs`
- **Risk:** `dialog:default` and `opener:default` granted unnecessary OS dialog/opener permissions, and the scaffold `greet` command remained registered.
- **Remediation:** Narrowed capabilities to `dialog:allow-open`, removed `opener:default`, and removed `greet`.

### SEC-08 — Rust Panic Paths & SMTP Hardening (Medium)
- **Location:** `app/src-tauri/src/backup.rs`
- **Risk:** `.unwrap()` calls on `app.path().app_data_dir()` and `ContentType::parse()` could panic the Rust backend; SMTP connections lacked timeouts and explicit port 465 vs. 587 TLS selection.
- **Remediation:** Replaced all `.unwrap()` calls in production commands with proper `Result` error mapping, validated host/port/emails, added a 15-second SMTP timeout, and selected `relay()` (implicit TLS) for port 465 vs. `starttls_relay()` for port 587/other ports.

### SEC-09 — CSV Formula Injection & Unbounded Import Parsing (Medium)
- **Location:** `app/src/services/exportService.ts`, `app/src/services/importService.ts`, `app/src/components/ImportSection.tsx`, `app/src/utils/security.ts`
- **Risk:** Exported cells starting with `=`, `+`, `-`, `@`, `\t`, or `\r` could execute spreadsheet formulas when opened in Excel. CSV imports had no file-size or row limits and broke on quoted multiline fields.
- **Remediation:**
  - Implemented smart formula neutralization (`sanitizeCsvCell`) that escapes formula triggers while preserving plain numbers and international phone numbers (`+351 ...`), paired with `unsanitizeCsvCell` on re-import for lossless round-trips.
  - Enforced a 5 MB file size limit in `ImportSection.tsx`, a 10,000-row cap in `parseCsvContent`, and RFC-4180 multiline quoted field parsing.

### SEC-10 — Unvalidated Logo Uploads & Rendering (Medium)
- **Location:** `app/src/pages/SettingsPage.tsx`, `app/src/components/TemplateConfigForm.tsx`, `app/src/components/PrintTemplate.tsx`, `app/src/utils/security.ts`
- **Risk:** Accepting `image/*` permitted `image/svg+xml` (which can carry embedded scripts) and arbitrarily large images into SQLite `settings`.
- **Remediation:** Restricted file picker and upload validation to `image/png`, `image/jpeg`, and `image/webp` up to 2 MB, and validated `data:image/(png|jpeg|webp);base64,` before rendering in `PrintTemplate.tsx`.

---

## Website (`website/`) Review Summary

- Audited `website/src/` and `website/index.html`: no `dangerouslySetInnerHTML`, `innerHTML`, `eval`, or user-controlled URLs; all external `target="_blank"` links already carry `rel="noreferrer"`.
- Resolved all 8 npm advisories (`npm audit` -> **0 vulnerabilities**).

---

## Tracked Follow-Up Items

- **#12 — Database Encryption:** Encrypt `carjack.db` at rest via SQLCipher (currently plaintext SQLite; SMTP secrets are now protected in the OS keychain).
- **#65 — Local Password Login and App Lock:** Add front-desk authentication gate with Argon2id.
- **#72 — Safe One-Click Database Backup Restore:** Builds on `backup.rs` to safely validate and restore `.db` backups.
- **Side Finding (SEC-11):** `expenseService.ts` (`getAnalytics` / `getMonthAnalytics`) should add `AND is_draft = 0` when summing revenue from `service_orders` (tracked as a separate bug issue to keep this security PR focused).
