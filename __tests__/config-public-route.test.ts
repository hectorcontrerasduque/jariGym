import { describe, it, expect, vi, beforeEach, beforeAll } from "vitest";
import { createSupabaseFake, type SupabaseFake } from "./helpers/supabase-fake";

let serviceFake: SupabaseFake;

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => serviceFake.client),
}));

const CACHE_ESPERADO = "public, max-age=30, s-maxage=300, stale-while-revalidate=600";

function prepararConExito() {
  serviceFake.on("gym_config", "select").reply({ data: { id: "cfg1", gym_name: "CrossGym" } });
  serviceFake.on("gym_config_payment_methods", "select").reply({
    data: [{ id: "m1", payment_method: "efectivo" }],
  });
}

async function get() {
  const { GET } = await import("@/app/api/config/public/route");
  return GET();
}

function columnasSelect(tabla: string): string {
  const call = serviceFake.callsTo(tabla, "select")[0];
  const select = call?.filters.find((f) => f[0] === "select");
  return String(select?.[1] ?? "");
}

beforeEach(() => {
  serviceFake = createSupabaseFake();
});

// Precarga la ruta fuera del timeout de 5s de los tests (transform frio de
// next/server en suite paralela). Ver comentario en tasas-route.test.ts.
beforeAll(async () => {
  await import("@/app/api/config/public/route");
}, 30_000);

describe("GET /api/config/public — caché", () => {
  it("cachea la respuesta correcta", async () => {
    prepararConExito();
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe(CACHE_ESPERADO);
    const body = await res.json();
    expect(body.config.gym_name).toBe("CrossGym");
    expect(body.metodos).toHaveLength(1);
  });

  it("no cachea si falla la consulta de config", async () => {
    serviceFake.on("gym_config", "select").reply({ error: { message: "boom" } });
    serviceFake.on("gym_config_payment_methods", "select").reply({ data: [] });
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBeNull();
    expect((await res.json()).config).toBeNull();
  });

  it("no cachea si falla la consulta de métodos", async () => {
    serviceFake.on("gym_config", "select").reply({ data: { id: "cfg1" } });
    serviceFake.on("gym_config_payment_methods", "select").reply({ error: { message: "boom" } });
    const res = await get();
    expect(res.headers.get("cache-control")).toBeNull();
    expect((await res.json()).metodos).toEqual([]);
  });
});

describe("GET /api/config/public — columnas explícitas", () => {
  it("no usa select(*) y lista las 27 columnas del esquema crossgym", async () => {
    prepararConExito();
    await get();
    const columnas = columnasSelect("gym_config");
    expect(columnas).not.toContain("*");
    // Esquema de crossgym-prod/dev (ramas bolivares / bolivares-dev), verificado
    // contra el COPY de db/local/respaldo_crossgym_prod_...20261203_104943.dump.
    expect(columnas.split(",").map((c) => c.trim())).toEqual([
      "id", "logo_url", "gym_name", "max_members", "address", "phone_number",
      "contact_email", "schedule", "owner_name", "owner_email", "owner_phone",
      "billing_mode", "notifications_enabled", "push_enabled",
      "created_at", "updated_at", "created_by", "updated_by",
      "color_primario", "color_secundario", "color_fondo", "color_fuente",
      "font_family", "color_superficie", "color_borde", "bs_bank_info",
      "default_payment_method",
    ]);
  });

  it("no usa select(*) en los métodos de pago", async () => {
    prepararConExito();
    await get();
    const columnas = columnasSelect("gym_config_payment_methods");
    expect(columnas).not.toContain("*");
    expect(columnas.split(",").map((c) => c.trim())).toEqual([
      "id", "payment_method", "amount_monthly", "amount_inscription", "is_active",
      "effective_from", "effective_to", "created_at", "updated_at",
    ]);
  });
});
