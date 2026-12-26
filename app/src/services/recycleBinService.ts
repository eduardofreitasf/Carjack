import { getDb } from "../db";
import { useClientStore } from "../store/useClientStore";
import { useServiceOrderStore } from "../store/useServiceOrderStore";
import { useVehicleStore } from "../store/useVehicleStore";

export type RecycleEntityType =
  | "client"
  | "vehicle"
  | "service_order"
  | "expense";

export interface DeletedParentRef {
  entityType: "client" | "vehicle";
  id: number;
  label: string;
}

export interface DeletedRecord {
  entityType: RecycleEntityType;
  id: number;
  title: string;
  subtitle: string;
  deletedAt: string;
  deletedParents: DeletedParentRef[];
}

export interface RestoreOutcome {
  restored: boolean;
  needsParentRestore?: boolean;
  deletedParents?: DeletedParentRef[];
  restoredCount: number;
}

interface DeletedClientRow {
  id: number;
  name: string;
  phone: string | null;
  deleted_at: string;
}

interface DeletedVehicleRow {
  id: number;
  client_id: number;
  plate: string;
  brand: string;
  model: string;
  year: number | null;
  deleted_at: string;
  client_name: string | null;
  client_deleted_at: string | null;
}

interface DeletedServiceOrderRow {
  id: number;
  vehicle_id: number;
  total_price: number;
  is_draft: number;
  created_at: string;
  deleted_at: string;
  vehicle_plate: string | null;
  vehicle_brand: string | null;
  vehicle_model: string | null;
  vehicle_deleted_at: string | null;
  client_id: number | null;
  client_name: string | null;
  client_deleted_at: string | null;
}

interface DeletedExpenseRow {
  id: number;
  date: string;
  description: string | null;
  cost: number;
  receipt_no: string | null;
  deleted_at: string;
}

async function fetchDeletedClients(): Promise<DeletedRecord[]> {
  const db = await getDb();
  const rows = await db.select<DeletedClientRow[]>(
    "SELECT id, name, phone, deleted_at FROM clients WHERE deleted_at IS NOT NULL"
  );
  return rows.map((row) => ({
    entityType: "client",
    id: row.id,
    title: row.name,
    subtitle: row.phone ? `Telefone: ${row.phone}` : "Sem telefone",
    deletedAt: row.deleted_at,
    deletedParents: [],
  }));
}

async function fetchDeletedVehicles(): Promise<DeletedRecord[]> {
  const db = await getDb();
  const rows = await db.select<DeletedVehicleRow[]>(
    `SELECT v.id, v.client_id, v.plate, v.brand, v.model, v.year, v.deleted_at,
            c.name as client_name, c.deleted_at as client_deleted_at
     FROM vehicles v
     LEFT JOIN clients c ON v.client_id = c.id
     WHERE v.deleted_at IS NOT NULL`
  );
  return rows.map((row) => {
    const deletedParents: DeletedParentRef[] = [];
    if (row.client_deleted_at) {
      deletedParents.push({
        entityType: "client",
        id: row.client_id,
        label: row.client_name ?? `Cliente #${row.client_id}`,
      });
    }
    const yearPart = row.year ? ` (${row.year})` : "";
    const ownerPart = row.client_name ? ` • ${row.client_name}` : "";
    return {
      entityType: "vehicle",
      id: row.id,
      title: row.plate,
      subtitle: `${row.brand} ${row.model}${yearPart}${ownerPart}`,
      deletedAt: row.deleted_at,
      deletedParents,
    };
  });
}

async function fetchDeletedServiceOrders(): Promise<DeletedRecord[]> {
  const db = await getDb();
  const rows = await db.select<DeletedServiceOrderRow[]>(
    `SELECT so.id, so.vehicle_id, so.total_price, so.is_draft, so.created_at, so.deleted_at,
            v.plate as vehicle_plate, v.brand as vehicle_brand, v.model as vehicle_model,
            v.deleted_at as vehicle_deleted_at,
            c.id as client_id, c.name as client_name, c.deleted_at as client_deleted_at
     FROM service_orders so
     LEFT JOIN vehicles v ON so.vehicle_id = v.id
     LEFT JOIN clients c ON v.client_id = c.id
     WHERE so.deleted_at IS NOT NULL`
  );
  return rows.map((row) => {
    const deletedParents: DeletedParentRef[] = [];
    if (row.client_deleted_at && row.client_id !== null) {
      deletedParents.push({
        entityType: "client",
        id: row.client_id,
        label: row.client_name ?? `Cliente #${row.client_id}`,
      });
    }
    if (row.vehicle_deleted_at) {
      deletedParents.push({
        entityType: "vehicle",
        id: row.vehicle_id,
        label: row.vehicle_plate ?? `Veículo #${row.vehicle_id}`,
      });
    }
    const kind = row.is_draft === 1 ? "Rascunho" : "Ordem";
    const plate = row.vehicle_plate ?? `Veículo #${row.vehicle_id}`;
    const owner = row.client_name ? ` • ${row.client_name}` : "";
    return {
      entityType: "service_order",
      id: row.id,
      title: `${kind} #${row.id} — ${plate}`,
      subtitle: `${row.total_price.toFixed(2)}€${owner}`,
      deletedAt: row.deleted_at,
      deletedParents,
    };
  });
}

