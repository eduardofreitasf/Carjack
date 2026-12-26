import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { useClientStore } from "../store/useClientStore";
import { useVehicleStore } from "../store/useVehicleStore";
import { useServiceOrderStore } from "../store/useServiceOrderStore";
import { useSettingsStore } from "../store/useSettingsStore";
import { useLayoutStore } from "../store/useLayoutStore";
import { DEFAULT_BACKUP_CONFIG, DEFAULT_PDF_CONFIG } from "../types/config";
import { getDb } from "../db";
import { installTauriTestBackend, InMemoryTauriBackend } from "./sqliteHarness";

describe("Zustand stores", () => {
  let backend: InMemoryTauriBackend;

  beforeEach(() => {
    backend = installTauriTestBackend();
    useClientStore.setState({ clients: [], search: "", loading: false, error: null });
    useVehicleStore.setState({ vehicles: [], search: "", loading: false, error: null });
    useServiceOrderStore.setState({
      serviceOrders: [],
      search: "",
      sortOrder: "DESC",
      activeTab: "finalized",
      loading: false,
      error: null,
    });
    useSettingsStore.setState({
      pdfConfig: DEFAULT_PDF_CONFIG,
      backupConfig: DEFAULT_BACKUP_CONFIG,
      hasSmtpPassword: false,
      keychainError: null,
      pendingLegacyEmailPass: null,
      isLoading: true,
    });
    useLayoutStore.setState({ isSidebarCollapsed: false });
  });

  afterEach(() => {
    backend.close();
  });

  it("refreshes clients and persists search term in sessionStorage", async () => {
    await useClientStore.getState().createClient("Beatriz Nunes", "961987654");
    expect(useClientStore.getState().clients).toHaveLength(1);

    useClientStore.getState().setSearch("Beatriz");
    expect(sessionStorage.getItem("clients_search")).toBe("Beatriz");
  });

  it("switches service order store between finalized and draft tabs", async () => {
    await useClientStore.getState().createClient("Luís Carvalho", null);
    const clientId = useClientStore.getState().clients[0].id;
    await useVehicleStore.getState().createVehicle(clientId, "QQ-44-RR", "Mercedes", "A180d", 2022);
    const vehicleId = useVehicleStore.getState().vehicles[0].id;

    await useServiceOrderStore
      .getState()
      .createServiceOrder(vehicleId, 30000, 1, 40, "Draft test", false, [], "2026-12-26", true);

    await useServiceOrderStore.getState().fetchServiceOrders();
    expect(useServiceOrderStore.getState().serviceOrders).toHaveLength(0);

    useServiceOrderStore.getState().setActiveTab("draft");
    await useServiceOrderStore.getState().fetchServiceOrders();
    expect(useServiceOrderStore.getState().serviceOrders).toHaveLength(1);
  });

  it("migrates legacy plaintext SMTP password out of SQLite into OS keychain", async () => {
    const db = await getDb();
    await db.execute(
      "INSERT INTO settings (key, value) VALUES ('backup_config', ?)",
      [
        JSON.stringify({
          ...DEFAULT_BACKUP_CONFIG,
          enabled: true,
          method: "email",
          emailHost: "smtp.example.com",
          emailUser: "shop@example.com",
          emailPass: "super-secret-legacy",
        }),
      ]
    );

    await useSettingsStore.getState().loadSettings();
    expect(useSettingsStore.getState().hasSmtpPassword).toBe(true);
    expect(useSettingsStore.getState().keychainError).toBeNull();
    expect(backend.keychain.get("smtp:smtp.example.com:shop@example.com")).toBe(
      "super-secret-legacy"
    );

    // Plaintext password must be stripped from SQLite after successful migration
    const [row] = await db.select<{ value: string }[]>(
      "SELECT value FROM settings WHERE key = 'backup_config'"
    );
    expect(JSON.parse(row.value).emailPass).toBeUndefined();
  });

  it("preserves legacy SMTP password in SQLite if keychain is unavailable during load", async () => {
    const db = await getDb();
    await db.execute(
      "INSERT INTO settings (key, value) VALUES ('backup_config', ?)",
      [
        JSON.stringify({
          ...DEFAULT_BACKUP_CONFIG,
          enabled: true,
          method: "email",
          emailHost: "smtp.example.com",
          emailUser: "shop@example.com",
          emailPass: "keep-me-safe",
        }),
      ]
    );

    backend.keychainUnavailable = true;
    await useSettingsStore.getState().loadSettings();
    expect(useSettingsStore.getState().hasSmtpPassword).toBe(false);
    expect(useSettingsStore.getState().keychainError).toContain("System keychain unavailable");

    // A local backup timestamp update must NOT erase the unmigrated legacy password
    await useSettingsStore
      .getState()
      .updateBackupConfig({ lastBackupDate: "2026-12-26T12:00:00Z" });
    const [row] = await db.select<{ value: string }[]>(
      "SELECT value FROM settings WHERE key = 'backup_config'"
    );
    expect(JSON.parse(row.value).emailPass).toBe("keep-me-safe");

    // Once keychain recovers, a subsequent backup save completes migration and clears SQLite plaintext
    backend.keychainUnavailable = false;
    await useSettingsStore.getState().updateBackupConfig({ frequency: "weekly" });
    expect(useSettingsStore.getState().hasSmtpPassword).toBe(true);
    const [migratedRow] = await db.select<{ value: string }[]>(
      "SELECT value FROM settings WHERE key = 'backup_config'"
    );
    expect(JSON.parse(migratedRow.value).emailPass).toBeUndefined();
  });

  it("toggles sidebar collapsed state via useLayoutStore", () => {
    expect(useLayoutStore.getState().isSidebarCollapsed).toBe(false);
    useLayoutStore.getState().toggleSidebar();
    expect(useLayoutStore.getState().isSidebarCollapsed).toBe(true);
  });
});
