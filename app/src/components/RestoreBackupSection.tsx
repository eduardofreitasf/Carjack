import { useState } from "react";
import { AlertCircle, CheckCircle, FolderOpen, RotateCcw } from "lucide-react";
import {
  BackupInspection,
  backupService,
  RestoreResult,
} from "../services/backupService";
import { ConfirmModal } from "./ConfirmModal";

interface PendingRestore {
  path: string;
  inspection: BackupInspection;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function buildConfirmMessage(inspection: BackupInspection): string {
  return (
    `Tem a certeza que deseja substituir todos os dados atuais pelo ficheiro "${inspection.fileName}" ` +
    `(${formatFileSize(inspection.fileSizeBytes)})? ` +
    `O backup contém ${inspection.clientsCount} clientes, ${inspection.vehiclesCount} veículos, ` +
    `${inspection.servicesCount} serviços e ${inspection.expensesCount} despesas. ` +
    `Será guardada automaticamente uma cópia de segurança da base de dados atual antes da substituição.`
  );
}

function toErrorMessage(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : String(err || fallback);
}

export function RestoreBackupSection() {
  const [inspecting, setInspecting] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [pending, setPending] = useState<PendingRestore | null>(null);
  const [restoreResult, setRestoreResult] = useState<RestoreResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleSelectFile = async () => {
    setError(null);
    setRestoreResult(null);

    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const selected = await open({
        multiple: false,
        directory: false,
        filters: [{ name: "Base de Dados Carjack", extensions: ["db"] }],
      });
      if (!selected || typeof selected !== "string") return;

      setInspecting(true);
      const inspection = await backupService.inspectBackup(selected);
      setPending({ path: selected, inspection });
    } catch (err) {
      setError(
        toErrorMessage(
          err,
          "O ficheiro selecionado não é um backup válido do Carjack."
        )
      );
    } finally {
      setInspecting(false);
    }
  };

  const handleConfirmRestore = async () => {
    if (!pending) return;
    const targetPath = pending.path;
    setPending(null);
    setRestoring(true);
    setError(null);

    try {
      const result = await backupService.restoreBackup(targetPath);
      setRestoreResult(result);
    } catch (err) {
      setError(
        toErrorMessage(err, "Erro ao restaurar a base de dados a partir do backup.")
      );
    } finally {
      setRestoring(false);
    }
  };

  const isBusy = inspecting || restoring;

  return (
    <div className="settings-data-section">
      <div className="settings-section-header">
        <h3 className="settings-section-title">Restaurar Backup</h3>
        <p className="settings-section-desc">
          Restaure a base de dados completa a partir de um ficheiro de backup (.db). Uma cópia de segurança dos dados atuais é guardada automaticamente antes de substituir.
        </p>
      </div>

      {error && (
        <div className="error-banner" style={{ marginBottom: "12px" }}>
          <AlertCircle size={18} />
          <span>{error}</span>
        </div>
      )}

      {restoreResult && (
        <div
          className="success-banner-compact"
          style={{ marginBottom: "12px" }}
        >
          <div className="success-banner-compact-title">
            <CheckCircle size={16} />
            <span>Base de dados restaurada com sucesso!</span>
          </div>
          {restoreResult.safetyBackupPath && (
            <div className="success-banner-compact-detail">
              Cópia de segurança guardada em: {restoreResult.safetyBackupPath}
            </div>
          )}
        </div>
      )}

      <div className="card form-card-padding">
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: "16px",
            flexWrap: "wrap",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
            <RotateCcw size={22} color="var(--primary)" />
            <div>
              <div style={{ fontWeight: 600 }}>
                Restaurar a partir de ficheiro .db
              </div>
              <div style={{ fontSize: "0.85rem", color: "var(--text-muted)" }}>
                O ficheiro é validado antes de qualquer alteração aos dados atuais.
              </div>
            </div>
          </div>

          <button
            type="button"
            className="btn-secondary"
            onClick={handleSelectFile}
            disabled={isBusy}
            style={{
              display: "flex",
              alignItems: "center",
              gap: "8px",
              flexShrink: 0,
            }}
          >
            <FolderOpen size={16} />
            <span>
              {restoring
                ? "A restaurar..."
                : inspecting
                  ? "A validar..."
                  : "Selecionar Backup (.db)"}
            </span>
          </button>
        </div>
      </div>

      <ConfirmModal
        isOpen={pending !== null}
        onClose={() => setPending(null)}
        onConfirm={handleConfirmRestore}
        title="Restaurar Base de Dados"
        message={pending ? buildConfirmMessage(pending.inspection) : ""}
        confirmText="Restaurar Backup"
        cancelText="Cancelar"
        isDanger={true}
      />
    </div>
  );
}
