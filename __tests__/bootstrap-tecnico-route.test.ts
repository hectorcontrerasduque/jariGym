import { describe, it, expect, vi, beforeEach, beforeAll } from "vitest";
import { createSupabaseFake, type SupabaseFake } from "./helpers/supabase-fake";

let serviceFake: SupabaseFake;

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => serviceFake.client),
}));

vi.mock("@/lib/middleware/rate-limit", () => ({
  applyRateLimit: vi.fn().mockResolvedValue(null),
}));

function req(body?: unknown) {
  return new Request("http://localhost/api/auth/bootstrap-tecnico", {
    method: "POST",
    ...(body
      ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
      : {}),
  });
}

async function ejecutar(body?: unknown) {
  const { POST } = await import("@/app/api/auth/bootstrap-tecnico/route");
  const res = await POST(req(body));
  return { status: res.status, body: await res.json() };
}

beforeEach(() => {
  serviceFake = createSupabaseFake();
  process.env.NEXT_PUBLIC_ADMIN_EMAIL = "tec@gym.com";
});

beforeAll(async () => {
  await import("@/app/api/auth/bootstrap-tecnico/route");
}, 30_000);

describe("POST /api/auth/bootstrap-tecnico", () => {
  it("crea el auth user del técnico cuando no existe", async () => {
    serviceFake.onAuth("admin.listUsers").reply({ data: { users: [] } });
    serviceFake.onAuth("admin.createUser").reply({ data: { user: { id: "tec-1" } } });

    const { status, body } = await ejecutar();

    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    const creates = serviceFake.callsTo("admin.createUser", "auth");
    expect(creates).toHaveLength(1);
    expect((creates[0].payload as unknown[])[0]).toMatchObject({ email: "tec@gym.com" });
  });

  it("no crea nada si el auth user ya existe (idempotente)", async () => {
    serviceFake.onAuth("admin.listUsers").reply({
      data: { users: [{ id: "tec-1", email: "tec@gym.com" }] },
    });

    const { status } = await ejecutar();

    expect(status).toBe(200);
    expect(serviceFake.callsTo("admin.createUser", "auth")).toHaveLength(0);
  });

  it("sin NEXT_PUBLIC_ADMIN_EMAIL no llama la admin API", async () => {
    delete process.env.NEXT_PUBLIC_ADMIN_EMAIL;

    const { status, body } = await ejecutar();

    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    expect(serviceFake.callsTo("admin.listUsers", "auth")).toHaveLength(0);
    expect(serviceFake.callsTo("admin.createUser", "auth")).toHaveLength(0);
  });

  it("ignora cualquier correo del body: solo usa el del entorno", async () => {
    serviceFake.onAuth("admin.listUsers").reply({ data: { users: [] } });
    serviceFake.onAuth("admin.createUser").reply({ data: { user: { id: "tec-1" } } });

    await ejecutar({ email: "otro@evil.com" });

    const creates = serviceFake.callsTo("admin.createUser", "auth");
    expect(creates).toHaveLength(1);
    expect((creates[0].payload as unknown[])[0]).toMatchObject({ email: "tec@gym.com" });
  });
});
