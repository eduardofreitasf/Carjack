import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { importService } from "../services/importService";
import { exportService } from "../services/exportService";
import { clientService } from "../services/clientService";
import { vehicleService } from "../services/vehicleService";
import { serviceOrderService } from "../services/serviceOrderService";
import { expenseService } from "../services/expenseService";
import { installTauriTestBackend, InMemoryTauriBackend } from "./sqliteHarness";

describe("importService and exportService", () => {
  let backend: InMemoryTauriBackend;

  beforeEach(() => {
    backend = installTauriTestBackend();
  });

  afterEach(() => {
    backend.close();
  });

  it("imports clients, vehicles, services (with escaped pipes), and expenses in order", async () => {
    const clientsCsv = [
      "Nome,Telefone",
      "João Silva,+351 912 345 678",
      "João Silva,+351 999 999 999", // duplicate skipped
      ",911000000", // missing name skipped
    ].join("\n");
    const cRes = await importService.importClients(clientsCsv);
    expect(cRes).toEqual({ imported: 1, skipped: 2 });

    const vehiclesCsv = [
      "Matrícula,Marca,Modelo,Ano,Cliente",
      "aa-12-bb,Volkswagen,Golf,2020,João Silva",
      "cc-34-dd,Ford,Focus,2019,Cliente Inexistente", // missing parent skipped
    ].join("\n");
    const vRes = await importService.importVehicles(vehiclesCsv);
    expect(vRes).toEqual({ imported: 1, skipped: 1 });

    const servicesCsv = [
      "Matrícula,Quilometragem,Horas,Preço/Hora,Operações: Preço,Observações,Data",
      'AA-12-BB,120000,2,40,"Óleo 5W30 \\| Sintético: 55.00 | Filtro: 15.00","\'=FormulaNote",20-12-2026',
      "ZZ-99-ZZ,10000,1,40,Revisão: 50.00,,20-12-2026", // missing vehicle skipped
    ].join("\n");
    const sRes = await importService.importServices(servicesCsv);
    expect(sRes).toEqual({ imported: 1, skipped: 1 });

    const [order] = await serviceOrderService.getServiceOrders();
    const details = await serviceOrderService.getServiceOrderById(order.id);
    expect(details?.observations).toBe("=FormulaNote");
    expect(details?.operations?.map((o) => o.description)).toEqual([
      "Óleo 5W30 | Sintético",
      "Filtro",
    ]);
    expect(details?.total_price).toBeCloseTo(150, 2);

    const expensesCsv = [
      "Data,Descrição,Custo,Nº Recibo",
      "2026-12-05,Renda,\"750,50\",RND-12",
      "10/12/2026,Óleo,120.00,FAT-99",
      "invalid-date,Bad,-5,",
    ].join("\n");
    const eRes = await importService.importExpenses(expensesCsv);
    expect(eRes).toEqual({ imported: 2, skipped: 1 });
    expect(await expenseService.getExpenses()).toHaveLength(2);
  });

  it("exports sanitized CSVs preserving +351 phone numbers and escaping formulas/pipes", async () => {
    await clientService.createClient("=EvilCorp", "+351 912 345 678");
    const [client] = await clientService.getClients();
    await vehicleService.createVehicle(client.id, "AA-24-XX", "BMW", "320d", 2021);
    const [vehicle] = await vehicleService.getVehicles();
    await serviceOrderService.createServiceOrder(
      vehicle.id,
      50000,
      1,
      40,
      "@SUM(A1)",
      false,
      [{ description: "Óleo | Sintético", price: 50, hide_price_in_pdf: false }],
      "2026-12-25",
      false
    );

    const capturedCsv: Record<string, string> = {};
    const origBlob = globalThis.Blob;
    const origUrl = globalThis.URL;
    const origDoc = (globalThis as { document?: unknown }).document;

    let lastBlobText = "";
    class MockBlob extends origBlob {
      constructor(parts: BlobPart[], opts?: BlobPropertyBag) {
        super(parts, opts);
        lastBlobText = parts.map((p) => String(p)).join("");
      }
    }
    globalThis.Blob = MockBlob as unknown as typeof Blob;
    Object.defineProperty(globalThis, "URL", {
      value: {
        createObjectURL: () => "blob:mock",
        revokeObjectURL: () => {},
      },
      configurable: true,
    });
    (globalThis as { document?: unknown }).document = {
      createElement: () => ({
        href: "",
        download: "",
        click() {
          capturedCsv[this.download] = lastBlobText;
        },
      }),
    };

    try {
      await exportService.exportClients();
      await exportService.exportServices();
    } finally {
      globalThis.Blob = origBlob;
      Object.defineProperty(globalThis, "URL", { value: origUrl, configurable: true });
      (globalThis as { document?: unknown }).document = origDoc;
    }

    const clientsFile = Object.keys(capturedCsv).find((k) => k.startsWith("clientes_"))!;
    expect(capturedCsv[clientsFile]).toContain("'=EvilCorp");
    expect(capturedCsv[clientsFile]).toContain("+351 912 345 678");

    const servicesFile = Object.keys(capturedCsv).find((k) => k.startsWith("servicos_"))!;
    expect(capturedCsv[servicesFile]).toContain("Óleo \\| Sintético: 50.00");
    expect(capturedCsv[servicesFile]).toContain("'@SUM(A1)");
  });
});
