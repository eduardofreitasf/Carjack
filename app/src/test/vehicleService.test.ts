import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { clientService } from "../services/clientService";
import { vehicleService } from "../services/vehicleService";
import { installTauriTestBackend, InMemoryTauriBackend } from "./sqliteHarness";

describe("vehicleService", () => {
  let backend: InMemoryTauriBackend;
  let clientId: number;

  beforeEach(async () => {
    backend = installTauriTestBackend();
    await clientService.createClient("Carlos Mendes", "935678901");
    const [client] = await clientService.getClients();
    clientId = client.id;
  });

  afterEach(() => {
    backend.close();
  });

  it("normalizes license plates to trimmed uppercase and links owner", async () => {
    await vehicleService.createVehicle(clientId, " aa-24-xx ", " Volkswagen ", " Golf ", 2020);
    const vehicles = await vehicleService.getVehicles();
    expect(vehicles).toHaveLength(1);
    expect(vehicles[0].plate).toBe("AA-24-XX");
    expect(vehicles[0].brand).toBe("Volkswagen");
    expect(vehicles[0].model).toBe("Golf");
    expect(vehicles[0].client_name).toBe("Carlos Mendes");
  });

  it("rejects duplicate active plates case-insensitively and allows reuse after soft delete", async () => {
    await vehicleService.createVehicle(clientId, "cc-34-dd", "Renault", "Clio", 2021);
    await expect(
      vehicleService.createVehicle(clientId, "CC-34-DD", "Renault", "Megane", 2022)
    ).rejects.toThrow("A vehicle with this license plate already exists.");

    const [veh] = await vehicleService.getVehiclesByClient(clientId);
    await vehicleService.deleteVehicle(veh.id);
    expect(await vehicleService.getVehicles()).toHaveLength(0);

    // Re-registering plate after soft delete succeeds
    await vehicleService.createVehicle(clientId, "cc-34-dd", "Renault", "Captur", 2023);
    const active = await vehicleService.getVehicles();
    expect(active).toHaveLength(1);
    expect(active[0].model).toBe("Captur");
  });

  it("filters vehicles cleanly with literal LIKE search", async () => {
    await vehicleService.createVehicle(clientId, "AB_12-CD", "Seat", "Ibiza", 2019);
    await vehicleService.createVehicle(clientId, "ABX12-CD", "Seat", "Leon", 2020);

    const matches = await vehicleService.getVehicles("AB_12");
    expect(matches.map((v) => v.plate)).toEqual(["AB_12-CD"]);
  });
});
