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

interface MetodoBody {
  payment_method: string;
  amount_monthly: number;
  amount_inscription: number;
  is_active: boolean;
}

function metodo(payment_method: string, is_active: boolean, monto = 5): MetodoBody {
  return { payment_method, amount_monthly: monto, amount_inscription: 10, is_active };
}

function req(metodos?: MetodoBody[], config: Record<string, unknown> = { gym_name: "CrossGym" }) {
  return new Request("http://localhost/api/config", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ config, metodos }),
  });
}

function preparar(
  role: "super_admin" | "miembro" = "super_admin",
  rpcReply: { data?: unknown; error?: unknown } = { data: { tecnico_creado: false } }
) {
  authFake.setUser({ id: "admin-1", email: "owner@gym.com" });
  authFake.on("profiles", "select").reply({ data: { role } });
  serviceFake.on("gym_config", "select").reply({ data: { owner_email: "owner@gym.com" } });
  serviceFake.on("gym_config", "select").reply({
    data: { id: "cfg1", owner_name: "Viejo", owner_email: "owner@gym.com", owner_phone: "0414" },
  });
  serviceFake.on("profiles", "select").reply({ data: { id: "owner-1" } });
  serviceFake.onRpc("guardar_config").reply(rpcReply);
}

async function guardar(metodos?: MetodoBody[], config?: Record<string, unknown>) {
  const { POST } = await import("@/app/api/config/route");
  const res = await POST(req(metodos, config));
  return { status: res.status, body: await res.json() };
}

function rpcPayload(): Record<string, unknown> {
  return serviceFake.callsTo("guardar_config", "rpc")[0].payload as Record<string, unknown>;
}

beforeEach(() => {
  authFake = createSupabaseFake();
  serviceFake = createSupabaseFake();
  process.env.NEXT_PUBLIC_ADMIN_EMAIL = "tec@gym.com";
});

// Precarga la ruta fuera del timeout de 5s de los tests (transform frio de
// next/server en suite paralela). Ver comentario en tasas-route.test.ts.
beforeAll(async () => {
  await import("@/app/api/config/route");
}, 30_000);

describe("POST /api/config — guardado transaccional (RPC)", () => {
  it("guarda config y métodos en una sola RPC, sin escrituras directas", async () => {
    preparar();

    const { status } = await guardar([metodo("efectivo", true), metodo("bs", true), metodo("binance", false)]);

    expect(status).toBe(200);
    const payload = rpcPayload();
    expect((payload.p_metodos as MetodoBody[]).map((m) => m.payment_method)).toEqual([
      "efectivo",
      "bs",
      "binance",
    ]);
    expect(payload.p_actor_id).toBe("admin-1");
    expect(serviceFake.callsTo("gym_config", "update")).toHaveLength(0);
    expect(serviceFake.callsTo("gym_config", "insert")).toHaveLength(0);
    expect(serviceFake.callsTo("gym_config_payment_methods", "insert")).toHaveLength(0);
    expect(serviceFake.callsTo("gym_config_payment_methods", "update")).toHaveLength(0);
  });

  it("sin métodos enviados manda p_metodos null (la RPC no toca métodos)", async () => {
    preparar();

    await guardar(undefined);

    expect(rpcPayload().p_metodos).toBeNull();
  });

  it("con métodos vacíos manda un array vacío (la RPC desactiva los previos)", async () => {
    preparar();

    await guardar([]);

    expect(rpcPayload().p_metodos).toEqual([]);
  });

  it("si la RPC falla responde 400 con el error (sin éxito silencioso)", async () => {
    preparar("super_admin", { error: { message: "permission denied" } });

    const { status, body } = await guardar([metodo("efectivo", true)]);

    expect(status).toBe(400);
    expect(body.error).toContain("permission denied");
  });

  it("403 si el rol no es super_admin ni es el técnico", async () => {
    preparar("miembro");

    const { status } = await guardar([metodo("efectivo", true)]);

    expect(status).toBe(403);
    expect(serviceFake.callsTo("guardar_config", "rpc")).toHaveLength(0);
  });

  it("permite al técnico sin perfil: la RPC crea su profile", async () => {
    authFake.setUser({ id: "tec-1", email: "tec@gym.com" });
    authFake.on("profiles", "select").reply({ data: null });
    serviceFake.on("gym_config", "select").reply({ data: null });
    serviceFake.on("gym_config", "select").reply({ data: null });
    serviceFake.onRpc("guardar_config").reply({ data: { tecnico_creado: true } });

    const { status, body } = await guardar(undefined, { gym_name: "CrossGym" });

    expect(status).toBe(200);
    expect(body.tecnicoProvisionado).toBe(true);
    expect(rpcPayload().p_actor_id).toBe("tec-1");
    expect(rpcPayload().p_owner_id).toBeNull();
  });

  it("devuelve la config y los métodos persistidos en la respuesta (fidelidad de la BD)", async () => {
    preparar();
    serviceFake.on("gym_config", "select").reply({
      data: { id: "cfg1", gym_name: "CrossGym Guardado", owner_email: "owner@gym.com" },
    });
    serviceFake.on("gym_config_payment_methods", "select").reply({
      data: [{ payment_method: "efectivo", is_active: true, amount_monthly: 10 }],
    });

    const { status, body } = await guardar([metodo("efectivo", true)]);

    expect(status).toBe(200);
    expect(body.config.gym_name).toBe("CrossGym Guardado");
    expect(body.metodos).toHaveLength(1);
    expect(body.metodos[0].payment_method).toBe("efectivo");
    expect(serviceFake.callsTo("gym_config", "select")).toHaveLength(3);
  });

  it("si la RPC falla, borra el auth user del dueño creado en este request", async () => {
    authFake.setUser({ id: "admin-1", email: "owner@gym.com" });
    authFake.on("profiles", "select").reply({ data: { role: "super_admin" } });
    serviceFake.on("gym_config", "select").reply({ data: { owner_email: "owner@gym.com" } });
    serviceFake.on("gym_config", "select").reply({ data: { id: "cfg1", owner_email: "owner@gym.com" } });
    serviceFake.on("profiles", "select").reply({ data: null });
    serviceFake.onAuth("admin.listUsers").reply({ data: { users: [] } });
    serviceFake.onAuth("admin.createUser").reply({ data: { user: { id: "owner-auth-1" } } });
    serviceFake.onRpc("guardar_config").reply({ error: { message: "boom" } });

    const { status } = await guardar([metodo("efectivo", true)], {
      gym_name: "CrossGym",
      owner_email: "nuevo@gym.com",
      owner_name: "Nuevo",
    });

    expect(status).toBe(400);
    expect(serviceFake.callsTo("admin.createUser", "auth")).toHaveLength(1);
    expect(serviceFake.callsTo("admin.deleteUser", "auth")).toHaveLength(1);
  });
});

