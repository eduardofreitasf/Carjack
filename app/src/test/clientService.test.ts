import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { clientService } from "../services/clientService";
import { installTauriTestBackend, InMemoryTauriBackend } from "./sqliteHarness";

describe("clientService", () => {
  let backend: InMemoryTauriBackend;

  beforeEach(() => {
    backend = installTauriTestBackend();
  });

  afterEach(() => {
    backend.close();
  });

  it("creates, reads, updates, and trims clients", async () => {
    await clientService.createClient("  João Silva  ", " +351 912 345 678 ");
    const clients = await clientService.getClients();
    expect(clients).toHaveLength(1);
    expect(clients[0].name).toBe("João Silva");
    expect(clients[0].phone).toBe("+351 912 345 678");

    await clientService.updateClient(clients[0].id, "João Carlos Silva", null);
    const updated = await clientService.getClientById(clients[0].id);
    expect(updated?.name).toBe("João Carlos Silva");
    expect(updated?.phone).toBeNull();
  });

  it("enforces unique active names and allows reuse after soft delete", async () => {
    await clientService.createClient("Maria Ferreira", "963210987");
    await expect(
      clientService.createClient("Maria Ferreira", "911111111")
    ).rejects.toThrow("A client with this name already exists.");

    const [created] = await clientService.getClients();
    await clientService.deleteClient(created.id);

    // Soft-deleted client is hidden from active listing and getClientById
    expect(await clientService.getClients()).toHaveLength(0);
    expect(await clientService.getClientById(created.id)).toBeNull();

    // Row still exists in SQLite with deleted_at set
    const raw = backend.db
      .prepare("SELECT deleted_at FROM clients WHERE id = ?")
      .get(created.id) as { deleted_at: string | null };
    expect(raw.deleted_at).not.toBeNull();

    // Name can be registered again among active clients
    await clientService.createClient("Maria Ferreira", "922222222");
    const active = await clientService.getClients();
    expect(active).toHaveLength(1);
    expect(active[0].phone).toBe("922222222");
  });

  it("treats SQL LIKE wildcards literally in client search", async () => {
    await clientService.createClient("Auto 100% Top", null);
    await clientService.createClient("Auto 1000 Top", null);

    const results = await clientService.getClients("100%");
    expect(results.map((c) => c.name)).toEqual(["Auto 100% Top"]);
  });
});
