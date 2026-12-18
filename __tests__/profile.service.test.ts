/**
 * createOrUpdateUser: validation and partial updates.
 * Bug: changing a member's role from the Miembros page (PUT /api/profile with only
 * { role, inscription_admin_note }) failed with "Email inválido" because every call
 * required email and full_name, even updates of an existing profile by id.
 *
 * Auditoría: actorId es OBLIGATORIO en toda escritura (invariante created_by/updated_by).
 */
import { describe, it, expect } from "vitest";
import { createSupabaseFake, type SupabaseFake } from "./helpers/supabase-fake";
import {
  createOrUpdateUser,
  crearPerfil,
  actualizarPerfil,
  actualizarInscripcionPerfil,
  promoverSuperAdmin,
  type CambiosPerfil,
} from "@/lib/services/miembros/profile.service";

const ACTOR = "admin-1";

const existente = {
  id: "u1",
  email: "socio@gym.local",
  full_name: "DIEGO RAMÍREZ",
  role: "miembro",
  inscription_admin_note: null,
};

/** Existing profile found by id, then the update returns the merged row. */
function prepararActualizacion(fake: SupabaseFake) {
  fake.on("profiles", "select").reply({ data: existente });
  fake.on("profiles", "update").reply({ data: { ...existente, role: "super_admin" } });
}

describe("createOrUpdateUser — validación (comportamiento que se conserva)", () => {
  it("crear sin email → email_invalid", async () => {
    const fake = createSupabaseFake();
    await expect(
      createOrUpdateUser(fake.client, { email: undefined as unknown as string, full_name: "Ana", actorId: ACTOR })
    ).rejects.toThrow("email_invalid");
    expect(fake.calls).toHaveLength(0);
  });

  it("crear con nombre vacío → name_required", async () => {
    const fake = createSupabaseFake();
    await expect(
      createOrUpdateUser(fake.client, { email: "ana@gym.local", full_name: "  ", actorId: ACTOR })
    ).rejects.toThrow("name_required");
  });

  it("actualizar con un email inválido explícito → email_invalid", async () => {
    const fake = createSupabaseFake();
    await expect(
      createOrUpdateUser(fake.client, { id: "u1", email: "no-es-email", full_name: "Ana", actorId: ACTOR })
    ).rejects.toThrow("email_invalid");
  });

  it("actualizar con un nombre de más de 200 caracteres → name_too_long", async () => {
    const fake = createSupabaseFake();
    await expect(
      createOrUpdateUser(fake.client, {
        id: "u1",
        email: "socio@gym.local",
        full_name: "A".repeat(201),
        actorId: ACTOR,
      })
    ).rejects.toThrow("name_too_long");
  });

  it("actualización completa (pantalla Perfil): guarda nombre en mayúsculas, email y demás campos", async () => {
    const fake = createSupabaseFake();
    prepararActualizacion(fake);
    await createOrUpdateUser(fake.client, {
      id: "u1",
      email: "socio@gym.local",
      full_name: "diego ramírez ",
      phone_number: "+584141234567",
      arrival_time: "07:00",
      isSuperAdmin: true,
      actorId: ACTOR,
    });
    expect(fake.callsTo("profiles", "update")[0].payload).toEqual({
      full_name: "DIEGO RAMÍREZ",
      email: "socio@gym.local",
      phone_number: "+584141234567",
      arrival_time: "07:00",
      updated_by: ACTOR,
    });
  });
});

describe("createOrUpdateUser — actualización parcial por id (bug del cambio de rol)", () => {
  it("solo rol + nota (lo que envía Miembros) actualiza solo esos campos", async () => {
    const fake = createSupabaseFake();
    prepararActualizacion(fake);
    const r = await createOrUpdateUser(fake.client, {
      id: "u1",
      email: undefined as unknown as string, // /api/profile passes updates.email || undefined
      full_name: "", // /api/profile passes updates.full_name || ""
      role: "super_admin",
      inscription_admin_note: "* 24/9/2026 Dueño - Super Admin activado",
      isSuperAdmin: true,
      actorId: ACTOR,
    });
    expect(fake.callsTo("profiles", "update")[0].payload).toEqual({
      role: "super_admin",
      inscription_admin_note: "* 24/9/2026 Dueño - Super Admin activado",
      updated_by: ACTOR,
    });
    expect(fake.callsTo("profiles", "update")[0].filters).toContainEqual(["eq", "id", "u1"]);
    expect(r.user).toMatchObject({ id: "u1", role: "super_admin" });
    // No email/Auth changes
    expect(fake.calls.filter((c) => c.kind === "auth")).toHaveLength(0);
  });

  it("cambio de contraseña de un no-admin sin email: verifica la actual con el email del perfil", async () => {
    const fake = createSupabaseFake();
    prepararActualizacion(fake);
    await createOrUpdateUser(fake.client, {
      id: "u1",
      email: undefined as unknown as string,
      full_name: "",
      newPassword: "nueva123",
      currentPassword: "vieja123",
      isSuperAdmin: false,
      actorId: ACTOR,
    });
    const login = fake.calls.find((c) => c.kind === "auth" && c.table === "signInWithPassword");
    expect(login?.payload).toEqual([{ email: "socio@gym.local", password: "vieja123" }]);
  });
});