describe("POST /api/config — datos bancarios BS", () => {
  it("pasa bs_bank_info a la RPC", async () => {
    preparar();

    const bs_bank_info = {
      banco: "Banesco",
      cedula: "V-12345678",
      telefono: "04141234567",
      tipo_cuenta: "ahorro",
      numero_transferencia: "00123456789012345678",
      titular: "Ana Pérez",
    };

    const { status } = await guardar(undefined, { bs_bank_info });

    expect(status).toBe(200);
    expect(rpcPayload().p_config).toMatchObject({ bs_bank_info });
  });
});

describe("POST /api/config — personalización de la app", () => {
  it("pasa colores y fuente sin campos de solo lectura", async () => {
    preparar();

    const { status } = await guardar(undefined, {
      color_primario: "#22D3EE",
      color_secundario: "#A78BFA",
      color_fondo: "#082F49",
      color_fuente: "#F0F9FF",
      color_superficie: "#0B1E2E",
      color_borde: "#155E75",
      font_family: "Georgia, serif",
      id: "no-deberia-guardarse",
      created_at: "2026-01-01T00:00:00Z",
      updated_by: "admin-1",
    });

    expect(status).toBe(200);
    const pConfig = rpcPayload().p_config as Record<string, unknown>;
    expect(pConfig).toMatchObject({
      color_primario: "#22D3EE",
      color_secundario: "#A78BFA",
      color_fondo: "#082F49",
      color_fuente: "#F0F9FF",
      color_superficie: "#0B1E2E",
      color_borde: "#155E75",
      font_family: "Georgia, serif",
    });
    expect(pConfig).not.toHaveProperty("id");
    expect(pConfig).not.toHaveProperty("created_at");
    expect(pConfig).not.toHaveProperty("updated_by");
  });

  it("devuelve ownerChanges al modificar datos del propietario", async () => {
    preparar();

    const { status, body } = await guardar(undefined, {
      gym_name: "CrossGym",
      owner_name: "Nuevo",
      owner_email: "owner@gym.com",
      owner_phone: "0414",
    });

    expect(status).toBe(200);
    expect(body.ownerCreated).toBe(false);
    expect(body.ownerChanges).toEqual([{ campo: "owner_name", anterior: "Viejo", nuevo: "Nuevo" }]);
  });

  it("acepta font_family null (reset a valores hardcodeados)", async () => {
    preparar();

    const { status } = await guardar(undefined, { font_family: null });

    expect(status).toBe(200);
    expect((rpcPayload().p_config as Record<string, unknown>).font_family).toBeNull();
  });
});
