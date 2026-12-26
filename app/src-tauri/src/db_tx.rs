use crate::DB_FILENAME;
use rusqlite::{params, Connection, TransactionBehavior};
use serde::Deserialize;
use std::path::Path;
use std::time::Duration;
use tauri::Manager;

const SQLITE_BUSY_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceOperationInput {
    pub description: String,
    pub price: f64,
    pub hide_price_in_pdf: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceOrderPayload {
    pub vehicle_id: i64,
    pub mileage: i64,
    pub hours: f64,
    pub hourly_rate: f64,
    pub observations: Option<String>,
    pub hide_labor_in_pdf: bool,
    pub operations: Vec<ServiceOperationInput>,
    pub date: String,
    pub is_draft: bool,
}

fn validate_payload(payload: &ServiceOrderPayload) -> Result<(), String> {
    if payload.vehicle_id <= 0 {
        return Err("Invalid vehicle identifier.".to_string());
    }
    if payload.mileage < 0 {
        return Err("Mileage cannot be negative.".to_string());
    }
    if !payload.hours.is_finite() || payload.hours < 0.0 {
        return Err("Labor hours must be a non-negative finite number.".to_string());
    }
    if !payload.hourly_rate.is_finite() || payload.hourly_rate < 0.0 {
        return Err("Hourly rate must be a non-negative finite number.".to_string());
    }
    if payload.date.trim().is_empty() {
        return Err("Service order date cannot be empty.".to_string());
    }
    for op in &payload.operations {
        if op.description.trim().is_empty() {
            return Err("Operation description cannot be empty.".to_string());
        }
        if !op.price.is_finite() || op.price < 0.0 {
            return Err("Operation price must be a non-negative finite number.".to_string());
        }
    }
    Ok(())
}

fn compute_total_price(payload: &ServiceOrderPayload) -> f64 {
    let ops_total: f64 = payload.operations.iter().map(|op| op.price).sum();
    ops_total + (payload.hours * payload.hourly_rate)
}

fn open_rw_connection(db_path: &Path) -> Result<Connection, String> {
    let conn = Connection::open(db_path)
        .map_err(|e| format!("Failed to open database connection: {}", e))?;
    conn.busy_timeout(SQLITE_BUSY_TIMEOUT)
        .map_err(|e| format!("Failed to set SQLite busy timeout: {}", e))?;
    conn.execute_batch("PRAGMA foreign_keys = ON;")
        .map_err(|e| format!("Failed to enable foreign keys: {}", e))?;
    Ok(conn)
}

fn insert_operations(
    tx: &rusqlite::Transaction<'_>,
    order_id: i64,
    operations: &[ServiceOperationInput],
) -> Result<(), String> {
    let mut stmt = tx
        .prepare(
            "INSERT INTO service_operations (service_order_id, description, price, hide_price_in_pdf)
             VALUES (?1, ?2, ?3, ?4)",
        )
        .map_err(|e| format!("Failed to prepare operation insert: {}", e))?;

    for op in operations {
        stmt.execute(params![
            order_id,
            op.description.trim(),
            op.price,
            if op.hide_price_in_pdf { 1 } else { 0 }
        ])
        .map_err(|e| format!("Failed to insert service operation: {}", e))?;
    }
    Ok(())
}

pub fn create_service_order_inner(
    conn: &mut Connection,
    payload: &ServiceOrderPayload,
) -> Result<i64, String> {
    validate_payload(payload)?;
    let total_price = compute_total_price(payload);

    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("Failed to start transaction: {}", e))?;

    tx.execute(
        "INSERT INTO service_orders
         (vehicle_id, mileage, hours, hourly_rate, observations, total_price, hide_labor_in_pdf, is_draft, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![
            payload.vehicle_id,
            payload.mileage,
            payload.hours,
            payload.hourly_rate,
            payload.observations,
            total_price,
            if payload.hide_labor_in_pdf { 1 } else { 0 },
            if payload.is_draft { 1 } else { 0 },
            payload.date.trim()
        ],
    )
    .map_err(|e| format!("Failed to create service order: {}", e))?;

    let order_id = tx.last_insert_rowid();
    insert_operations(&tx, order_id, &payload.operations)?;
    tx.commit()
        .map_err(|e| format!("Failed to commit service order transaction: {}", e))?;

    Ok(order_id)
}

pub fn update_service_order_inner(
    conn: &mut Connection,
    id: i64,
    payload: &ServiceOrderPayload,
) -> Result<(), String> {
    if id <= 0 {
        return Err("Invalid service order identifier.".to_string());
    }
    validate_payload(payload)?;
    let total_price = compute_total_price(payload);

    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("Failed to start transaction: {}", e))?;

    let updated = tx
        .execute(
            "UPDATE service_orders
             SET vehicle_id = ?1, mileage = ?2, hours = ?3, hourly_rate = ?4, observations = ?5,
                 total_price = ?6, hide_labor_in_pdf = ?7, is_draft = ?8, created_at = ?9
             WHERE id = ?10 AND deleted_at IS NULL",
            params![
                payload.vehicle_id,
                payload.mileage,
                payload.hours,
                payload.hourly_rate,
                payload.observations,
                total_price,
                if payload.hide_labor_in_pdf { 1 } else { 0 },
                if payload.is_draft { 1 } else { 0 },
                payload.date.trim(),
                id
            ],
        )
        .map_err(|e| format!("Failed to update service order: {}", e))?;

    if updated == 0 {
        return Err("Service order not found or already deleted.".to_string());
    }

    tx.execute(
        "DELETE FROM service_operations WHERE service_order_id = ?1",
        params![id],
    )
    .map_err(|e| format!("Failed to replace existing operations: {}", e))?;

    insert_operations(&tx, id, &payload.operations)?;
    tx.commit()
        .map_err(|e| format!("Failed to commit service order update: {}", e))?;

    Ok(())
}

