import { describe, it, expect, vi, beforeEach, beforeAll } from "vitest";
import { createSupabaseFake, type SupabaseFake } from "./helpers/supabase-fake";

let authFake: SupabaseFake;
let serviceFake: SupabaseFake;

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => authFake.client),
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => serviceFake.client),
}));

const USER_ID = "miembro-1";

function makeReq(body: unknown) {
  return new Request("http://localhost/api/miembros/toggle-status", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function ejecutar(body: unknown) {
  const { POST } = await import("@/app/api/miembros/toggle-status/route");
  const res = await POST(makeReq(body));
  return { status: res.status, body: await res.json() };
}

describe("POST /api/miembros/toggle-status", () => {
  beforeEach(() => {
    authFake = createSupabaseFake();
    serviceFake = createSupabaseFake();
  });

  // Precarga la ruta fuera del timeout de 5s (transform frio de next/server).
  beforeAll(async () => {
    await import("@/app/api/miembros/toggle-status/route");
  }, 30_000);

  it("super_admin activa un miembro: profiles.activo + updated_by = actor", async () => {
    authFake.setUser({ id: "admin-1" });
    authFake.on("profiles", "select").reply({ data: { role: "super_admin" } });
    serviceFake.on("profiles", "update").reply({ data: { id: USER_ID, activo: true } });
    serviceFake.onAuth("admin.updateUserById").reply({ data: {} });

    const { status, body } = await ejecutar({ user_id: USER_ID, activar: true });

    expect(status).toBe(200);
    expect(body.profile).toMatchObject({ id: USER_ID, activo: true });

    const [upd] = serviceFake.callsTo("profiles", "update");
    expect(upd.payload).toEqual({ activo: true, updated_by: "admin-1" });
    expect(upd.filters).toContainEqual(["eq", "id", USER_ID]);

    // Desbaneo del auth user con la misma acción
    const ban = serviceFake.callsTo("admin.updateUserById", "auth")[0];
    expect(ban.payload).toEqual([USER_ID, { ban_duration: "none" }]);
  });

  it("desactivar escribe activo false con el actor", async () => {
    authFake.setUser({ id: "admin-1" });
    authFake.on("profiles", "select").reply({ data: { role: "super_admin" } });
    serviceFake.on("profiles", "update").reply({ data: { id: USER_ID, activo: false } });
    serviceFake.onAuth("admin.updateUserById").reply({ data: {} });

    const { status } = await ejecutar({ user_id: USER_ID, activar: false });

    expect(status).toBe(200);
    expect(serviceFake.callsTo("profiles", "update")[0].payload).toEqual({
      activo: false,
      updated_by: "admin-1",
    });
  });

  it("sin sesión → 401 y no escribe nada", async () => {
    authFake.setUser(null);

    const { status } = await ejecutar({ user_id: USER_ID, activar: true });

    expect(status).toBe(401);
    expect(serviceFake.calls).toHaveLength(0);
  });

  it("rol distinto de super_admin → 403 y no escribe nada", async () => {
    authFake.setUser({ id: USER_ID });
    authFake.on("profiles", "select").reply({ data: { role: "miembro" } });

    const { status } = await ejecutar({ user_id: USER_ID, activar: true });

    expect(status).toBe(403);
    expect(serviceFake.calls).toHaveLength(0);
  });

  it("parámetros inválidos → 400", async () => {
    authFake.setUser({ id: "admin-1" });
    authFake.on("profiles", "select").reply({ data: { role: "super_admin" } });

    const { status } = await ejecutar({ user_id: USER_ID });

    expect(status).toBe(400);
    expect(serviceFake.callsTo("profiles", "update")).toHaveLength(0);
  });
});
