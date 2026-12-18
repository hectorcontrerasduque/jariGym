import { describe, it, expect, vi, beforeEach, beforeAll, afterEach } from "vitest";
import { createSupabaseFake, type SupabaseFake } from "./helpers/supabase-fake";

let serviceFake: SupabaseFake;

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => serviceFake.client),
}));

vi.mock("@/lib/middleware/rate-limit", () => ({
  applyRateLimit: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/lib/services/email/email.service", () => ({
  sendWelcomeEmail: vi.fn(),
}));

function makeReq(email: string, token?: string) {
  return new Request("http://localhost/api/auth/ensure-super-admin", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ email, nombre: "DUEÑO GYM" }),
  });
}

async function ejecutar(email: string, token?: string) {
  const { POST } = await import("@/app/api/auth/ensure-super-admin/route");
  const res = await POST(makeReq(email, token) as unknown as Parameters<typeof POST>[0]);
  return { status: res.status, body: await res.json() };
}

describe("POST /api/auth/ensure-super-admin", () => {
  beforeEach(() => {
    serviceFake = createSupabaseFake();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "http://localhost";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-key";
    delete process.env.CRON_SECRET;
  });

  afterEach(() => {
    delete process.env.CRON_SECRET;
  });

  // Precarga la ruta fuera del timeout de 5s (transform frio de next/server).
  beforeAll(async () => {
    await import("@/app/api/auth/ensure-super-admin/route");
  }, 30_000);

  it("promueve al dueño existente con updated_by = super_admin actor", async () => {
    serviceFake.setUser({ id: "admin-1" });
    serviceFake.on("profiles", "select").reply({ data: { role: "super_admin" } }); // rol del actor
    serviceFake.on("profiles", "select").reply({ data: { id: "dueno-1", role: "miembro" } }); // perfil del dueño
    serviceFake.on("profiles", "update").reply({ data: { id: "dueno-1" } });

    const { status, body } = await ejecutar("dueno@gym.local", "token-super-admin");

    expect(status).toBe(200);
    expect(body).toEqual({ created: false, promoted: true });

    const [upd] = serviceFake.callsTo("profiles", "update");
    expect(upd.payload).toEqual({
      role: "super_admin",
      activo: true,
      registered: true,
      full_name: "DUEÑO GYM",
      updated_by: "admin-1",
    });
    expect(upd.filters).toContainEqual(["eq", "id", "dueno-1"]);
  });

  it("dueño ya super_admin: no escribe nada", async () => {
    serviceFake.setUser({ id: "admin-1" });
    serviceFake.on("profiles", "select").reply({ data: { role: "super_admin" } });
    serviceFake.on("profiles", "select").reply({ data: { id: "dueno-1", role: "super_admin" } });

    const { status, body } = await ejecutar("dueno@gym.local", "token-super-admin");

    expect(status).toBe(200);
    expect(body).toEqual({ created: false, promoted: true });
    expect(serviceFake.callsTo("profiles", "update")).toHaveLength(0);
  });

  it("crea el perfil del dueño con created_by = super_admin actor", async () => {
    serviceFake.setUser({ id: "admin-1" });
    serviceFake.on("profiles", "select").reply({ data: { role: "super_admin" } }); // rol del actor
    serviceFake.on("profiles", "select").reply({ data: null }); // sin perfil previo
    serviceFake.on("profiles", "select").reply({ data: null }); // sin duplicado en createOrUpdateUser
    serviceFake.onAuth("admin.listUsers").reply({ data: { users: [] } });
    serviceFake.onAuth("admin.createUser").reply({ data: { user: { id: "dueno-1" } } });
    serviceFake.on("profiles", "upsert").reply({ data: { id: "dueno-1" } });
    serviceFake.on("gym_config", "select").reply({ data: { gym_name: "Gym X" } });

    const { status, body } = await ejecutar("dueno@gym.local", "token-super-admin");

    expect(status).toBe(200);
    expect(body).toEqual({ created: true });

    const [alta] = serviceFake.callsTo("profiles", "upsert");
    expect(alta.payload).toMatchObject({
      id: "dueno-1",
      email: "dueno@gym.local",
      role: "super_admin",
      created_by: "admin-1",
    });
    expect(alta.payload).not.toHaveProperty("updated_by");
  });

  it("sin token → 401", async () => {
    serviceFake.setUser(null);

    const { status } = await ejecutar("dueno@gym.local");

    expect(status).toBe(401);
    expect(serviceFake.callsTo("profiles", "update")).toHaveLength(0);
    expect(serviceFake.callsTo("profiles", "upsert")).toHaveLength(0);
  });

  it("CRON_SECRET ya no autoriza: sin actor no se escribe → 401", async () => {
    process.env.CRON_SECRET = "secreto-cron";
    serviceFake.setUser(null); // el token cron no resuelve usuario

    const { status } = await ejecutar("dueno@gym.local", "secreto-cron");

    expect(status).toBe(401);
    expect(serviceFake.callsTo("profiles", "update")).toHaveLength(0);
    expect(serviceFake.callsTo("profiles", "upsert")).toHaveLength(0);
  });

  it("token de usuario sin rol super_admin → 401", async () => {
    serviceFake.setUser({ id: "miembro-1" });
    serviceFake.on("profiles", "select").reply({ data: { role: "miembro" } });

    const { status } = await ejecutar("dueno@gym.local", "token-miembro");

    expect(status).toBe(401);
    expect(serviceFake.callsTo("profiles", "update")).toHaveLength(0);
  });
});