describe("createOrUpdateUser — actor obligatorio", () => {
  it("update sin actorId → actor_required (no toca la BD)", async () => {
    const fake = createSupabaseFake();
    await expect(
      createOrUpdateUser(fake.client, {
        id: "u1",
        email: undefined as unknown as string,
        full_name: "",
        role: "super_admin",
        actorId: undefined as unknown as string,
      })
    ).rejects.toThrow("actor_required");
    expect(fake.calls).toHaveLength(0);
  });

  it("alta sin actorId → actor_required (no toca la BD)", async () => {
    const fake = createSupabaseFake();
    await expect(
      createOrUpdateUser(fake.client, {
        email: "nuevo2@gym.local",
        full_name: "Otro Miembro",
        actorId: undefined as unknown as string,
      })
    ).rejects.toThrow("actor_required");
    expect(fake.calls).toHaveLength(0);
  });

  it("update con actorId escribe updated_by con el actor", async () => {
    const fake = createSupabaseFake();
    prepararActualizacion(fake);
    await createOrUpdateUser(fake.client, {
      id: "u1",
      email: undefined as unknown as string,
      full_name: "",
      role: "super_admin",
      actorId: ACTOR,
    });
    expect(fake.callsTo("profiles", "update")[0].payload).toEqual({
      role: "super_admin",
      updated_by: ACTOR,
    });
  });

  it("alta con actorId escribe created_by", async () => {
    const fake = createSupabaseFake();
    fake.on("profiles", "select").reply({ data: null }); // sin duplicado
    fake.onAuth("admin.listUsers").reply({ data: { users: [] } });
    fake.onAuth("admin.createUser").reply({ data: { user: { id: "nuevo-1" } } });
    fake.on("profiles", "upsert").reply({ data: { id: "nuevo-1" } });

    await createOrUpdateUser(fake.client, {
      email: "nuevo@gym.local",
      full_name: "Nuevo Miembro",
      actorId: ACTOR,
    });

    expect(fake.callsTo("profiles", "upsert")[0].payload).toMatchObject({
      id: "nuevo-1",
      created_by: ACTOR,
    });
    // Un INSERT no toca updated_by
    expect(fake.callsTo("profiles", "upsert")[0].payload).not.toHaveProperty("updated_by");
  });
});

describe("primitivas centralizadas de profiles", () => {
  it("crearPerfil: INSERT con created_by = actor", async () => {
    const fake = createSupabaseFake();
    fake.on("profiles", "upsert").reply({ data: { id: "u1" } });

    await crearPerfil(fake.client, ACTOR, { id: "u1", email: "a@gym.local", full_name: "ANA" });

    const call = fake.callsTo("profiles", "upsert")[0];
    expect(call.payload).toMatchObject({ id: "u1", created_by: ACTOR });
    expect(call.payload).not.toHaveProperty("updated_by");
  });

  it("crearPerfil sin actor → actor_required sin tocar la BD", async () => {
    const fake = createSupabaseFake();
    await expect(
      crearPerfil(fake.client, undefined as unknown as string, { id: "u1", email: "a@gym.local", full_name: "ANA" })
    ).rejects.toThrow("actor_required");
    expect(fake.calls).toHaveLength(0);
  });

  it("actualizarPerfil: UPDATE con updated_by = actor y filtro eq id", async () => {
    const fake = createSupabaseFake();
    fake.on("profiles", "update").reply({ data: { id: "u1" } });

    await actualizarPerfil(fake.client, ACTOR, "u1", { activo: false });

    const call = fake.callsTo("profiles", "update")[0];
    expect(call.payload).toEqual({ activo: false, updated_by: ACTOR });
    expect(call.filters).toContainEqual(["eq", "id", "u1"]);
  });

  it("actualizarPerfil rechaza campos estructurales (campo_bloqueado)", async () => {
    const fake = createSupabaseFake();
    await expect(
      actualizarPerfil(fake.client, ACTOR, "u1", { id: "hackeado" } as unknown as CambiosPerfil)
    ).rejects.toThrow("campo_bloqueado");
    await expect(
      actualizarPerfil(fake.client, ACTOR, "u1", { created_by: "otro" } as unknown as CambiosPerfil)
    ).rejects.toThrow("campo_bloqueado");
    expect(fake.calls).toHaveLength(0);
  });

  it("actualizarInscripcionPerfil: los 3 campos de inscripción + updated_by", async () => {
    const fake = createSupabaseFake();
    fake.on("profiles", "update").reply({ data: null });

    await actualizarInscripcionPerfil(fake.client, ACTOR, "u1", { cubierta: true, montoPagado: 50 });

    const call = fake.callsTo("profiles", "update")[0];
    expect(call.payload).toMatchObject({
      inscription_paid: true,
      inscription_amount_paid: 50,
      updated_by: ACTOR,
    });
    expect(call.payload.inscription_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(call.filters).toContainEqual(["eq", "id", "u1"]);
  });

  it("promoverSuperAdmin: rol + estado + nombre + updated_by", async () => {
    const fake = createSupabaseFake();
    fake.on("profiles", "update").reply({ data: { id: "u1" } });

    await promoverSuperAdmin(fake.client, ACTOR, "u1", "DUEÑO GIMNASIO");

    const call = fake.callsTo("profiles", "update")[0];
    expect(call.payload).toEqual({
      role: "super_admin",
      activo: true,
      registered: true,
      full_name: "DUEÑO GIMNASIO",
      updated_by: ACTOR,
    });
  });
});
