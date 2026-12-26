import { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  CheckCircle,
  RotateCcw,
  Search,
  Trash2,
} from "lucide-react";
import {
  DeletedParentRef,
  DeletedRecord,
  RecycleEntityType,
  recycleBinService,
} from "../services/recycleBinService";
import { ConfirmModal } from "./ConfirmModal";

type FilterType = RecycleEntityType | "all";

interface PendingParentRestore {
  record: DeletedRecord;
  parents: DeletedParentRef[];
}

const ENTITY_LABELS: Record<RecycleEntityType, string> = {
  client: "Cliente",
  vehicle: "Veículo",
  service_order: "Serviço",
  expense: "Despesa",
};

const FILTER_OPTIONS: { id: FilterType; label: string }[] = [
  { id: "all", label: "Todos" },
  { id: "client", label: "Clientes" },
  { id: "vehicle", label: "Veículos" },
  { id: "service_order", label: "Serviços" },
  { id: "expense", label: "Despesas" },
];

function formatParentList(parents: DeletedParentRef[]): string {
  return parents
    .map((p) => `${ENTITY_LABELS[p.entityType]} "${p.label}"`)
    .join(" e ");
}

function formatDeletedAt(timestamp: string): string {
  const parsed = new Date(timestamp.includes("T") ? timestamp : `${timestamp}Z`);
  if (Number.isNaN(parsed.getTime())) return timestamp;
  return parsed.toLocaleString("pt-PT");
}

function toErrorMessage(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : String(err || fallback);
}

