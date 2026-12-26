import { getDb, ServiceOperation } from "../db";
import { clientService } from "./clientService";
import { vehicleService } from "./vehicleService";
import { serviceOrderService } from "./serviceOrderService";
import {
  parseCsvContent,
  splitEscapedOperations,
  unsanitizeCsvCell,
} from "../utils/security";

function cleanCell(raw: string | undefined): string {
  return unsanitizeCsvCell((raw ?? "").trim());
}

export const importService = {
  async importClients(csv: string): Promise<{ imported: number; skipped: number }> {
    const rows = parseCsvContent(csv);
    if (rows.length <= 1) return { imported: 0, skipped: 0 };

    const headers = rows[0].map((h) => h.trim().toLowerCase());
    const nameIdx = headers.indexOf("nome");
    const phoneIdx = headers.indexOf("telefone");

    if (nameIdx === -1) throw new Error("Coluna 'Nome' não encontrada no CSV.");

    let imported = 0;
    let skipped = 0;

    for (let i = 1; i < rows.length; i++) {
      const row = rows[i];
      const name = cleanCell(row[nameIdx]);
      const phone = phoneIdx !== -1 ? cleanCell(row[phoneIdx]) || null : null;

      if (!name) {
        skipped++;
        continue;
      }

      try {
        await clientService.createClient(name, phone);
        imported++;
      } catch {
        skipped++;
      }
    }

    return { imported, skipped };
  },

  async importVehicles(csv: string): Promise<{ imported: number; skipped: number }> {
    const rows = parseCsvContent(csv);
    if (rows.length <= 1) return { imported: 0, skipped: 0 };

    const headers = rows[0].map((h) => h.trim().toLowerCase());
    const plateIdx = headers.indexOf("matrícula");
    const brandIdx = headers.indexOf("marca");
    const modelIdx = headers.indexOf("modelo");
    const yearIdx = headers.indexOf("ano");
    const clientIdx = headers.indexOf("cliente");

    if (plateIdx === -1 || clientIdx === -1) {
      throw new Error("Colunas obrigatórias ('Matrícula', 'Cliente') não encontradas.");
    }

    const db = await getDb();
    let imported = 0;
    let skipped = 0;

    for (let i = 1; i < rows.length; i++) {
      const row = rows[i];
      const plate = cleanCell(row[plateIdx]).toUpperCase();
      const clientName = cleanCell(row[clientIdx]);

      if (!plate || !clientName) {
        skipped++;
        continue;
      }

      try {
        const clients = await db.select<{ id: number }[]>(
          "SELECT id FROM clients WHERE name = ? AND deleted_at IS NULL",
          [clientName]
        );
        if (clients.length === 0) {
          skipped++;
          continue;
        }

        const clientId = clients[0].id;
        const brand = brandIdx !== -1 ? cleanCell(row[brandIdx]) || "Desconhecido" : "Desconhecido";
        const model = modelIdx !== -1 ? cleanCell(row[modelIdx]) || "Desconhecido" : "Desconhecido";
        const year = yearIdx !== -1 ? parseInt(cleanCell(row[yearIdx]), 10) || null : null;

        await vehicleService.createVehicle(clientId, plate, brand, model, year);
        imported++;
      } catch {
        skipped++;
      }
    }

    return { imported, skipped };
  },

  async importServices(csv: string): Promise<{ imported: number; skipped: number }> {
    const rows = parseCsvContent(csv);
    if (rows.length <= 1) return { imported: 0, skipped: 0 };

    const headers = rows[0].map((h) => h.trim().toLowerCase());
    const plateIdx = headers.indexOf("matrícula");
    const mileageIdx = headers.indexOf("quilometragem");
    const hoursIdx = headers.indexOf("horas");
    const rateIdx = headers.indexOf("preço/hora");
    const opsIdx = headers.indexOf("operações: preço");
    const obsIdx = headers.indexOf("observações");
    const dateIdx = headers.indexOf("data");

    if (plateIdx === -1) throw new Error("Coluna 'Matrícula' não encontrada.");

    const db = await getDb();
    let imported = 0;
    let skipped = 0;

    for (let i = 1; i < rows.length; i++) {
      const row = rows[i];
      const plate = cleanCell(row[plateIdx]).toUpperCase();

      if (!plate) {
        skipped++;
        continue;
      }

      try {
        const vehicles = await db.select<{ id: number }[]>(
          "SELECT id FROM vehicles WHERE plate = ? AND deleted_at IS NULL",
          [plate]
        );
        if (vehicles.length === 0) {
          skipped++;
          continue;
        }

        const vehicleId = vehicles[0].id;
        const mileage = mileageIdx !== -1 ? parseInt(cleanCell(row[mileageIdx]), 10) || 0 : 0;
        const hours = hoursIdx !== -1 ? parseFloat(cleanCell(row[hoursIdx])) || 0 : 0;
        const rate = rateIdx !== -1 ? parseFloat(cleanCell(row[rateIdx])) || 0 : 0;
        const observations = obsIdx !== -1 ? cleanCell(row[obsIdx]) || null : null;

        let date = new Date().toISOString();
        const rawDate = dateIdx !== -1 ? cleanCell(row[dateIdx]) : "";
        if (rawDate) {
          const dParts = rawDate.split(/[-/]/);
          if (dParts.length === 3) {
            date = new Date(`${dParts[2]}-${dParts[1]}-${dParts[0]}`).toISOString();
          }
        }

        const operations: ServiceOperation[] = [];
        const rawOps = opsIdx !== -1 ? cleanCell(row[opsIdx]) : "";
        if (rawOps) {
          splitEscapedOperations(rawOps).forEach((part) => {
            const lastColon = part.lastIndexOf(":");
            if (lastColon !== -1) {
              const desc = part.substring(0, lastColon).trim();
              const price = parseFloat(part.substring(lastColon + 1).replace(/[^\d.]/g, "")) || 0;
              if (desc) operations.push({ description: desc, price, hide_price_in_pdf: false });
            }
          });
        }

        await serviceOrderService.createServiceOrder(
          vehicleId,
          mileage,
          hours,
          rate,
          observations,
          false,
          operations,
          date
        );
        imported++;
      } catch {
        skipped++;
      }
    }

    return { imported, skipped };
  },

  async importExpenses(csv: string): Promise<{ imported: number; skipped: number }> {
    const rows = parseCsvContent(csv);
    if (rows.length <= 1) return { imported: 0, skipped: 0 };

    const headers = rows[0].map((h) => h.trim().toLowerCase());
    const dateIdx = headers.indexOf("data");
    const descIdx = headers.indexOf("descrição");
    const costIdx = headers.indexOf("custo");
    const receiptIdx = headers.indexOf("nº recibo");

    if (dateIdx === -1 || costIdx === -1) {
      throw new Error("Colunas obrigatórias ('Data', 'Custo') não encontradas no CSV.");
    }

    const db = await getDb();
    let imported = 0;
    let skipped = 0;

    for (let i = 1; i < rows.length; i++) {
      const row = rows[i];
      const rawDate = cleanCell(row[dateIdx]);
      const rawCost = cleanCell(row[costIdx]);
      const cost = parseFloat(rawCost.replace(",", "."));

      if (!rawDate || isNaN(cost) || cost < 0) {
        skipped++;
        continue;
      }

      let date = rawDate;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) {
        const parts = rawDate.split(/[-/]/);
        if (parts.length === 3) {
          date = `${parts[2]}-${parts[1].padStart(2, "0")}-${parts[0].padStart(2, "0")}`;
        } else {
          skipped++;
          continue;
        }
      }

      const description = descIdx !== -1 ? cleanCell(row[descIdx]) || null : null;
      const receiptNo = receiptIdx !== -1 ? cleanCell(row[receiptIdx]) || null : null;

      try {
        await db.execute(
          "INSERT INTO expenses (date, description, cost, receipt_no) VALUES (?, ?, ?, ?)",
          [date, description, cost, receiptNo]
        );
        imported++;
      } catch {
        skipped++;
      }
    }

    return { imported, skipped };
  },
};

