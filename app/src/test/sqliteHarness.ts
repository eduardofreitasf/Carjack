import { DatabaseSync, SQLInputValue } from "node:sqlite";
import { resetDbInstanceForTest } from "../db";

interface ServiceOpPayload {
  description: string;
  price: number;
  hidePriceInPdf: boolean;
}

interface ServiceOrderTxPayload {
  vehicleId: number;
  mileage: number;
  hours: number;
  hourlyRate: number;
  observations: string | null;
  hideLaborInPdf: boolean;
  operations: ServiceOpPayload[];
  date: string;
  isDraft: boolean;
}

export interface MockBackupEntry {
  invalidError?: string;
  restoreError?: string;
  inspection?: {
    fileName: string;
    fileSizeBytes: number;
    clientsCount: number;
    vehiclesCount: number;
    servicesCount: number;
    expensesCount: number;
  };
  sqlSeed?: string;
  safetyBackupPath?: string | null;
}

export class InMemoryTauriBackend {
  public readonly db: DatabaseSync;
  public readonly keychain = new Map<string, string>();
  public keychainUnavailable = false;
  public closeCount = 0;
  public readonly dialogQueue: (string | null)[] = [];
  public readonly backupSnapshots = new Map<string, MockBackupEntry>();

  constructor() {
    this.db = new DatabaseSync(":memory:");
    this.db.exec("PRAGMA foreign_keys = ON;");
  }

  close(): void {
    this.db.close();
  }

  private scopedKey(host: string, username: string): string {
    const h = host.trim().toLowerCase();
    const u = username.trim().toLowerCase();
    if (!h || !u) {
      throw new Error(
        "SMTP host and username are required to access keychain credentials."
      );
    }
    return `smtp:${h}:${u}`;
  }

  private validateOrderPayload(p: ServiceOrderTxPayload): void {
    if (p.vehicleId <= 0) throw new Error("Invalid vehicle identifier.");
    if (p.mileage < 0) throw new Error("Mileage cannot be negative.");
    if (!Number.isFinite(p.hours) || p.hours < 0) {
      throw new Error("Labor hours must be a non-negative finite number.");
    }
    if (!Number.isFinite(p.hourlyRate) || p.hourlyRate < 0) {
      throw new Error("Hourly rate must be a non-negative finite number.");
    }
    if (!p.date.trim()) {
      throw new Error("Service order date cannot be empty.");
    }
    for (const op of p.operations) {
      if (!op.description.trim()) {
        throw new Error("Operation description cannot be empty.");
      }
      if (!Number.isFinite(op.price) || op.price < 0) {
        throw new Error("Operation price must be a non-negative finite number.");
      }
    }
  }

  private computeTotal(p: ServiceOrderTxPayload): number {
    const opsSum = p.operations.reduce((acc, op) => acc + op.price, 0);
    return opsSum + p.hours * p.hourlyRate;
  }

