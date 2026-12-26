import { Page } from "@playwright/test";
import { test, expect } from "./fixtures/carjackTest";

async function createClientViaUi(page: Page, name: string, phone = "") {
  await page.goto("/clients");
  await page.getByRole("button", { name: "Registar Cliente" }).click();
  await page.getByPlaceholder("Nome completo").fill(name);
  if (phone) {
    await page.getByPlaceholder("Ex: 912 345 678").fill(phone);
  }
  await page.getByRole("button", { name: "Guardar Cliente" }).click();
  await expect(page.locator("tbody tr", { hasText: name })).toBeVisible();
}

async function createVehicleViaUi(
  page: Page,
  ownerName: string,
  plate: string,
  brand: string,
  model: string,
  year = "2021"
) {
  await page.goto("/vehicles");
  await page.getByRole("button", { name: "Registar Veículo" }).click();
  await page.locator(".modal select").selectOption({ label: ownerName });
  await page.getByPlaceholder("Ex: AA-00-00").fill(plate);
  await page.getByPlaceholder("Ex: Toyota").fill(brand);
  await page.getByPlaceholder("Ex: Corolla").fill(model);
  await page.getByPlaceholder("Ex: 2022").fill(year);
  await page.getByRole("button", { name: "Guardar Veículo" }).click();
}

async function fillServiceOrderForm(
  page: Page,
  clientName: string,
  vehicleOption: string,
  opDescription: string,
  opPrice: string
) {
  await page.goto("/services");
  await page.getByRole("button", { name: "Registar Serviço" }).click();
  const selects = page.locator("select.form-input");
  await selects.nth(0).selectOption({ label: clientName });
  await selects.nth(1).selectOption({ label: vehicleOption });

  const numericFields = page.locator(".grid-form-fields-sm input[type='number']");
  await numericFields.nth(0).fill("120000");
  await numericFields.nth(1).fill("2");
  await numericFields.nth(2).fill("40");

  await page.getByPlaceholder("Descrição da operação...").first().fill(opDescription);
  await page.getByPlaceholder("0.00").first().fill(opPrice);
}

