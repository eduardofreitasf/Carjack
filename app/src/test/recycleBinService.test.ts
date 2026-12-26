import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { clientService } from "../services/clientService";
import { vehicleService } from "../services/vehicleService";
import { serviceOrderService } from "../services/serviceOrderService";
import { expenseService } from "../services/expenseService";
import { dashboardService } from "../services/dashboardService";
import { recycleBinService } from "../services/recycleBinService";
import { installTauriTestBackend, InMemoryTauriBackend } from "./sqliteHarness";

describe("recycleBinService", () => {
  let backend: InMemoryTauriBackend;

  beforeEach(() => {
    backend = installTauriTestBackend();
  });

  afterEach(() => {
    backend.close();
  });

  it("lists, filters, and restores soft-deleted entities across all 4 tables", async () => {
    await clientService.createClient("Luís Pereira", "910111222");
    const [client] = await clientService.getClients();
    await vehicleService.createVehicle(client.id, "AA-10-BB", "Seat", "Ibiza", 2019);
    const [vehicle] = await vehicleService.getVehicles();
    await serviceOrderService.createServiceOrder(
      vehicle.id,
      95000,
      2,
      35,
      "Revisão anual",
      false,
      [{ description: "Filtro", price: 30, hide_price_in_pdf: false }],
      "2026-12-10",
      false
    );
    const [order] = await serviceOrderService.getServiceOrders("", "DESC", false);
    await expenseService.createExpense({
      date: "2026-12-11",
      description: "Eletricidade",
      cost: 120,
      receipt_no: "EL-01",
    });
    const [expense] = await expenseService.getExpenses();

    // Soft-delete only the service order and expense first
    await serviceOrderService.deleteServiceOrder(order.id);
    await expenseService.deleteExpense(expense.id!);

    const allDeleted = await recycleBinService.getDeletedRecords();
    expect(allDeleted).toHaveLength(2);
    expect(allDeleted.map((r) => r.entityType).sort()).toEqual([
      "expense",
      "service_order",
    ]);

    const onlyExpenses = await recycleBinService.getDeletedRecords("expense", "Eletricidade");
    expect(onlyExpenses).toHaveLength(1);

    // Restore both and confirm active views & dashboard stats reflect them
    const orderRes = await recycleBinService.restoreRecord("service_order", order.id);
    expect(orderRes).toEqual({ restored: true, restoredCount: 1 });
    const expRes = await recycleBinService.restoreRecord("expense", expense.id!);
    expect(expRes).toEqual({ restored: true, restoredCount: 1 });

    expect(await recycleBinService.getDeletedRecords()).toHaveLength(0);
    expect(await expenseService.getExpenses()).toHaveLength(1);
    const stats = await dashboardService.getStats();
    expect(stats.servicesCount).toBe(1);
    expect(stats.totalRevenue).toBeCloseTo(100, 2);
  });

  it("rejects client and vehicle restores when active uniqueness conflicts exist", async () => {
    await clientService.createClient("Duarte Gomes", "911111111");
    const [oldClient] = await clientService.getClients();
    await vehicleService.createVehicle(oldClient.id, "BB-22-CC", "BMW", "320d", 2018);
    const [oldVehicle] = await vehicleService.getVehicles();

    await vehicleService.deleteVehicle(oldVehicle.id);
    await clientService.deleteClient(oldClient.id);

    // Create new active client with same name and new active vehicle with same plate
    await clientService.createClient("Duarte Gomes", "922222222");
    const [activeClient] = await clientService.getClients();
    await vehicleService.createVehicle(activeClient.id, "bb-22-cc", "Audi", "A4", 2022);

    await expect(
      recycleBinService.restoreRecord("client", oldClient.id)
    ).rejects.toThrow('já existe um cliente ativo com o nome "Duarte Gomes"');

    await expect(
      recycleBinService.restoreRecord("vehicle", oldVehicle.id, true)
    ).rejects.toThrow('já existe um veículo ativo com a matrícula "BB-22-CC"');

    // Both old records remain soft-deleted
    const remaining = await recycleBinService.getDeletedRecords();
    expect(remaining).toHaveLength(2);
  });

  it("prompts for deleted parents and restores the full chain when includeParents is true", async () => {
    await clientService.createClient("Carla Dias", "933444555");
    const [client] = await clientService.getClients();
    await vehicleService.createVehicle(client.id, "CC-33-DD", "Ford", "Fiesta", 2020);
    const [vehicle] = await vehicleService.getVehicles();
    await serviceOrderService.createServiceOrder(
      vehicle.id,
      60000,
      1,
      40,
      "Travões",
      false,
      [],
      "2026-12-15",
      false
    );
    const [order] = await serviceOrderService.getServiceOrders("", "DESC", false);

    // Soft-delete child and both parents
    await serviceOrderService.deleteServiceOrder(order.id);
    await vehicleService.deleteVehicle(vehicle.id);
    await clientService.deleteClient(client.id);

    // Without includeParents: returns needsParentRestore listing client and vehicle
    const prompt = await recycleBinService.restoreRecord("service_order", order.id, false);
    expect(prompt.restored).toBe(false);
    expect(prompt.needsParentRestore).toBe(true);
    expect(prompt.deletedParents?.map((p) => p.entityType)).toEqual([
      "client",
      "vehicle",
    ]);

    // With includeParents: restores client, vehicle, and service order together
    const chained = await recycleBinService.restoreRecord("service_order", order.id, true);
    expect(chained).toEqual({ restored: true, restoredCount: 3 });

    expect(await clientService.getClients()).toHaveLength(1);
    expect(await vehicleService.getVehicles()).toHaveLength(1);
    expect(await serviceOrderService.getServiceOrders("", "DESC", false)).toHaveLength(1);
  });

  it("aborts chained parent restore without partial mutations if a deleted parent conflicts", async () => {
    await clientService.createClient("Nuno Silva", "912000111");
    const [oldClient] = await clientService.getClients();
    await vehicleService.createVehicle(oldClient.id, "EE-55-FF", "Opel", "Corsa", 2017);
    const [oldVehicle] = await vehicleService.getVehicles();
    await serviceOrderService.createServiceOrder(
      oldVehicle.id,
      110000,
      1,
      30,
      "Bateria",
      false,
      [],
      "2026-12-16",
      false
    );
    const [oldOrder] = await serviceOrderService.getServiceOrders("", "DESC", false);

    await serviceOrderService.deleteServiceOrder(oldOrder.id);
    await vehicleService.deleteVehicle(oldVehicle.id);
    await clientService.deleteClient(oldClient.id);

    // Re-register an active client with the same name -> blocks parent restore
    await clientService.createClient("Nuno Silva", "966000111");

    await expect(
      recycleBinService.restoreRecord("service_order", oldOrder.id, true)
    ).rejects.toThrow('já existe um cliente ativo com o nome "Nuno Silva"');

    // Neither old vehicle nor old service order was partially restored
    expect(await vehicleService.getVehicles()).toHaveLength(0);
    expect(await serviceOrderService.getServiceOrders("", "DESC", false)).toHaveLength(0);
  });
});
