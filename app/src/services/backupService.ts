import { invoke } from "@tauri-apps/api/core";
import { closeDb, getDb } from "../db";
import { useClientStore } from "../store/useClientStore";
import { useServiceOrderStore } from "../store/useServiceOrderStore";
import { useSettingsStore } from "../store/useSettingsStore";
import { useVehicleStore } from "../store/useVehicleStore";

export interface BackupInspection {
  fileName: string;
  fileSizeBytes: number;
  clientsCount: number;
  vehiclesCount: number;
  servicesCount: number;
  expensesCount: number;
}

export interface RestoreResult {
  safetyBackupPath: string | null;
}

async function reloadApplicationStores(): Promise<void> {
  await Promise.all([
    useSettingsStore.getState().loadSettings(),
    useClientStore.getState().fetchClients(),
    useVehicleStore.getState().fetchVehicles(),
    useServiceOrderStore.getState().fetchServiceOrders(),
  ]);
}

export const backupService = {
  async inspectBackup(sourcePath: string): Promise<BackupInspection> {
    return await invoke<BackupInspection>("inspect_backup_db", { sourcePath });
  },

  async restoreBackup(sourcePath: string): Promise<RestoreResult> {
    await closeDb();
    try {
      const result = await invoke<RestoreResult>("restore_local_db", {
        sourcePath,
      });
      await getDb();
      await reloadApplicationStores();
      return result;
    } catch (err) {
      await getDb().catch(() => undefined);
      throw err;
    }
  },
};
