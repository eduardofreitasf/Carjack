import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { clientService } from "../services/clientService";
import { vehicleService } from "../services/vehicleService";
import { serviceOrderService } from "../services/serviceOrderService";
import { expenseService } from "../services/expenseService";
import { dashboardService } from "../services/dashboardService";
import { installTauriTestBackend, InMemoryTauriBackend } from "./sqliteHarness";

describe("expenseService and dashboardService", () => {
  let backend: InMemoryTauriBackend;

  beforeEach(() => {
    backend = installTauriTestBackend();
  });

  afterEach(() => {
    backend.close();
  });

  it("creates, filters, sorts, and soft-deletes expenses", async () => {
    await expenseService.createExpense({
      date: "2026-12-01",
      description: "Renda oficina",
      cost: 700,
      receipt_no: "RND-202612",
    });
    await expenseService.createExpense({
      date: "2026-12-10",
      description: "Desconto 100% filtro",
      cost: 45.5,
      receipt_no: "FAT-001",
    });

    const byCostAsc = await expenseService.getExpenses({
      sortBy: "cost",
      sortOrder: "ASC",
    });
    expect(byCostAsc.map((e) => e.cost)).toEqual([45.5, 700]);

    const filtered = await expenseService.getExpenses({
      search: "100%",
      costMin: 40,
      costMax: 50,
    });
    expect(filtered).toHaveLength(1);
    expect(filtered[0].receipt_no).toBe("FAT-001");

    await expenseService.deleteExpense(byCostAsc[0].id!);
    expect(await expenseService.getExpenses()).toHaveLength(1);
  });

  it("computes annual and monthly expense analytics", async () => {
    await expenseService.createExpense({
      date: "2026-12-02",
      description: "Renda",
      cost: 600,
      receipt_no: "R-1",
    });
    await expenseService.createExpense({
      date: "2026-12-15",
      description: "Óleo 60L",
      cost: 250,
      receipt_no: "R-2",
    });

    const annual = await expenseService.getAnalytics(2026);
    expect(annual.totalExpenses).toBeCloseTo(850, 2);
    expect(annual.expenseCount).toBe(2);
    expect(annual.monthlyTrend).toHaveLength(12);
    expect(annual.monthlyTrend[11].despesas).toBeCloseTo(850, 2);

    const monthly = await expenseService.getMonthAnalytics(2026, 12);
    expect(monthly.totalExpenses).toBeCloseTo(850, 2);
    expect(monthly.topExpense?.description).toBe("Renda");
    expect(monthly.dailyBreakdown).toHaveLength(31);
  });

  it("excludes drafts and soft-deleted entities from dashboardService.getStats()", async () => {
    await clientService.createClient("Pedro Costa", "968456321");
    await clientService.createClient("Cliente Removido", null);
    const clients = await clientService.getClients();
    const activeClient = clients.find((c) => c.name === "Pedro Costa")!;
    const removedClient = clients.find((c) => c.name === "Cliente Removido")!;
    await clientService.deleteClient(removedClient.id);

    await vehicleService.createVehicle(activeClient.id, "GG-78-HH", "Peugeot", "308", 2020);
    const [vehicle] = await vehicleService.getVehicles();

    // One finalized order (150€) and one draft order (999€)
    await serviceOrderService.createServiceOrder(
      vehicle.id,
      80000,
      2,
      40,
      "Final",
      false,
      [{ description: "Revisão", price: 70, hide_price_in_pdf: false }],
      "2026-12-18",
      false
    );
    await serviceOrderService.createServiceOrder(
      vehicle.id,
      80100,
      10,
      50,
      "Draft",
      false,
      [{ description: "Motor", price: 499, hide_price_in_pdf: false }],
      "2026-12-19",
      true
    );

    const stats = await dashboardService.getStats();
    expect(stats.clientsCount).toBe(1);
    expect(stats.vehiclesCount).toBe(1);
    expect(stats.servicesCount).toBe(1);
    expect(stats.totalRevenue).toBeCloseTo(150, 2);
    expect(stats.averageTicket).toBeCloseTo(150, 2);
    expect(stats.brandsData).toEqual([{ brand: "Peugeot", count: 1 }]);
    expect(stats.topClients).toEqual([{ name: "Pedro Costa", count: 1 }]);
  });
});