async function fetchDeletedExpenses(): Promise<DeletedRecord[]> {
  const db = await getDb();
  const rows = await db.select<DeletedExpenseRow[]>(
    "SELECT id, date, description, cost, receipt_no, deleted_at FROM expenses WHERE deleted_at IS NOT NULL"
  );
  return rows.map((row) => {
    const receipt = row.receipt_no ? ` • Recibo ${row.receipt_no}` : "";
    return {
      entityType: "expense",
      id: row.id,
      title: row.description || `Despesa de ${row.date}`,
      subtitle: `${row.cost.toFixed(2)}€ • ${row.date}${receipt}`,
      deletedAt: row.deleted_at,
      deletedParents: [],
    };
  });
}

async function assertClientNameAvailable(
  clientId: number,
  name: string
): Promise<void> {
  const db = await getDb();
  const normalized = name.trim();
  const conflicts = await db.select<{ id: number }[]>(
    "SELECT id FROM clients WHERE name = ? AND id != ? AND deleted_at IS NULL",
    [normalized, clientId]
  );
  if (conflicts.length > 0) {
    throw new Error(
      `Não foi possível restaurar: já existe um cliente ativo com o nome "${normalized}".`
    );
  }
}

async function assertVehiclePlateAvailable(
  vehicleId: number,
  plate: string
): Promise<void> {
  const db = await getDb();
  const normalized = plate.trim().toUpperCase();
  const conflicts = await db.select<{ id: number }[]>(
    "SELECT id FROM vehicles WHERE plate = ? AND id != ? AND deleted_at IS NULL",
    [normalized, vehicleId]
  );
  if (conflicts.length > 0) {
    throw new Error(
      `Não foi possível restaurar: já existe um veículo ativo com a matrícula "${normalized}".`
    );
  }
}

async function restoreClient(id: number): Promise<RestoreOutcome> {
  const db = await getDb();
  const rows = await db.select<DeletedClientRow[]>(
    "SELECT id, name, phone, deleted_at FROM clients WHERE id = ? AND deleted_at IS NOT NULL",
    [id]
  );
  if (rows.length === 0) {
    throw new Error("Cliente eliminado não encontrado.");
  }
  await assertClientNameAvailable(rows[0].id, rows[0].name);
  await db.execute("UPDATE clients SET deleted_at = NULL WHERE id = ?", [id]);
  return { restored: true, restoredCount: 1 };
}

async function restoreVehicle(
  id: number,
  includeParents: boolean
): Promise<RestoreOutcome> {
  const db = await getDb();
  const rows = await db.select<DeletedVehicleRow[]>(
    `SELECT v.id, v.client_id, v.plate, v.brand, v.model, v.year, v.deleted_at,
            c.name as client_name, c.deleted_at as client_deleted_at
     FROM vehicles v
     LEFT JOIN clients c ON v.client_id = c.id
     WHERE v.id = ? AND v.deleted_at IS NOT NULL`,
    [id]
  );
  if (rows.length === 0) {
    throw new Error("Veículo eliminado não encontrado.");
  }

  const row = rows[0];
  await assertVehiclePlateAvailable(row.id, row.plate);

  const deletedParents: DeletedParentRef[] = [];
  if (row.client_deleted_at) {
    deletedParents.push({
      entityType: "client",
      id: row.client_id,
      label: row.client_name ?? `Cliente #${row.client_id}`,
    });
  }

  if (deletedParents.length > 0 && !includeParents) {
    return {
      restored: false,
      needsParentRestore: true,
      deletedParents,
      restoredCount: 0,
    };
  }

  if (row.client_deleted_at && row.client_name) {
    await assertClientNameAvailable(row.client_id, row.client_name);
    await db.execute("UPDATE clients SET deleted_at = NULL WHERE id = ?", [
      row.client_id,
    ]);
  }

  await db.execute("UPDATE vehicles SET deleted_at = NULL WHERE id = ?", [id]);
  return {
    restored: true,
    restoredCount: 1 + (row.client_deleted_at ? 1 : 0),
  };
}