export function RecycleBinSection() {
  const [records, setRecords] = useState<DeletedRecord[]>([]);
  const [filter, setFilter] = useState<FilterType>("all");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [restoringKey, setRestoringKey] = useState<string | null>(null);
  const [pendingParent, setPendingParent] =
    useState<PendingParentRestore | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const loadRecords = useCallback(async () => {
    setLoading(true);
    try {
      const all = await recycleBinService.getDeletedRecords("all", "");
      setRecords(all);
    } catch (err) {
      setError(toErrorMessage(err, "Erro ao carregar a reciclagem."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadRecords();
  }, [loadRecords]);

  const executeRestore = async (
    record: DeletedRecord,
    includeParents: boolean
  ) => {
    const key = `${record.entityType}:${record.id}`;
    setRestoringKey(key);
    setError(null);
    setSuccessMsg(null);

    try {
      const outcome = await recycleBinService.restoreRecord(
        record.entityType,
        record.id,
        includeParents
      );
      if (outcome.needsParentRestore && outcome.deletedParents) {
        setPendingParent({ record, parents: outcome.deletedParents });
        return;
      }
      const extra =
        outcome.restoredCount > 1
          ? ` (incluindo ${outcome.restoredCount - 1} registo(s) associado(s))`
          : "";
      setSuccessMsg(`"${record.title}" restaurado com sucesso${extra}.`);
      await loadRecords();
    } catch (err) {
      setError(toErrorMessage(err, "Erro ao restaurar o registo."));
    } finally {
      setRestoringKey(null);
    }
  };

  const handleConfirmParentRestore = async () => {
    if (!pendingParent) return;
    const target = pendingParent.record;
    setPendingParent(null);
    await executeRestore(target, true);
  };

  const counts: Record<FilterType, number> = {
    all: records.length,
    client: records.filter((r) => r.entityType === "client").length,
    vehicle: records.filter((r) => r.entityType === "vehicle").length,
    service_order: records.filter((r) => r.entityType === "service_order").length,
    expense: records.filter((r) => r.entityType === "expense").length,
  };

  const query = search.trim().toLowerCase();
  const visibleRecords = records.filter((item) => {
    if (filter !== "all" && item.entityType !== filter) return false;
    if (!query) return true;
    return (
      item.title.toLowerCase().includes(query) ||
      item.subtitle.toLowerCase().includes(query)
    );
  });

  return (
    <div className="settings-data-layout">
      <div className="settings-data-section">
        <div className="settings-section-header">
          <h3 className="settings-section-title">Reciclagem</h3>
          <p className="settings-section-desc">
            Consulte e restaure clientes, veículos, ordens de serviço e despesas eliminados.
          </p>
        </div>

        {error && (
          <div className="error-banner" style={{ marginBottom: "12px" }}>
            <AlertCircle size={18} />
            <span>{error}</span>
          </div>
        )}

        {successMsg && (
          <div
            className="success-banner-compact"
            style={{ marginBottom: "12px" }}
          >
            <div className="success-banner-compact-title">
              <CheckCircle size={16} />
              <span>{successMsg}</span>
            </div>
          </div>
        )}

        <div className="card" style={{ padding: "16px 20px", marginBottom: "16px" }}>
          <div className="recycle-toolbar">
            <div className="recycle-filter-pills">
              {FILTER_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`recycle-pill ${filter === opt.id ? "active" : ""}`}
                  onClick={() => setFilter(opt.id)}
                >
                  <span>{opt.label}</span>
                  <span className="recycle-pill-count">{counts[opt.id]}</span>
                </button>
              ))}
            </div>

            <div className="input-group" style={{ minWidth: "240px" }}>
              <Search className="input-icon" size={18} />
              <input
                type="text"
                className="input"
                placeholder="Procurar na reciclagem..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
          </div>
        </div>

        <div className="card">
          {loading ? (
            <div style={{ padding: "40px", textAlign: "center", color: "var(--text-muted)" }}>
              A carregar reciclagem...
            </div>
          ) : visibleRecords.length === 0 ? (
            <div className="empty-state">
              <Trash2 size={48} style={{ opacity: 0.2, marginBottom: "16px" }} />
              <p>Nenhum registo eliminado encontrado.</p>
            </div>
          ) : (
            <div className="table-scroll">
              <table className="table">
                <thead>
                  <tr>
                    <th style={{ width: "120px" }}>Tipo</th>
                    <th>Registo</th>
                    <th style={{ width: "180px" }}>Eliminado em</th>
                    <th className="actions-cell">Ações</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleRecords.map((item) => {
                    const key = `${item.entityType}:${item.id}`;
                    const isRestoring = restoringKey === key;
                    return (
                      <tr key={key}>
                        <td>
                          <span
                            className={`recycle-entity-badge badge-${item.entityType}`}
                          >
                            {ENTITY_LABELS[item.entityType]}
                          </span>
                        </td>
                        <td>
                          <div style={{ fontWeight: 600 }}>{item.title}</div>
                          <div
                            style={{
                              fontSize: "0.85rem",
                              color: "var(--text-muted)",
                            }}
                          >
                            {item.subtitle}
                          </div>
                          {item.deletedParents.length > 0 && (
                            <div className="recycle-parent-tag">
                              Requer restaurar: {formatParentList(item.deletedParents)}
                            </div>
                          )}
                        </td>
                        <td style={{ fontSize: "0.85rem", color: "var(--text-muted)" }}>
                          {formatDeletedAt(item.deletedAt)}
                        </td>
                        <td className="actions-cell">
                          <button
                            type="button"
                            className="btn-secondary"
                            disabled={restoringKey !== null}
                            onClick={() => executeRestore(item, false)}
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: "6px",
                              padding: "6px 12px",
                              fontSize: "0.85rem",
                            }}
                          >
                            <RotateCcw size={15} />
                            <span>{isRestoring ? "A restaurar..." : "Restaurar"}</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      <ConfirmModal
        isOpen={pendingParent !== null}
        onClose={() => setPendingParent(null)}
        onConfirm={handleConfirmParentRestore}
        title="Restaurar Registos Associados"
        message={
          pendingParent
            ? `Para restaurar "${pendingParent.record.title}", é também necessário restaurar ${formatParentList(pendingParent.parents)} (atualmente na reciclagem). Deseja restaurar todos em conjunto?`
            : ""
        }
        confirmText="Restaurar em Conjunto"
        cancelText="Cancelar"
        isDanger={false}
      />
    </div>
  );
}
