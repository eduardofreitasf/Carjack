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
  isLoading: boolean;
  loadSettings: () => Promise<void>;
  updatePdfConfig: (partial: Partial<PdfTemplateConfig>) => Promise<void>;
  resetPdfConfig: () => Promise<void>;
  updateBackupConfig: (partial: Partial<BackupConfig>) => Promise<void>;
  saveSmtpPassword: (password: string) => Promise<void>;
  clearSmtpPassword: () => Promise<void>;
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

async function resolveSmtpPasswordState(
  legacyPass: string | null,
  sanitizedBackup: BackupConfig
): Promise<{ hasSmtpPassword: boolean; keychainError: string | null }> {
  try {
    if (legacyPass) {
      await invoke("save_smtp_password", { password: legacyPass });
      await persistSetting("backup_config", sanitizedBackup);
      return { hasSmtpPassword: true, keychainError: null };
    }
    const exists = await invoke<boolean>("has_smtp_password");
    return { hasSmtpPassword: exists, keychainError: null };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : String(err || "Cofre do sistema indisponível.");
    return { hasSmtpPassword: false, keychainError: message };
  }
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  pdfConfig: DEFAULT_PDF_CONFIG,
  backupConfig: DEFAULT_BACKUP_CONFIG,
  hasSmtpPassword: false,
  keychainError: null,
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

      const secretState = await resolveSmtpPasswordState(legacyPass, loadedBackupConfig);
      set({
        pdfConfig: loadedPdfConfig,
        backupConfig: loadedBackupConfig,
        hasSmtpPassword: secretState.hasSmtpPassword,
        keychainError: secretState.keychainError,
        isLoading: false,
      });
    } catch (err) {
      console.error("Failed to load settings from DB:", err);
      set({ isLoading: false });
    }
  },

  updatePdfConfig: async (partial) => {
    const updated: PdfTemplateConfig = { ...get().pdfConfig, ...partial };
    set({ pdfConfig: updated });
    try {
      await persistSetting("pdf_config", updated);
    } catch (err) {
      console.error("Failed to save pdf_config to DB:", err);
    }
  },

  updateBackupConfig: async (partial) => {
    const { sanitized } = stripLegacySecret({ ...get().backupConfig, ...partial });
    set({ backupConfig: sanitized });
    try {
      await persistSetting("backup_config", sanitized);
    } catch (err) {
      console.error("Failed to save backup_config to DB:", err);
    }
  },

  saveSmtpPassword: async (password) => {
    try {
      await invoke("save_smtp_password", { password });
      set({ hasSmtpPassword: true, keychainError: null });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : String(err || "Erro ao guardar password no cofre do sistema.");
      set({ keychainError: message });
      throw new Error(message);
    }
  },

  clearSmtpPassword: async () => {
    try {
      await invoke("clear_smtp_password");
      set({ hasSmtpPassword: false, keychainError: null });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : String(err || "Erro ao remover password do cofre do sistema.");
      set({ keychainError: message });
      throw new Error(message);
    }
  },

  resetPdfConfig: async () => {
    set({ pdfConfig: DEFAULT_PDF_CONFIG });
    try {
      await persistSetting("pdf_config", DEFAULT_PDF_CONFIG);
    } catch (err) {
      console.error("Failed to reset pdf_config in DB:", err);
    }
  },
}));