async function restoreServiceOrder(
  id: number,
  includeParents: boolean
): Promise<RestoreOutcome> {
  const db = await getDb();
  const rows = await db.select<DeletedServiceOrderRow[]>(
    `SELECT so.id, so.vehicle_id, so.total_price, so.is_draft, so.created_at, so.deleted_at,
            v.plate as vehicle_plate, v.brand as vehicle_brand, v.model as vehicle_model,
            v.deleted_at as vehicle_deleted_at,
            c.id as client_id, c.name as client_name, c.deleted_at as client_deleted_at
     FROM service_orders so
     LEFT JOIN vehicles v ON so.vehicle_id = v.id
     LEFT JOIN clients c ON v.client_id = c.id
     WHERE so.id = ? AND so.deleted_at IS NOT NULL`,
    [id]
  );
  if (rows.length === 0) {
    throw new Error("Ordem de serviço eliminada não encontrada.");
  }

  const row = rows[0];
  const deletedParents: DeletedParentRef[] = [];
  if (row.client_deleted_at && row.client_id !== null) {
    deletedParents.push({
      entityType: "client",
      id: row.client_id,
      label: row.client_name ?? `Cliente #${row.client_id}`,
    });
  }
  if (row.vehicle_deleted_at) {
    deletedParents.push({
      entityType: "vehicle",
      id: row.vehicle_id,
      label: row.vehicle_plate ?? `Veículo #${row.vehicle_id}`,
    });
  }

  if (deletedParents.length > 0 && !includeParents) {
    return {
      restored: false,
      needsParentRestore: true,
      deletedParents,
      restoredCount: 0,
    };
  }

  // Validate every parent uniqueness rule before mutating any row
  if (row.client_deleted_at && row.client_id !== null && row.client_name) {
    await assertClientNameAvailable(row.client_id, row.client_name);
  }
  if (row.vehicle_deleted_at && row.vehicle_plate) {
    await assertVehiclePlateAvailable(row.vehicle_id, row.vehicle_plate);
  }

  let restoredCount = 1;
  if (row.client_deleted_at && row.client_id !== null) {
    await db.execute("UPDATE clients SET deleted_at = NULL WHERE id = ?", [
      row.client_id,
    ]);
    restoredCount += 1;
  }
  if (row.vehicle_deleted_at) {
    await db.execute("UPDATE vehicles SET deleted_at = NULL WHERE id = ?", [
      row.vehicle_id,
    ]);
    restoredCount += 1;
  }

  await db.execute("UPDATE service_orders SET deleted_at = NULL WHERE id = ?", [
    id,
  ]);
  return { restored: true, restoredCount };
}

async function restoreExpense(id: number): Promise<RestoreOutcome> {
  const db = await getDb();
  const rows = await db.select<{ id: number }[]>(
    "SELECT id FROM expenses WHERE id = ? AND deleted_at IS NOT NULL",
    [id]
  );
  if (rows.length === 0) {
    throw new Error("Despesa eliminada não encontrada.");
  }
  await db.execute("UPDATE expenses SET deleted_at = NULL WHERE id = ?", [id]);
  return { restored: true, restoredCount: 1 };
}

async function refreshActiveStores(): Promise<void> {
  await Promise.all([
    useClientStore.getState().fetchClients(),
    useVehicleStore.getState().fetchVehicles(),
    useServiceOrderStore.getState().fetchServiceOrders(),
  ]);
}

export const recycleBinService = {
  async getDeletedRecords(
    filter: RecycleEntityType | "all" = "all",
    search: string = ""
  ): Promise<DeletedRecord[]> {
    const [clients, vehicles, orders, expenses] = await Promise.all([
      filter === "all" || filter === "client" ? fetchDeletedClients() : [],
      filter === "all" || filter === "vehicle" ? fetchDeletedVehicles() : [],
      filter === "all" || filter === "service_order"
        ? fetchDeletedServiceOrders()
        : [],
      filter === "all" || filter === "expense" ? fetchDeletedExpenses() : [],
    ]);

    const combined = [...clients, ...vehicles, ...orders, ...expenses].sort(
      (a, b) => b.deletedAt.localeCompare(a.deletedAt)
    );

    const query = search.trim().toLowerCase();
    if (!query) return combined;

    return combined.filter(
      (item) =>
        item.title.toLowerCase().includes(query) ||
        item.subtitle.toLowerCase().includes(query)
    );
  },

  async restoreRecord(
    entityType: RecycleEntityType,
    id: number,
    includeParents: boolean = false
  ): Promise<RestoreOutcome> {
    let outcome: RestoreOutcome;
    if (entityType === "client") {
      outcome = await restoreClient(id);
    } else if (entityType === "vehicle") {
      outcome = await restoreVehicle(id, includeParents);
    } else if (entityType === "service_order") {
      outcome = await restoreServiceOrder(id, includeParents);
    } else {
      outcome = await restoreExpense(id);
    }

    if (outcome.restored) {
      await refreshActiveStores();
    }
    return outcome;
  },
};
