import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import { getDb } from "../db";
import {
  BackupConfig,
  DEFAULT_BACKUP_CONFIG,
  DEFAULT_PDF_CONFIG,
  PdfTemplateConfig,
} from "../types/config";

type LegacyBackupConfig = Partial<BackupConfig> & { emailPass?: unknown };

interface SettingsState {
  pdfConfig: PdfTemplateConfig;
  backupConfig: BackupConfig;
  hasSmtpPassword: boolean;
  keychainError: string | null;
  pendingLegacyEmailPass: string | null;
  isLoading: boolean;
  loadSettings: () => Promise<void>;
  updatePdfConfig: (partial: Partial<PdfTemplateConfig>) => Promise<void>;
  resetPdfConfig: () => Promise<void>;
  updateBackupConfig: (
    partial: Partial<BackupConfig>,
    newSmtpPassword?: string
  ) => Promise<void>;
  clearSmtpPassword: (host?: string, username?: string) => Promise<void>;
}

function stripLegacySecret(raw: LegacyBackupConfig): {
  sanitized: BackupConfig;
  legacyPass: string | null;
} {
  const { emailPass, ...rest } = raw;
  const legacyPass =
    typeof emailPass === "string" && emailPass.trim().length > 0
      ? emailPass
      : null;
  return {
    sanitized: { ...DEFAULT_BACKUP_CONFIG, ...rest },
    legacyPass,
  };
}