#[tauri::command]
pub fn create_service_order_tx(
    app: tauri::AppHandle,
    payload: ServiceOrderPayload,
) -> Result<i64, String> {
    let db_path = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app data directory: {}", e))?
        .join(DB_FILENAME);
    let mut conn = open_rw_connection(&db_path)?;
    create_service_order_inner(&mut conn, &payload)
}

#[tauri::command]
pub fn update_service_order_tx(
    app: tauri::AppHandle,
    id: i64,
    payload: ServiceOrderPayload,
) -> Result<(), String> {
    let db_path = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app data directory: {}", e))?
        .join(DB_FILENAME);
    let mut conn = open_rw_connection(&db_path)?;
    update_service_order_inner(&mut conn, id, &payload)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup_in_memory_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "PRAGMA foreign_keys = ON;
             CREATE TABLE clients (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, deleted_at DATETIME);
             CREATE TABLE vehicles (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               client_id INTEGER NOT NULL REFERENCES clients(id),
               plate TEXT NOT NULL,
               deleted_at DATETIME
             );
             CREATE TABLE service_orders (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
               mileage INTEGER NOT NULL,
               hours REAL NOT NULL,
               hourly_rate REAL NOT NULL,
               observations TEXT,
               total_price REAL NOT NULL,
               hide_labor_in_pdf INTEGER NOT NULL DEFAULT 0,
               is_draft INTEGER NOT NULL DEFAULT 0,
               created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
               deleted_at DATETIME
             );
             CREATE TABLE service_operations (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               service_order_id INTEGER NOT NULL REFERENCES service_orders(id),
               description TEXT NOT NULL,
               price REAL NOT NULL,
               hide_price_in_pdf INTEGER NOT NULL DEFAULT 0
             );
             INSERT INTO clients (name) VALUES ('Maria');
             INSERT INTO vehicles (client_id, plate) VALUES (1, 'AA-11-BB');",
        )
        .unwrap();
        conn
    }

    fn sample_payload(vehicle_id: i64) -> ServiceOrderPayload {
        ServiceOrderPayload {
            vehicle_id,
            mileage: 120_000,
            hours: 2.0,
            hourly_rate: 40.0,
            observations: Some("Revisao".to_string()),
            hide_labor_in_pdf: false,
            operations: vec![
                ServiceOperationInput {
                    description: "Oleo 5W30".to_string(),
                    price: 55.0,
                    hide_price_in_pdf: false,
                },
                ServiceOperationInput {
                    description: "Filtro".to_string(),
                    price: 15.0,
                    hide_price_in_pdf: true,
                },
            ],
            date: "2026-12-26".to_string(),
            is_draft: false,
        }
    }

    #[test]
    fn creates_and_updates_service_order_atomically() {
        let mut conn = setup_in_memory_db();
        let order_id = create_service_order_inner(&mut conn, &sample_payload(1)).unwrap();

        let total: f64 = conn
            .query_row(
                "SELECT total_price FROM service_orders WHERE id = ?1",
                params![order_id],
                |r| r.get(0),
            )
            .unwrap();
        assert!((total - 150.0).abs() < 0.001);

        let mut updated = sample_payload(1);
        updated.hours = 3.0;
        updated.operations.pop();
        update_service_order_inner(&mut conn, order_id, &updated).unwrap();

        let new_total: f64 = conn
            .query_row(
                "SELECT total_price FROM service_orders WHERE id = ?1",
                params![order_id],
                |r| r.get(0),
            )
            .unwrap();
        let op_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM service_operations WHERE service_order_id = ?1",
                params![order_id],
                |r| r.get(0),
            )
            .unwrap();
        assert!((new_total - 175.0).abs() < 0.001);
        assert_eq!(op_count, 1);
    }

    #[test]
    fn rolls_back_update_when_operation_insert_fails() {
        let mut conn = setup_in_memory_db();
        let order_id = create_service_order_inner(&mut conn, &sample_payload(1)).unwrap();

        conn.execute_batch(
            "CREATE TRIGGER fail_bad_op BEFORE INSERT ON service_operations
             WHEN NEW.description = 'FAIL'
             BEGIN SELECT RAISE(ABORT, 'forced failure'); END;",
        )
        .unwrap();

        let mut bad = sample_payload(1);
        bad.operations = vec![ServiceOperationInput {
            description: "FAIL".to_string(),
            price: 10.0,
            hide_price_in_pdf: false,
        }];
        assert!(update_service_order_inner(&mut conn, order_id, &bad).is_err());

        // Original 2 operations must remain intact after rollback
        let op_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM service_operations WHERE service_order_id = ?1",
                params![order_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(op_count, 2);
    }
}