test.describe("Carjack E2E Smoke Suite", () => {
  test("1. Clients lifecycle: create, duplicate rejection, edit, profile overlay, search, soft-delete", async ({
    page,
    backend: _backend,
  }) => {
    await createClientViaUi(page, "Maria Silva", "912 345 678");

    // Duplicate client error
    await page.getByRole("button", { name: "Registar Cliente" }).click();
    await page.getByPlaceholder("Nome completo").fill("Maria Silva");
    await page.getByRole("button", { name: "Guardar Cliente" }).click();
    await expect(
      page.getByText("Já existe um cliente com este nome.")
    ).toBeVisible();
    await page.getByRole("button", { name: "Cancelar" }).click();

    // Edit client
    const row = page.locator("tbody tr", { hasText: "Maria Silva" });
    await row.getByTitle("Editar Cliente").click();
    await page.getByPlaceholder("Nome completo").fill("Maria Santos");
    await page.getByRole("button", { name: "Guardar Alterações" }).click();
    await expect(page.locator("tbody tr", { hasText: "Maria Santos" })).toBeVisible();

    // Open Client Profile overlay
    await page.locator("tbody tr", { hasText: "Maria Santos" }).click();
    await expect(page.getByRole("heading", { name: "Perfil do Cliente" })).toBeVisible();
    await expect(page.locator(".modal-wide")).toContainText("Maria Santos");
    await page.locator(".modal-overlay").click({ position: { x: 10, y: 10 } });
    await expect(page.getByRole("heading", { name: "Perfil do Cliente" })).toBeHidden();

    // Search filter
    const searchInput = page.getByPlaceholder("Procurar clientes...");
    await searchInput.fill("Inexistente");
    await expect(page.getByText("Nenhum cliente encontrado.")).toBeVisible();
    await searchInput.fill("Santos");
    await expect(page.locator("tbody tr", { hasText: "Maria Santos" })).toBeVisible();
    await searchInput.fill("");

    // Soft-delete
    await page
      .locator("tbody tr", { hasText: "Maria Santos" })
      .getByTitle("Eliminar Cliente")
      .click();
    await page.locator(".modal-footer").getByRole("button", { name: "Eliminar" }).click();
    await expect(page.getByText("Nenhum cliente encontrado.")).toBeVisible();
  });

  test("2. Vehicles lifecycle: lowercase plate normalization, duplicate error, profile overlay", async ({
    page,
    backend: _backend,
  }) => {
    await createClientViaUi(page, "Carlos Mota", "910 111 222");
    await createVehicleViaUi(page, "Carlos Mota", "ab-12-cd", "Toyota", "Corolla", "2021");

    const vehicleRow = page.locator("tbody tr", { hasText: "AB-12-CD" });
    await expect(vehicleRow).toBeVisible();
    await expect(vehicleRow).toContainText("Toyota Corolla");

    // Duplicate plate rejection (trimmed + case-insensitive)
    await createVehicleViaUi(page, "Carlos Mota", " ab-12-cd ", "Ford", "Focus", "2020");
    await expect(
      page.getByText("Já existe um veículo com esta matrícula.")
    ).toBeVisible();
    await page.getByRole("button", { name: "Cancelar" }).click();

    // Vehicle Profile overlay
    await vehicleRow.click();
    await expect(page.getByRole("heading", { name: "Perfil do Veículo" })).toBeVisible();
    await expect(page.locator(".modal-wide")).toContainText("AB-12-CD");
    await expect(page.locator(".modal-wide")).toContainText("Carlos Mota");
  });

  test("3. Service Orders & Drafts -> Dashboard stats & PDF visibility toggles", async ({
    page,
    backend: _backend,
  }) => {
    await createClientViaUi(page, "Ana Costa", "922 333 444");
    await createVehicleViaUi(page, "Ana Costa", "zz-99-aa", "Honda", "Civic", "2020");

    // Create draft service order
    await fillServiceOrderForm(
      page,
      "Ana Costa",
      "ZZ-99-AA (Honda Civic)",
      "Troca de Óleo",
      "60"
    );
    await expect(page.locator(".card", { hasText: "Resumo da Ordem" })).toContainText("140.00€");

    await page.getByRole("button", { name: "Guardar Rascunho" }).first().click();
    await expect(page).toHaveURL(/\/services$/);
    await expect(page.locator("tbody tr", { hasText: "ZZ-99-AA" })).toContainText("140.00€");

    // Dashboard excludes draft
    await page.locator(".sidebar-nav").getByRole("link", { name: "Início" }).click();
    const servicesStatCard = page.locator(".grid-stats .card").first();
    await expect(servicesStatCard).toContainText("Serviços");
    await expect(servicesStatCard).toContainText("0");

    // Open draft, edit, and finalize
    await page.locator(".sidebar-nav").getByRole("link", { name: "Serviços" }).click();
    await page.getByRole("button", { name: "Rascunhos" }).click();
    await page.locator("tbody tr", { hasText: "ZZ-99-AA" }).click();
    await expect(page.getByText("Esta ordem é um Rascunho")).toBeVisible();

    await page.getByRole("button", { name: "Editar Rascunho" }).click();
    await page
      .getByPlaceholder("Notas adicionais sobre este serviço...")
      .fill("Revisão completa");
    await page.getByRole("button", { name: "Finalizar Ordem" }).first().click();

    await expect(page).toHaveURL(/\/services$/);
    await expect(page.locator("tbody tr", { hasText: "ZZ-99-AA" })).toContainText("140.00€");

    // Dashboard now counts 1 finalized service
    await page.locator(".sidebar-nav").getByRole("link", { name: "Início" }).click();
    await expect(page.locator(".grid-stats .card").first()).toContainText("1");
    const recentServicesRow = page
      .locator(".card", { hasText: "Serviços Recentes" })
      .locator("tbody tr", { hasText: "ZZ-99-AA" });
    await expect(recentServicesRow).toBeVisible();

    // Open details and persist PDF visibility toggles
    await recentServicesRow.click();
    const hideLaborCheckbox = page.getByLabel("Esconder Mão de Obra");
    const hideOpCheckbox = page.getByTitle("Ocultar preço no PDF").first();
    await hideLaborCheckbox.click();
    await expect(hideLaborCheckbox).toBeChecked();
    await hideOpCheckbox.click();
    await expect(hideOpCheckbox).toBeChecked();

    await page.reload();
    await expect(page.getByLabel("Esconder Mão de Obra")).toBeChecked();
    await expect(page.getByTitle("Ocultar preço no PDF").first()).toBeChecked();
  });

  test("4. Expenses flow: create, search filter, Análise & Mensal KPI tabs", async ({
    page,
    backend: _backend,
  }) => {
    await page.goto("/expenses");
    await page.getByRole("button", { name: "Nova Despesa" }).click();

    await page.getByPlaceholder("0.00").fill("150.50");
    await page
      .getByPlaceholder("Ex: Compra de óleo, ferramenta...")
      .fill("Óleo sintético 20L");
    await page.getByPlaceholder("Ex: FAT-2024-001").fill("FAT-2026-001");
    await page.locator(".modal-footer").getByRole("button", { name: "Guardar" }).click();

    const row = page.locator("tbody tr", { hasText: "Óleo sintético 20L" });
    await expect(row).toBeVisible();
    await expect(row).toContainText("FAT-2026-001");
    await expect(row).toContainText("150.50 €");

    // Search filter
    const searchInput = page.getByPlaceholder("Pesquisar descrição ou nº recibo...");
    await searchInput.fill("FAT-2026-001");
    await expect(row).toBeVisible();
    await searchInput.fill("sem-correspondencia");
    await expect(row).toHaveCount(0);
    await searchInput.fill("");

    // Análise tab KPIs
    await page.getByRole("button", { name: "Análise" }).click();
    await expect(page.locator(".grid-stats")).toContainText("150.50 €");
    await expect(page.locator(".grid-stats")).toContainText("1 entradas");

    // Mensal tab KPIs
    await page.getByRole("button", { name: "Mensal" }).click();
    await expect(page.locator(".grid-stats")).toContainText("Total Despesas");
    await expect(page.locator(".grid-stats")).toContainText("150.50 €");
    await expect(page.getByText("Maior Despesa do Mês")).toBeVisible();
  });

  test("5. Settings PDF live preview, SVG logo rejection, and CSV clients import", async ({
    page,
    backend: _backend,
  }) => {
    await page.goto("/settings");

    // Live PDF preview updates as company name changes
    const companyInput = page.getByPlaceholder("ex: Garagem Central");
    await companyInput.fill("Oficina Teste Pro");
    await expect(page.locator(".preview-paper")).toContainText("Oficina Teste Pro");
    await page.getByRole("button", { name: "Guardar" }).click();
    await expect(page.getByText("Guardado com sucesso!")).toBeVisible();

    // Reject SVG logo upload via security validation
    await page
      .locator('input[type="file"][accept*="image/png"]')
      .setInputFiles({
        name: "malicious.svg",
        mimeType: "image/svg+xml",
        buffer: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>"),
      });
    await expect(page.locator(".error-banner")).toBeVisible();

    // Switch to Backup tab and import valid Clients CSV
    await page.getByRole("button", { name: "Backup" }).click();
    const clientsCard = page.locator(".data-card", { hasText: "Importar Clientes" });
    const [fileChooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      clientsCard.getByRole("button", { name: "Selecionar Ficheiro" }).click(),
    ]);
    await fileChooser.setFiles({
      name: "clients.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(
        "Nome,Telefone\nRui Almeida,911222333\nSofia Neves,933444555\n"
      ),
    });

    await expect(clientsCard).toContainText("Importação concluída");
    await expect(clientsCard).toContainText("2 registos criados | 0 ignorados");

    // Verify imported clients appear on /clients
    await page.locator(".sidebar-nav").getByRole("link", { name: "Clientes" }).click();
    await expect(page.locator("tbody tr", { hasText: "Rui Almeida" })).toBeVisible();
    await expect(page.locator("tbody tr", { hasText: "Sofia Neves" })).toBeVisible();
  });

  test("6. Settings Backup Restore: rejects invalid file, confirms and restores valid backup", async ({
    page,
    backend,
  }) => {
    await createClientViaUi(page, "Cliente Atual", "910 000 000");

    backend.backupSnapshots.set("/tmp/invalid.db", {
      invalidError: "Selected file is not a valid SQLite database.",
    });
    backend.backupSnapshots.set("/tmp/valid_backup.db", {
      inspection: {
        fileName: "valid_backup.db",
        fileSizeBytes: 20480,
        clientsCount: 1,
        vehiclesCount: 0,
        servicesCount: 0,
        expensesCount: 0,
      },
      sqlSeed:
        "INSERT INTO clients (id, name, phone) VALUES (42, 'Cliente Restaurado', '966 777 888');",
      safetyBackupPath: "/tmp/pre_restore_backups/carjack_pre_restore.db",
    });

    await page.goto("/settings");
    await page.getByRole("button", { name: "Backup" }).click();

    // 1. Invalid backup rejected cleanly without confirmation modal
    backend.dialogQueue.push("/tmp/invalid.db");
    await page.getByRole("button", { name: "Selecionar Backup (.db)" }).click();
    await expect(page.locator(".error-banner")).toContainText(
      "Selected file is not a valid SQLite database."
    );
    await expect(page.getByRole("heading", { name: "Restaurar Base de Dados" })).toBeHidden();

    // 2. Valid backup opens confirmation modal with counts, then restores
    backend.dialogQueue.push("/tmp/valid_backup.db");
    await page.getByRole("button", { name: "Selecionar Backup (.db)" }).click();
    await expect(page.getByRole("heading", { name: "Restaurar Base de Dados" })).toBeVisible();
    await expect(page.locator(".modal-content")).toContainText("valid_backup.db");
    await expect(page.locator(".modal-content")).toContainText("1 clientes");

    await page.getByRole("button", { name: "Restaurar Backup" }).click();
    await expect(page.getByText("Base de dados restaurada com sucesso!")).toBeVisible();
    await expect(
      page.getByText("/tmp/pre_restore_backups/carjack_pre_restore.db")
    ).toBeVisible();

    // 3. Restored data is immediately reflected in /clients
    await page.locator(".sidebar-nav").getByRole("link", { name: "Clientes" }).click();
    await expect(page.locator("tbody tr", { hasText: "Cliente Restaurado" })).toBeVisible();
    await expect(page.locator("tbody tr", { hasText: "Cliente Atual" })).toHaveCount(0);
  });

  test("7. Settings Recycle Bin: conflict rejection and chained parent restore", async ({
    page,
    backend: _backend,
  }) => {
    await createClientViaUi(page, "Tiago Mendes", "918 222 333");
    await createVehicleViaUi(page, "Tiago Mendes", "rc-71-aa", "Peugeot", "208", "2022");

    // Soft-delete vehicle and then its owner client
    await page
      .locator("tbody tr", { hasText: "RC-71-AA" })
      .getByTitle("Eliminar Veículo")
      .click();
    await page.locator(".modal-footer").getByRole("button", { name: "Eliminar" }).click();
    await expect(page.locator("tbody tr", { hasText: "RC-71-AA" })).toHaveCount(0);

    await page.goto("/clients");
    await page
      .locator("tbody tr", { hasText: "Tiago Mendes" })
      .getByTitle("Eliminar Cliente")
      .click();
    await page.locator(".modal-footer").getByRole("button", { name: "Eliminar" }).click();

    // Create a new active client with a conflicting name, then try restoring deleted client
    await createClientViaUi(page, "Tiago Mendes", "919 999 888");
    await page.goto("/settings");
    await page.getByRole("button", { name: "Reciclagem" }).click();

    const deletedClientRow = page.locator("tbody tr", { hasText: "Tiago Mendes" }).first();
    await expect(deletedClientRow).toBeVisible();
    await deletedClientRow.getByRole("button", { name: "Restaurar" }).click();
    await expect(page.locator(".error-banner")).toContainText(
      'já existe um cliente ativo com o nome "Tiago Mendes"'
    );

    // Rename active client to clear conflict, then restore vehicle with its deleted parent
    await page.goto("/clients");
    await page
      .locator("tbody tr", { hasText: "Tiago Mendes" })
      .getByTitle("Editar Cliente")
      .click();
    await page.getByPlaceholder("Nome completo").fill("Tiago Outro");
    await page.getByRole("button", { name: "Guardar Alterações" }).click();

    await page.goto("/settings");
    await page.getByRole("button", { name: "Reciclagem" }).click();
    const deletedVehicleRow = page.locator("tbody tr", { hasText: "RC-71-AA" });
    await expect(deletedVehicleRow).toContainText("Requer restaurar:");
    await deletedVehicleRow.getByRole("button", { name: "Restaurar" }).click();

    await expect(
      page.getByRole("heading", { name: "Restaurar Registos Associados" })
    ).toBeVisible();
    await page.getByRole("button", { name: "Restaurar em Conjunto" }).click();
    await expect(page.getByText('"RC-71-AA" restaurado com sucesso')).toBeVisible();

    // Both restored vehicle and restored original client appear in active pages
    await page.locator(".sidebar-nav").getByRole("link", { name: "Veículos" }).click();
    await expect(page.locator("tbody tr", { hasText: "RC-71-AA" })).toBeVisible();
    await page.locator(".sidebar-nav").getByRole("link", { name: "Clientes" }).click();
    await expect(page.locator("tbody tr", { hasText: "Tiago Mendes" })).toBeVisible();
  });
});