async function persistSetting(key: string, value: unknown): Promise<void> {
  const db = await getDb();
  await db.execute(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`,
    [key, JSON.stringify(value)]
  );
}

function toErrorMessage(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : String(err || fallback);
}

async function checkHasScopedPassword(
  host: string,
  username: string
): Promise<{ hasSmtpPassword: boolean; keychainError: string | null }> {
  if (!host.trim() || !username.trim()) {
    return { hasSmtpPassword: false, keychainError: null };
  }
  try {
    const exists = await invoke<boolean>("has_smtp_password", {
      host,
      username,
    });
    return { hasSmtpPassword: exists, keychainError: null };
  } catch (err) {
    return {
      hasSmtpPassword: false,
      keychainError: toErrorMessage(err, "Cofre do sistema indisponível."),
    };
  }
}

async function migrateLegacyPasswordIfPresent(
  legacyPass: string | null,
  sanitizedBackup: BackupConfig
): Promise<{
  hasSmtpPassword: boolean;
  keychainError: string | null;
  pendingLegacyEmailPass: string | null;
}> {
  if (!legacyPass) {
    const state = await checkHasScopedPassword(
      sanitizedBackup.emailHost,
      sanitizedBackup.emailUser
    );
    return { ...state, pendingLegacyEmailPass: null };
  }

  if (!sanitizedBackup.emailHost.trim() || !sanitizedBackup.emailUser.trim()) {
    return {
      hasSmtpPassword: false,
      keychainError: null,
      pendingLegacyEmailPass: legacyPass,
    };
  }

  try {
    await invoke("save_smtp_password", {
      host: sanitizedBackup.emailHost,
      username: sanitizedBackup.emailUser,
      password: legacyPass,
    });
    await persistSetting("backup_config", sanitizedBackup);
    return {
      hasSmtpPassword: true,
      keychainError: null,
      pendingLegacyEmailPass: null,
    };
  } catch (err) {
    return {
      hasSmtpPassword: false,
      keychainError: toErrorMessage(err, "Cofre do sistema indisponível."),
      pendingLegacyEmailPass: legacyPass,
    };
  }
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  pdfConfig: DEFAULT_PDF_CONFIG,
  backupConfig: DEFAULT_BACKUP_CONFIG,
  hasSmtpPassword: false,
  keychainError: null,
  pendingLegacyEmailPass: null,
  isLoading: true,

  loadSettings: async () => {
    try {
      const db = await getDb();
      const rows = await db.select<{ key: string; value: string }[]>(
        "SELECT key, value FROM settings WHERE key IN ('pdf_config', 'backup_config')"
      );

      let loadedPdfConfig = DEFAULT_PDF_CONFIG;
      let loadedBackupConfig = DEFAULT_BACKUP_CONFIG;
      let legacyPass: string | null = null;

      for (const row of rows) {
        if (row.key === "pdf_config") {
          try {
            const parsed = JSON.parse(row.value) as Partial<PdfTemplateConfig>;
            loadedPdfConfig = { ...DEFAULT_PDF_CONFIG, ...parsed };
          } catch (e) {
            console.error("Failed to parse pdf_config setting:", e);
          }
        } else if (row.key === "backup_config") {
          try {
            const parsed = JSON.parse(row.value) as LegacyBackupConfig;
            const cleaned = stripLegacySecret(parsed);
            loadedBackupConfig = cleaned.sanitized;
            legacyPass = cleaned.legacyPass;
          } catch (e) {
            console.error("Failed to parse backup_config setting:", e);
          }
        }
      }

      const secretState = await migrateLegacyPasswordIfPresent(
        legacyPass,
        loadedBackupConfig
      );
      set({
        pdfConfig: loadedPdfConfig,
        backupConfig: loadedBackupConfig,
        hasSmtpPassword: secretState.hasSmtpPassword,
        keychainError: secretState.keychainError,
        pendingLegacyEmailPass: secretState.pendingLegacyEmailPass,
        isLoading: false,
      });
    } catch (err) {
      console.error("Failed to load settings from DB:", err);
      set({ isLoading: false });
    }
  },

  updatePdfConfig: async (partial) => {
    const previous = get().pdfConfig;
    const updated: PdfTemplateConfig = { ...previous, ...partial };
    set({ pdfConfig: updated });
    try {
      await persistSetting("pdf_config", updated);
    } catch (err) {
      set({ pdfConfig: previous });
      throw new Error(
        toErrorMessage(err, "Erro ao guardar configurações de PDF.")
      );
    }
  },

  updateBackupConfig: async (partial, newSmtpPassword) => {
    const { sanitized: nextConfig } = stripLegacySecret({
      ...get().backupConfig,
      ...partial,
    });
    let pendingLegacy = get().pendingLegacyEmailPass;
    const trimmedNewPass = newSmtpPassword?.trim() || "";

    // 1. Store any replacement SMTP password in the host+user-scoped keychain BEFORE publishing config
    if (trimmedNewPass.length > 0) {
      try {
        await invoke("save_smtp_password", {
          host: nextConfig.emailHost,
          username: nextConfig.emailUser,
          password: trimmedNewPass,
        });
        pendingLegacy = null;
      } catch (err) {
        const message = toErrorMessage(
          err,
          "Erro ao guardar password no cofre do sistema."
        );
        set({ keychainError: message });
        throw new Error(message);
      }
    } else if (
      pendingLegacy &&
      nextConfig.emailHost.trim() &&
      nextConfig.emailUser.trim()
    ) {
      // Retry pending legacy migration before overwriting the DB row
      try {
        await invoke("save_smtp_password", {
          host: nextConfig.emailHost,
          username: nextConfig.emailUser,
          password: pendingLegacy,
        });
        pendingLegacy = null;
      } catch (err) {
        set({
          keychainError: toErrorMessage(err, "Cofre do sistema indisponível."),
        });
      }
    }

    // 2. Preserve unmigrated legacy password in SQLite if keychain migration has not succeeded yet
    const rowToPersist = pendingLegacy
      ? { ...nextConfig, emailPass: pendingLegacy }
      : nextConfig;

    await persistSetting("backup_config", rowToPersist);

    // 3. Reconcile scoped keychain state for the active (host, username) pair
    const scopedState =
      trimmedNewPass.length > 0
        ? { hasSmtpPassword: true, keychainError: null }
        : await checkHasScopedPassword(
            nextConfig.emailHost,
            nextConfig.emailUser
          );

    set({
      backupConfig: nextConfig,
      hasSmtpPassword: scopedState.hasSmtpPassword,
      keychainError: pendingLegacy
        ? get().keychainError ?? scopedState.keychainError
        : scopedState.keychainError,
      pendingLegacyEmailPass: pendingLegacy,
    });
  },

  clearSmtpPassword: async (host, username) => {
    const current = get().backupConfig;
    const targetHost = host ?? current.emailHost;
    const targetUser = username ?? current.emailUser;
    try {
      await invoke("clear_smtp_password", {
        host: targetHost,
        username: targetUser,
      });
      // Retire any unmigrated legacy password in SQLite as well
      if (get().pendingLegacyEmailPass) {
        await persistSetting("backup_config", current);
      }
      set({
        hasSmtpPassword: false,
        keychainError: null,
        pendingLegacyEmailPass: null,
      });
    } catch (err) {
      const message = toErrorMessage(
        err,
        "Erro ao remover password do cofre do sistema."
      );
      set({ keychainError: message });
      throw new Error(message);
    }
  },

  resetPdfConfig: async () => {
    const previous = get().pdfConfig;
    set({ pdfConfig: DEFAULT_PDF_CONFIG });
    try {
      await persistSetting("pdf_config", DEFAULT_PDF_CONFIG);
    } catch (err) {
      set({ pdfConfig: previous });
      throw new Error(
        toErrorMessage(err, "Erro ao repor configurações de PDF.")
      );
    }
  },
}));
