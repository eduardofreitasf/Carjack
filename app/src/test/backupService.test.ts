import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { clientService } from "../services/clientService";
import { backupService } from "../services/backupService";
import { useClientStore } from "../store/useClientStore";
import { useSettingsStore } from "../store/useSettingsStore";
import { installTauriTestBackend, InMemoryTauriBackend } from "./sqliteHarness";

describe("backupService", () => {
  let backend: InMemoryTauriBackend;

  beforeEach(() => {
    backend = installTauriTestBackend();
    useClientStore.setState({ clients: [], search: "", loading: false, error: null });
  });

  afterEach(() => {
    backend.close();
  });

  it("inspects valid backups and rejects invalid ones without closing the live DB", async () => {
    await clientService.createClient("Cliente Original", "910000000");

    backend.backupSnapshots.set("/backups/invalid.db", {
      invalidError: "Selected file is not a valid SQLite database.",
    });
    backend.backupSnapshots.set("/backups/valid.db", {
      inspection: {
        fileName: "valid.db",
        fileSizeBytes: 16384,
        clientsCount: 2,
        vehiclesCount: 3,
        servicesCount: 4,
        expensesCount: 5,
      },
    });

    await expect(backupService.inspectBackup("/backups/invalid.db")).rejects.toThrow(
      "not a valid SQLite database"
    );
    expect(backend.closeCount).toBe(0);

    const summary = await backupService.inspectBackup("/backups/valid.db");
    expect(summary.fileName).toBe("valid.db");
    expect(summary.clientsCount).toBe(2);
    expect(summary.servicesCount).toBe(4);
  });

  it("closes DB, restores backup, reopens DB, and reloads Zustand stores", async () => {
    await clientService.createClient("Cliente Antigo", "911111111");
    await useClientStore.getState().fetchClients();
    expect(useClientStore.getState().clients.map((c) => c.name)).toEqual(["Cliente Antigo"]);

    backend.backupSnapshots.set("/backups/restore.db", {
      inspection: {
        fileName: "restore.db",
        fileSizeBytes: 8192,
        clientsCount: 1,
        vehiclesCount: 0,
        servicesCount: 0,
        expensesCount: 0,
      },
      sqlSeed: `
        INSERT INTO clients (id, name, phone) VALUES (10, 'Cliente Restaurado', '933333333');
        INSERT INTO settings (key, value) VALUES ('pdf_config', '{"companyName":"Oficina Restaurada"}');
      `,
      safetyBackupPath: "/config/pre_restore_backups/safety.db",
    });

    const result = await backupService.restoreBackup("/backups/restore.db");
    expect(result.safetyBackupPath).toBe("/config/pre_restore_backups/safety.db");
    expect(backend.closeCount).toBe(1);
    expect(useClientStore.getState().clients.map((c) => c.name)).toEqual([
      "Cliente Restaurado",
    ]);
    expect(useSettingsStore.getState().pdfConfig.companyName).toBe(
      "Oficina Restaurada"
    );
  });

  it("reopens live DB cleanly if restore fails", async () => {
    await clientService.createClient("Cliente Intacto", "922222222");

    backend.backupSnapshots.set("/backups/broken.db", {
      restoreError: "Disk full during restore",
    });

    await expect(backupService.restoreBackup("/backups/broken.db")).rejects.toThrow(
      "Disk full during restore"
    );
    expect(backend.closeCount).toBe(1);

    const clients = await clientService.getClients();
    expect(clients.map((c) => c.name)).toEqual(["Cliente Intacto"]);
  });
});
