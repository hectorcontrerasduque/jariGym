/**
 * Paginación server-side y stats de Pagos (lote 5 de la auditoría de rendimiento).
 *
 * Pinchan que:
 *  - listarPagos pagin en la DB (.range + count=exact), no en el navegador;
 *  - los filtros de estado/año/mes/miembro viajan al query;
 *  - statsPagos agrega el conjunto COMPLETO (no la página visible).
 */
import { describe, it, expect, beforeEach } from "vitest";
import { createSupabaseFake, type SupabaseFake } from "./helpers/supabase-fake";
import { PagosService, STATS_VACIOS } from "@/lib/features/pagos/service";

let fake: SupabaseFake;
let service: PagosService;

beforeEach(() => {
  fake = createSupabaseFake();
  service = new PagosService(fake.client);
});

function pago(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    user_id: "m1",
    status: "pendiente",
    payment_method: "efectivo",
    created_at: "2026-09-01T00:00:00Z",
    approved_by: null,
    detail: [{ id: `${id}-d1`, month_number: 1, year_number: 2026, payment_type: "mensualidad", payment_amount: 10 }],
    ...overrides,
  };
}

function filtrosDe(tabla: string, op = "select"): unknown[][] {
  const call = fake.callsTo(tabla, op)[0];
  expect(call, `esperaba una llamada ${op} a ${tabla}`).toBeDefined();
  return call.filters;
}

describe("listarPagos — paginación server-side", () => {
  it("aplica .range() con count=exact y devuelve el total de pagos", async () => {
    fake.on("payments", "select").reply({ data: [pago("p1"), pago("p2")], count: 57 });

    const res = await service.listarPagos(undefined, 2026, undefined, undefined, { page: 3, pageSize: 25 });

    const filters = filtrosDe("payments");
    expect(filters).toContainEqual(["range", 50, 74]);
    expect(filters).toContainEqual(["order", "created_at", { ascending: false }]);
    expect(filters[0][0]).toBe("select");
    expect(filters[0][2]).toMatchObject({ count: "exact" });
    expect(res.total).toBe(57);
    expect(res.pagos.map((p) => p.id)).toEqual(["p1", "p2"]);
  });

  it("la primera página usa range(0, pageSize-1)", async () => {
    fake.on("payments", "select").reply({ data: [pago("p1")], count: 3 });

    await service.listarPagos(undefined, 2026, undefined, undefined, { page: 1, pageSize: 25 });

    expect(filtrosDe("payments")).toContainEqual(["range", 0, 24]);
  });

  it("sin page/pageSize no manda range (compatibilidad con pagosPendientes)", async () => {
    fake.on("payments", "select").reply({ data: [pago("p1")], count: 1 });

    const res = await service.listarPagos("pendiente");

    expect(filtrosDe("payments").some((f) => f[0] === "range")).toBe(false);
    expect(res.total).toBe(1);
  });

  it("sube estado, año, mes, miembro y búsqueda al query", async () => {
    fake.on("payments", "select").reply({ data: [], count: 0 });

    await service.listarPagos("pendiente", 2026, 3, undefined, {
      page: 1,
      pageSize: 25,
      userId: "u1",
      userIds: ["u1", "u2"],
    });

    const filters = filtrosDe("payments");
    expect(filters).toContainEqual(["eq", "status", "pendiente"]);
    expect(filters).toContainEqual(["eq", "detail.year_number", 2026]);
    expect(filters).toContainEqual(["eq", "detail.month_number", 3]);
    expect(filters).toContainEqual(["eq", "user_id", "u1"]);
    expect(filters).toContainEqual(["in", "user_id", ["u1", "u2"]]);
  });

  it("búsqueda sin coincidencias → conjunto vacío sin consultar", async () => {
    const res = await service.listarPagos(undefined, 2026, undefined, undefined, { userIds: [] });

    expect(res).toEqual({ pagos: [], total: 0 });
    expect(fake.callsTo("payments")).toHaveLength(0);
  });

  it("sin count del server usa el tamaño de la página devuelta", async () => {
    fake.on("payments", "select").reply({ data: [pago("p1"), pago("p2")] });

    const res = await service.listarPagos(undefined, 2026, undefined, undefined, { page: 1, pageSize: 25 });

    expect(res.total).toBe(2);
  });

  it("normaliza el detail embebido en array", async () => {
    fake.on("payments", "select").reply({ data: [pago("p1")], count: 1 });

    const res = await service.listarPagos(undefined, 2026);

    expect(Array.isArray(res.pagos[0].detail)).toBe(true);
    expect(res.pagos[0].detail).toHaveLength(1);
  });
});

describe("statsPagos — agregados del conjunto filtrado", () => {
  function fila(monto: number, id: string, status: string) {
    return { payment_amount: monto, payments: { id, status, user_id: "m1" } };
  }

  it("suma montos por status y cuenta pagos pendientes por id distinto", async () => {
    fake.on("payment_detail", "select").reply({
      data: [
        fila(10, "p1", "aprobado"),
        fila(5, "p2", "pendiente"),
        fila(7, "p2", "pendiente"), // mismo pago, dos meses → cuenta una vez
        fila(3, "p3", "rechazado"), // fuera de ambos acumulados
      ],
    });

    const stats = await service.statsPagos(undefined, 2026);

    expect(stats).toEqual({ pendientes: 1, montoAprobado: 10, montoPendiente: 12 });
  });

  it("respeta el filtro de estado y los filtros de dominio", async () => {
    fake.on("payment_detail", "select").reply({ data: [fila(4, "p1", "pendiente")] });

    const stats = await service.statsPagos("pendiente", 2026, 3, undefined, { userId: "u1" });

    const filters = filtrosDe("payment_detail");
    expect(filters).toContainEqual(["eq", "payments.status", "pendiente"]);
    expect(filters).toContainEqual(["eq", "year_number", 2026]);
    expect(filters).toContainEqual(["eq", "month_number", 3]);
    expect(filters).toContainEqual(["eq", "payments.user_id", "u1"]);
    expect(stats.pendientes).toBe(1);
  });

  it("estado=rechazado deja montos y pendientes en cero", async () => {
    fake.on("payment_detail", "select").reply({ data: [fila(9, "p1", "rechazado")] });

    expect(await service.statsPagos("rechazado", 2026)).toEqual(STATS_VACIOS);
  });

  it("búsqueda sin coincidencias → stats vacíos sin consultar", async () => {
    const stats = await service.statsPagos(undefined, 2026, undefined, undefined, { userIds: [] });

    expect(stats).toEqual(STATS_VACIOS);
    expect(fake.callsTo("payment_detail")).toHaveLength(0);
  });
});