  private createServiceOrderTx(payload: ServiceOrderTxPayload): number {
    this.validateOrderPayload(payload);
    const total = this.computeTotal(payload);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const info = this.db
        .prepare(
          `INSERT INTO service_orders
           (vehicle_id, mileage, hours, hourly_rate, observations, total_price, hide_labor_in_pdf, is_draft, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          payload.vehicleId,
          payload.mileage,
          payload.hours,
          payload.hourlyRate,
          payload.observations,
          total,
          payload.hideLaborInPdf ? 1 : 0,
          payload.isDraft ? 1 : 0,
          payload.date.trim()
        );
      const orderId = Number(info.lastInsertRowid);
      const insertOp = this.db.prepare(
        "INSERT INTO service_operations (service_order_id, description, price, hide_price_in_pdf) VALUES (?, ?, ?, ?)"
      );
      for (const op of payload.operations) {
        insertOp.run(orderId, op.description.trim(), op.price, op.hidePriceInPdf ? 1 : 0);
      }
      this.db.exec("COMMIT");
      return orderId;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  private updateServiceOrderTx(id: number, payload: ServiceOrderTxPayload): void {
    if (id <= 0) throw new Error("Invalid service order identifier.");
    this.validateOrderPayload(payload);
    const total = this.computeTotal(payload);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const res = this.db
        .prepare(
          `UPDATE service_orders
           SET vehicle_id = ?, mileage = ?, hours = ?, hourly_rate = ?, observations = ?,
               total_price = ?, hide_labor_in_pdf = ?, is_draft = ?, created_at = ?
           WHERE id = ? AND deleted_at IS NULL`
        )
        .run(
          payload.vehicleId,
          payload.mileage,
          payload.hours,
          payload.hourlyRate,
          payload.observations,
          total,
          payload.hideLaborInPdf ? 1 : 0,
          payload.isDraft ? 1 : 0,
          payload.date.trim(),
          id
        );
      if (Number(res.changes) === 0) {
        throw new Error("Service order not found or already deleted.");
      }
      this.db
        .prepare("DELETE FROM service_operations WHERE service_order_id = ?")
        .run(id);
      const insertOp = this.db.prepare(
        "INSERT INTO service_operations (service_order_id, description, price, hide_price_in_pdf) VALUES (?, ?, ?, ?)"
      );
      for (const op of payload.operations) {
        insertOp.run(id, op.description.trim(), op.price, op.hidePriceInPdf ? 1 : 0);
      }
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  private handleKeychain(cmd: string, args: Record<string, unknown>): unknown {
    if (this.keychainUnavailable) {
      throw new Error("System keychain unavailable: secret service offline");
    }
    const host = String(args.host ?? "");
    const username = String(args.username ?? "");

    if (cmd === "save_smtp_password") {
      const password = String(args.password ?? "");
      if (!password.trim()) throw new Error("SMTP password cannot be empty.");
      this.keychain.set(this.scopedKey(host, username), password);
      return null;
    }
    if (cmd === "has_smtp_password") {
      if (!host.trim() || !username.trim()) return false;
      const val = this.keychain.get(this.scopedKey(host, username));
      return Boolean(val && val.length > 0);
    }
    if (cmd === "clear_smtp_password") {
      if (host.trim() && username.trim()) {
        this.keychain.delete(this.scopedKey(host, username));
      }
      return null;
    }
    return null;
  }

  private handleBackupRestore(cmd: string, args: Record<string, unknown>): unknown {
    const sourcePath = String(args.sourcePath ?? "");
    const entry = this.backupSnapshots.get(sourcePath);
    if (!entry) {
      throw new Error("Selected backup file cannot be accessed.");
    }
    if (entry.invalidError) {
      throw new Error(entry.invalidError);
    }

    if (cmd === "inspect_backup_db") {
      return entry.inspection;
    }

    if (entry.restoreError) {
      throw new Error(entry.restoreError);
    }
    this.db.exec(`
      PRAGMA foreign_keys = OFF;
      DELETE FROM service_operations;
      DELETE FROM service_orders;
      DELETE FROM vehicles;
      DELETE FROM clients;
      DELETE FROM expenses;
      DELETE FROM settings;
      PRAGMA foreign_keys = ON;
    `);
    if (entry.sqlSeed) {
      this.db.exec(entry.sqlSeed);
    }
    return {
      safetyBackupPath:
        entry.safetyBackupPath !== undefined
          ? entry.safetyBackupPath
          : "/mock/pre_restore_backups/carjack_pre_restore.db",
    };
  }

  async invoke(cmd: string, args: Record<string, unknown> = {}): Promise<unknown> {
    if (cmd === "plugin:sql|load") {
      return String(args.db ?? "sqlite:carjack.db");
    }
    if (cmd === "plugin:sql|close") {
      this.closeCount += 1;
      return true;
    }
    if (cmd === "plugin:dialog|open") {
      return this.dialogQueue.length > 0 ? this.dialogQueue.shift() : null;
    }
    if (cmd === "inspect_backup_db" || cmd === "restore_local_db") {
      return this.handleBackupRestore(cmd, args);
    }
    if (cmd === "plugin:sql|select") {
      const query = String(args.query ?? "");
      const values = (args.values as SQLInputValue[] | undefined) ?? [];
      return this.db.prepare(query).all(...values);
    }
    if (cmd === "plugin:sql|execute") {
      const query = String(args.query ?? "").trim();
      const values = (args.values as SQLInputValue[] | undefined) ?? [];
      if (values.length === 0 && query.includes(";") && /^CREATE\s+/i.test(query)) {
        this.db.exec(query);
        return [0, 0];
      }
      const info = this.db.prepare(query).run(...values);
      return [Number(info.changes ?? 0), Number(info.lastInsertRowid ?? 0)];
    }
    if (cmd === "create_service_order_tx") {
      return this.createServiceOrderTx(args.payload as ServiceOrderTxPayload);
    }
    if (cmd === "update_service_order_tx") {
      this.updateServiceOrderTx(
        Number(args.id),
        args.payload as ServiceOrderTxPayload
      );
      return null;
    }
    if (
      cmd === "save_smtp_password" ||
      cmd === "has_smtp_password" ||
      cmd === "clear_smtp_password"
    ) {
      return this.handleKeychain(cmd, args);
    }
    throw new Error(`Unhandled Tauri invoke command in test harness: ${cmd}`);
  }
}

export function installTauriTestBackend(): InMemoryTauriBackend {
  resetDbInstanceForTest();
  const backend = new InMemoryTauriBackend();
  const win = globalThis as unknown as {
    window?: { __TAURI_INTERNALS__?: unknown };
  };
  if (!win.window) {
    win.window = {};
  }
  win.window.__TAURI_INTERNALS__ = {
    invoke: (cmd: string, args: Record<string, unknown> = {}) =>
      backend.invoke(cmd, args),
    transformCallback: () => 0,
    convertFileSrc: (p: string) => p,
  };
  return backend;
}
