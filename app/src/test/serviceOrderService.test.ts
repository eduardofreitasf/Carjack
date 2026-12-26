import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { clientService } from "../services/clientService";
import { vehicleService } from "../services/vehicleService";
import { serviceOrderService } from "../services/serviceOrderService";
import { installTauriTestBackend, InMemoryTauriBackend } from "./sqliteHarness";

describe("serviceOrderService", () => {
  let backend: InMemoryTauriBackend;
  let clientId: number;
  let vehicleId: number;

  beforeEach(async () => {
    backend = installTauriTestBackend();
    await clientService.createClient("Ana Rodrigues", "916789012");
    const [client] = await clientService.getClients();
    clientId = client.id;
    await vehicleService.createVehicle(clientId, "EE-56-FF", "BMW", "320d", 2019);
    const [vehicle] = await vehicleService.getVehicles();
    vehicleId = vehicle.id;
  });

  afterEach(() => {
    backend.close();
  });

  it("calculates and persists invariant total_price at creation time", async () => {
    await serviceOrderService.createServiceOrder(
      vehicleId,
      145000,
      2.5,
      40,
      "Revisão anual",
      false,
      [
        { description: "Óleo 5W30", price: 55, hide_price_in_pdf: false },
        { description: "Filtro óleo", price: 15, hide_price_in_pdf: true },
      ],
      "2026-12-20",
      false
    );

    const orders = await serviceOrderService.getServiceOrders("", "DESC", false);
    expect(orders).toHaveLength(1);
    expect(orders[0].total_price).toBeCloseTo(170, 2);

    // Mutating an operation price directly in DB does NOT alter stored total_price on read
    backend.db
      .prepare("UPDATE service_operations SET price = 999 WHERE service_order_id = ?")
      .run(orders[0].id);

    const fetched = await serviceOrderService.getServiceOrderById(orders[0].id);
    expect(fetched?.total_price).toBeCloseTo(170, 2);
    expect(fetched?.operations).toHaveLength(2);
  });

  it("separates drafts from finalized orders and supports draft editing/finalization", async () => {
    await serviceOrderService.createServiceOrder(
      vehicleId,
      150000,
      1,
      35,
      "Rascunho inicial",
      false,
      [{ description: "Diagnóstico", price: 30, hide_price_in_pdf: false }],
      "2026-12-22",
      true
    );

    expect(await serviceOrderService.getServiceOrders("", "DESC", false)).toHaveLength(0);
    const drafts = await serviceOrderService.getServiceOrders("", "DESC", true);
    expect(drafts).toHaveLength(1);
    expect(drafts[0].total_price).toBeCloseTo(65, 2);

    // Edit & finalize draft
    await serviceOrderService.updateServiceOrder(
      drafts[0].id,
      vehicleId,
      150200,
      2,
      40,
      "Finalizado",
      true,
      [
        { description: "Diagnóstico", price: 30, hide_price_in_pdf: false },
        { description: "Sensor DPF", price: 90, hide_price_in_pdf: true },
      ],
      "2026-12-23",
      false
    );

    expect(await serviceOrderService.getServiceOrders("", "DESC", true)).toHaveLength(0);
    const finalized = await serviceOrderService.getServiceOrders("", "DESC", false);
    expect(finalized).toHaveLength(1);
    expect(finalized[0].total_price).toBeCloseTo(200, 2);
    expect(Boolean(finalized[0].hide_labor_in_pdf)).toBe(true);
  });

  it("toggles per-operation and labor PDF visibility and soft-deletes orders", async () => {
    await serviceOrderService.createServiceOrder(
      vehicleId,
      155000,
      1,
      40,
      null,
      false,
      [{ description: "Pastilhas", price: 80, hide_price_in_pdf: false }],
      "2026-12-24",
      false
    );

    const [order] = await serviceOrderService.getServiceOrders();
    const details = await serviceOrderService.getServiceOrderById(order.id);
    const opId = details!.operations![0].id!;

    await serviceOrderService.updateLaborVisibility(order.id, true);
    await serviceOrderService.updateOperationVisibility(opId, true);

    const refreshed = await serviceOrderService.getServiceOrderById(order.id);
    expect(Boolean(refreshed?.hide_labor_in_pdf)).toBe(true);
    expect(Boolean(refreshed?.operations?.[0].hide_price_in_pdf)).toBe(true);

    await serviceOrderService.deleteServiceOrder(order.id);
    expect(await serviceOrderService.getServiceOrders()).toHaveLength(0);
    expect(await serviceOrderService.getVehicleHistory(vehicleId)).toHaveLength(0);
    expect(await serviceOrderService.getClientHistory(clientId)).toHaveLength(0);
  });

  it("rejects invalid runtime sortOrder values", async () => {
    await expect(
      serviceOrderService.getServiceOrders("", "DESC; DROP TABLE service_orders" as "DESC")
    ).rejects.toThrow("Invalid sort order");
  });
});
