import { invoke } from "@tauri-apps/api/core";
import { getDb, ServiceOrder, ServiceOperation } from "../db";
import { assertSortOrder, escapeLikePattern } from "../utils/security";

export const serviceOrderService = {
  async getServiceOrders(search: string = "", sortOrder: "ASC" | "DESC" = "DESC", isDraft: boolean = false): Promise<ServiceOrder[]> {
    const db = await getDb();
    const safeSortOrder = assertSortOrder(sortOrder);
    let query = `
      SELECT so.*, v.plate as vehicle_plate, c.name as client_name
      FROM service_orders so
      JOIN vehicles v ON so.vehicle_id = v.id
      JOIN clients c ON v.client_id = c.id
      WHERE so.deleted_at IS NULL AND so.is_draft = ?
    `;
    const params: (string | number)[] = [isDraft ? 1 : 0];
    if (search.trim() !== "") {
      query += " AND (v.plate LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\' OR so.observations LIKE ? ESCAPE '\\')";
      const searchParam = `%${escapeLikePattern(search.trim())}%`;
      params.push(searchParam, searchParam, searchParam);
    }
    query += ` ORDER BY so.created_at ${safeSortOrder}`;
    return await db.select<ServiceOrder[]>(query, params);
  },

  async getServiceOrderById(id: number): Promise<ServiceOrder | null> {
    const db = await getDb();
    const orders = await db.select<ServiceOrder[]>(
      `SELECT so.*, v.plate as vehicle_plate, v.brand as vehicle_brand, v.model as vehicle_model, c.name as client_name, c.phone as client_phone, v.client_id as client_id
       FROM service_orders so
       JOIN vehicles v ON so.vehicle_id = v.id
       JOIN clients c ON v.client_id = c.id
       WHERE so.id = ? AND so.deleted_at IS NULL`,
      [id]
    );

    if (orders.length === 0) return null;

    const order = orders[0];
    order.operations = await this.getOperations(id);
    return order;
  },

  async createServiceOrder(
    vehicleId: number,
    mileage: number,
    hours: number,
    hourlyRate: number,
    observations: string | null,
    hideLaborInPdf: boolean,
    operations: ServiceOperation[],
    date: string,
    isDraft: boolean = false
  ): Promise<void> {
    await getDb();
    await invoke<number>("create_service_order_tx", {
      payload: {
        vehicleId,
        mileage,
        hours,
        hourlyRate,
        observations,
        hideLaborInPdf,
        operations: operations.map((op) => ({
          description: op.description,
          price: op.price,
          hidePriceInPdf: Boolean(op.hide_price_in_pdf),
        })),
        date,
        isDraft,
      },
    });
  },

  async updateServiceOrder(
    id: number,
    vehicleId: number,
    mileage: number,
    hours: number,
    hourlyRate: number,
    observations: string | null,
    hideLaborInPdf: boolean,
    operations: ServiceOperation[],
    date: string,
    isDraft: boolean
  ): Promise<void> {
    await getDb();
    await invoke<void>("update_service_order_tx", {
      id,
      payload: {
        vehicleId,
        mileage,
        hours,
        hourlyRate,
        observations,
        hideLaborInPdf,
        operations: operations.map((op) => ({
          description: op.description,
          price: op.price,
          hidePriceInPdf: Boolean(op.hide_price_in_pdf),
        })),
        date,
        isDraft,
      },
    });
  },

  async getVehicleHistory(vehicleId: number): Promise<ServiceOrder[]> {
    const db = await getDb();
    const orders = await db.select<ServiceOrder[]>(
      `SELECT * FROM service_orders 
       WHERE vehicle_id = ? AND deleted_at IS NULL 
       ORDER BY created_at DESC`,
      [vehicleId]
    );

    for (const order of orders) {
      order.operations = await this.getOperations(order.id);
    }

    return orders;
  },

  async getClientHistory(clientId: number): Promise<ServiceOrder[]> {
    const db = await getDb();
    const orders = await db.select<ServiceOrder[]>(
      `SELECT so.*, v.plate as vehicle_plate, v.brand as vehicle_brand, v.model as vehicle_model 
       FROM service_orders so
       JOIN vehicles v ON so.vehicle_id = v.id
       WHERE v.client_id = ? AND so.deleted_at IS NULL 
       ORDER BY so.created_at DESC`,
      [clientId]
    );

    for (const order of orders) {
      order.operations = await this.getOperations(order.id);
    }

    return orders;
  },

  async getOperations(serviceOrderId: number): Promise<ServiceOperation[]> {
    const db = await getDb();
    return await db.select<ServiceOperation[]>(
      "SELECT * FROM service_operations WHERE service_order_id = ?",
      [serviceOrderId]
    );
  },

  async deleteServiceOrder(id: number): Promise<void> {
    const db = await getDb();
    await db.execute(
      "UPDATE service_orders SET deleted_at = CURRENT_TIMESTAMP WHERE id = ?",
      [id]
    );
  },

  async updateLaborVisibility(orderId: number, hide: boolean): Promise<void> {
    const db = await getDb();
    await db.execute(
      "UPDATE service_orders SET hide_labor_in_pdf = ? WHERE id = ?",
      [hide ? 1 : 0, orderId]
    );
  },

  async updateOperationVisibility(operationId: number, hide: boolean): Promise<void> {
    const db = await getDb();
    await db.execute(
      "UPDATE service_operations SET hide_price_in_pdf = ? WHERE id = ?",
      [hide ? 1 : 0, operationId]
    );
  }
};
