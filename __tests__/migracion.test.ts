import { describe, it, expect, vi, beforeEach } from "vitest";

const mockSupabase = {
  from: vi.fn(),
  rpc: vi.fn(),
  auth: {
    signInWithPassword: vi.fn(),
    admin: {
      createUser: vi.fn(),
      deleteUser: vi.fn(),
      listUsers: vi.fn(),
      generateLink: vi.fn(),
    },
  },
};

const mockAuthClient = {
  auth: { getUser: vi.fn() },
  from: vi.fn(),
};

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => mockSupabase),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => mockAuthClient),
}));

vi.mock("@/lib/services/email/email.service", () => ({
  sendWelcomeEmail: vi.fn(),
}));

vi.mock("@/lib/middleware/rate-limit", () => ({
  applyRateLimit: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/lib/utils/sanitize", () => ({
  sanitizeOrFilter: vi.fn((words: string[]) => 
    words.map(w => `nombre.ilike.${w}%`).join(",")
  ),
}));

function chainReturn(data: unknown, error: unknown = null) {
  const chain: Record<string, ReturnType<typeof vi.fn>> = {};
  const methods = [
    "select", "insert", "update", "upsert", "delete",
    "eq", "neq", "ilike", "or", "in", "order", "limit",
    "maybeSingle", "single",
  ];
  for (const m of methods) {
    // eslint-disable-next-line security/detect-object-injection
    chain[m] = vi.fn(() => chain);
  }
  chain.then = (resolve: (value: unknown) => void, reject?: (reason: unknown) => void) => {
    if (error && reject) reject(error);
    else resolve({ data, error });
    return chain;
  };
  return chain;
}

function makeReq(body: Record<string, unknown>) {
  return new Request("http://localhost/api/migracion", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const baseBody = {
  nombreCompleto: "HAIDEE",
  phone_number: "1234",
  correo: "haidee@test.com",
  password: "123456",
};

describe("Migración API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthClient.auth.getUser.mockResolvedValue({ data: { user: { id: "admin-1" } } });
    mockAuthClient.from.mockReturnValue(chainReturn({ role: "super_admin" }));
  });

  it("rechaza si no hay sesión", async () => {
    mockAuthClient.auth.getUser.mockResolvedValueOnce({ data: { user: null } });

    const req = makeReq(baseBody);
    const { POST } = await import("@/app/api/migracion/route");
    const res = await POST(req);
    await res.json();

    expect(res.status).toBe(401);
    expect(mockSupabase.auth.admin.createUser).not.toHaveBeenCalled();
  });

  it("rechaza si el usuario autenticado no es super_admin", async () => {
    mockAuthClient.from.mockReturnValueOnce(chainReturn({ role: "miembro" }));

    const req = makeReq(baseBody);
    const { POST } = await import("@/app/api/migracion/route");
    const res = await POST(req);
    await res.json();

    expect(res.status).toBe(403);
    expect(mockSupabase.auth.admin.createUser).not.toHaveBeenCalled();
    expect(mockSupabase.rpc).not.toHaveBeenCalled();
  });

  it("falla si faltan campos obligatorios", { timeout: 15000 }, async () => {
    const req = makeReq({ nombreCompleto: "" });
    const { POST } = await import("@/app/api/migracion/route");
    const res = await POST(req);
    await res.json();
    expect(res.status).toBe(400);
  });

  it("falla si email es inválido", async () => {
    const req = makeReq({ ...baseBody, correo: "noemail" });
    const { POST } = await import("@/app/api/migracion/route");
    const res = await POST(req);
    await res.json();
    expect(res.status).toBe(400);
  });

  it("falla si password tiene menos de 6 caracteres", async () => {
    const req = makeReq({ ...baseBody, password: "12345" });
    const { POST } = await import("@/app/api/migracion/route");
    const res = await POST(req);
    await res.json();
    expect(res.status).toBe(400);
  });

  it("falla si no hay gym_config", async () => {
    mockSupabase.from.mockImplementation((table: string) => {
      if (table === "gym_config") return chainReturn(null);
      return chainReturn(null);
    });

    const req = makeReq(baseBody);
    const { POST } = await import("@/app/api/migracion/route");
    const res = await POST(req);
    await res.json();
    expect(res.status).toBe(400);
  });

  it("falla si no hay registros en tabla migracion", async () => {
    mockSupabase.from.mockImplementation((table: string) => {
      if (table === "gym_config") return chainReturn({ id: "1" });
      if (table === "gym_config_payment_methods") return chainReturn({ amount_monthly: 20, amount_inscription: 10 });
      if (table === "migracion") return chainReturn([]);
      return chainReturn(null);
    });

    const req = makeReq(baseBody);
    const { POST } = await import("@/app/api/migracion/route");
    const res = await POST(req);
    await res.json();
    expect(res.status).toBe(404);
  });

  it("falla si nombre exacto ya fue migrado", async () => {
    let migracionCallCount = 0;
    mockSupabase.from.mockImplementation((table: string) => {
      if (table === "gym_config") return chainReturn({ id: "1" });
      if (table === "migracion") {
        migracionCallCount++;
        // 1st call: fuzzy search with migrado="no" → empty (no unmigrated records)
        // 2nd call: check migrado="si" → found (already migrated)
        if (migracionCallCount === 1) return chainReturn([]);
        return chainReturn([{ nombre: "HAIDEE", correo: "haidee@test.com" }]);
      }
      return chainReturn(null);
    });

    const req = makeReq(baseBody);
    const { POST } = await import("@/app/api/migracion/route");
    const res = await POST(req);
    await res.json();
    expect(res.status).toBe(400);
  });

  it("exitoso: crea usuario + pagos + inscripcion", async () => {
    const profileUpdates: Record<string, unknown>[] = [];
    mockSupabase.from.mockImplementation((table: string) => {
      if (table === "gym_config") return chainReturn({ id: "1" });
      if (table === "gym_config_payment_methods") return chainReturn({ amount_monthly: 10, amount_inscription: 5 });
      if (table === "migracion") return chainReturn([
        { id: "m1", nombre: "HAIDEE", correo: "haidee@test.com", mes_pagar: 1, anio_pagar: 2026, estado: "pagado", migrado: "no" },
        { id: "m2", nombre: "HAIDEE", correo: "haidee@test.com", mes_pagar: 2, anio_pagar: 2026, estado: "pagado", migrado: "no" },
      ]);
      if (table === "payment_detail") return chainReturn([{ payment_amount: 5 }]);
      if (table === "profiles") {
        const chain = chainReturn(null);
        const originalUpdate = chain.update;
        chain.update = vi.fn((payload: unknown) => {
          profileUpdates.push(payload as Record<string, unknown>);
          return originalUpdate(payload);
        });
        return chain;
      }
      if (table === "password_reset_tokens") return chainReturn(null);
      return chainReturn(null);
    });
    mockSupabase.rpc.mockResolvedValue({
      data: { pagos_creados: 2, pagos_actualizados: 0 },
      error: null,
    });
    mockSupabase.auth.admin.createUser.mockResolvedValue({
      data: { user: { id: "user-1" } },
      error: null,
    });
    mockSupabase.auth.admin.listUsers.mockResolvedValue({
      data: { users: [] },
      error: null,
    });

    const req = makeReq(baseBody);
    const { POST } = await import("@/app/api/migracion/route");
    const res = await POST(req);
    const _body = await res.json();

    expect(res.status).toBe(200);
    expect(_body.success).toBe(true);
    expect(_body.pagosCreados).toBeGreaterThanOrEqual(1);
    expect(profileUpdates).toContainEqual({ inscription_amount_paid: 5, updated_by: "admin-1" });
  });

  it("exitoso con selectedNombre diferente", async () => {
    mockSupabase.from.mockImplementation((table: string) => {
      if (table === "gym_config") return chainReturn({ id: "1" });
      if (table === "gym_config_payment_methods") return chainReturn({ amount_monthly: 10, amount_inscription: 5 });
      if (table === "migracion") return chainReturn([
        { id: "m1", nombre: "HAIDEE LOPEZ", correo: "haidee@test.com", mes_pagar: 1, anio_pagar: 2026, estado: "pagado", migrado: "no" },
      ]);
      if (table === "profiles") return chainReturn(null);
      if (table === "password_reset_tokens") return chainReturn(null);
      return chainReturn(null);
    });
    mockSupabase.rpc.mockResolvedValue({
      data: { pagos_creados: 1, pagos_actualizados: 0 },
      error: null,
    });
    mockSupabase.auth.admin.createUser.mockResolvedValue({
      data: { user: { id: "user-1" } },
      error: null,
    });
    mockSupabase.auth.admin.listUsers.mockResolvedValue({
      data: { users: [] },
      error: null,
    });

    const req = makeReq({ ...baseBody, selectedNombre: "HAIDEE LOPEZ" });
    const { POST } = await import("@/app/api/migracion/route");
    const res = await POST(req);
    const _body = await res.json();

    expect(res.status).toBe(200);
    expect(_body.success).toBe(true);
  });

  it("exitoso: usuario existente actualiza profile y pagos con su contraseña", async () => {
    mockSupabase.from.mockImplementation((table: string) => {
      if (table === "gym_config") return chainReturn({ id: "1" });
      if (table === "gym_config_payment_methods") return chainReturn({ amount_monthly: 10, amount_inscription: 5 });
      if (table === "migracion") return chainReturn([
        { id: "m1", nombre: "HAIDEE", correo: "haidee@test.com", mes_pagar: 1, anio_pagar: 2026, estado: "pagado", migrado: "no" },
      ]);
      if (table === "profiles") return chainReturn({ id: "existing-user", email: "haidee@test.com" });
      if (table === "password_reset_tokens") return chainReturn(null);
      return chainReturn(null);
    });
    mockSupabase.auth.signInWithPassword.mockResolvedValue({
      data: { user: { id: "existing-user" }, session: {} },
      error: null,
    });
    mockSupabase.rpc.mockResolvedValue({
      data: { pagos_creados: 1, pagos_actualizados: 0 },
      error: null,
    });

    const req = makeReq({ ...baseBody, currentPassword: "actual123" });
    const { POST } = await import("@/app/api/migracion/route");
    const res = await POST(req);
    const _body = await res.json();

    expect(res.status).toBe(200);
    expect(_body.success).toBe(true);
    expect(_body.existingUser).toBe(true);
    expect(mockSupabase.auth.signInWithPassword).toHaveBeenCalledWith({
      email: baseBody.correo,
      password: "actual123",
    });
  });

  it("rechaza asociar pagos a un perfil existente sin su contraseña actual", async () => {
    mockSupabase.from.mockImplementation((table: string) => {
      if (table === "profiles") return chainReturn({ id: "existing-user" });
      return chainReturn(null);
    });

    const req = makeReq(baseBody);
    const { POST } = await import("@/app/api/migracion/route");
    const res = await POST(req);
    await res.json();

    expect(res.status).toBe(409);
    expect(mockSupabase.auth.signInWithPassword).not.toHaveBeenCalled();
    expect(mockSupabase.auth.admin.createUser).not.toHaveBeenCalled();
    expect(mockSupabase.rpc).not.toHaveBeenCalled();
  });

  it("rechaza un perfil existente si la contraseña actual es incorrecta", async () => {
    mockSupabase.from.mockImplementation((table: string) => {
      if (table === "profiles") return chainReturn({ id: "existing-user" });
      return chainReturn(null);
    });
    mockSupabase.auth.signInWithPassword.mockResolvedValue({
      data: { user: null, session: null },
      error: { message: "Invalid login credentials" },
    });

    const req = makeReq({ ...baseBody, currentPassword: "incorrecta" });
    const { POST } = await import("@/app/api/migracion/route");
    const res = await POST(req);
    await res.json();

    expect(res.status).toBe(401);
    expect(mockSupabase.auth.admin.createUser).not.toHaveBeenCalled();
    expect(mockSupabase.rpc).not.toHaveBeenCalled();
  });

  it("solo procesa registros pagado y suspendido, no debe", async () => {
    mockSupabase.from.mockImplementation((table: string) => {
      if (table === "gym_config") return chainReturn({ id: "1" });
      if (table === "gym_config_payment_methods") return chainReturn({ amount_monthly: 10, amount_inscription: 0 });
      if (table === "migracion") return chainReturn([
        { id: "m1", nombre: "HAIDEE", correo: "haidee@test.com", mes_pagar: 1, anio_pagar: 2026, estado: "pagado", migrado: "no" },
        { id: "m2", nombre: "HAIDEE", correo: "haidee@test.com", mes_pagar: 2, anio_pagar: 2026, estado: "debe", migrado: "no" },
        { id: "m3", nombre: "HAIDEE", correo: "haidee@test.com", mes_pagar: 3, anio_pagar: 2026, estado: "suspendido", migrado: "no" },
      ]);
      if (table === "profiles") return chainReturn(null);
      if (table === "password_reset_tokens") return chainReturn(null);
      return chainReturn(null);
    });
    mockSupabase.rpc.mockResolvedValue({
      data: { pagos_creados: 2, pagos_actualizados: 0 },
      error: null,
    });
    mockSupabase.auth.admin.createUser.mockResolvedValue({
      data: { user: { id: "user-1" } },
      error: null,
    });
    mockSupabase.auth.admin.listUsers.mockResolvedValue({
      data: { users: [] },
      error: null,
    });

    const req = makeReq(baseBody);
    const { POST } = await import("@/app/api/migracion/route");
    const res = await POST(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    // pagado → aprobado, suspendido after pagado → suspendido, debe → skipped
    expect(body.pagosCreados).toBe(2);
  });

  it("RPC falla: migracion NO debe ser modificada", async () => {
    const migracionUpdateSpy = vi.fn();
    mockSupabase.from.mockImplementation((table: string) => {
      if (table === "gym_config") return chainReturn({ id: "1" });
      if (table === "gym_config_payment_methods") return chainReturn({ amount_monthly: 10, amount_inscription: 5 });
      if (table === "migracion") {
        const chain = chainReturn([
          { id: "m1", nombre: "HAIDEE", correo: "haidee@test.com", mes_pagar: 1, anio_pagar: 2026, estado: "pagado", migrado: "no" },
        ]);
        const originalUpdate = chain.update;
        chain.update = vi.fn((...args: unknown[]) => {
          migracionUpdateSpy(...args);
          return originalUpdate(...args);
        });
        return chain;
      }
      if (table === "profiles") return chainReturn(null);
      return chainReturn(null);
    });
    mockSupabase.rpc.mockResolvedValue({
      data: null,
      error: { message: "function does not exist", code: "42883" },
    });
    mockSupabase.auth.admin.createUser.mockResolvedValue({
      data: { user: { id: "user-1" } },
      error: null,
    });
    mockSupabase.auth.admin.listUsers.mockResolvedValue({
      data: { users: [] },
      error: null,
    });

    const req = makeReq(baseBody);
    const { POST } = await import("@/app/api/migracion/route");
    const res = await POST(req);
    const body = await res.json();

    expect(res.status).toBe(500);
    expect(migracionUpdateSpy).not.toHaveBeenCalled();
    expect(body.error).toBeDefined();
  });

  it("rechaza un correo que no está en los registros del nombre", async () => {
    mockSupabase.from.mockImplementation((table: string) => {
      if (table === "gym_config") return chainReturn({ id: "1" });
      if (table === "gym_config_payment_methods") return chainReturn({ amount_monthly: 10, amount_inscription: 5 });
      if (table === "migracion") return chainReturn([
        { id: 1, nombre: "HAIDEE", correo: "otra@test.com", mes_pagar: 1, anio_pagar: 2026, estado: "pagado", migrado: "no" },
      ]);
      return chainReturn(null);
    });

    const req = makeReq(baseBody);
    const { POST } = await import("@/app/api/migracion/route");
    const res = await POST(req);
    await res.json();

    expect(res.status).toBe(403);
    expect(mockSupabase.auth.admin.createUser).not.toHaveBeenCalled();
    expect(mockSupabase.rpc).not.toHaveBeenCalled();
  });

  it("rechaza registros sin correo registrado", async () => {
    mockSupabase.from.mockImplementation((table: string) => {
      if (table === "gym_config") return chainReturn({ id: "1" });
      if (table === "gym_config_payment_methods") return chainReturn({ amount_monthly: 10, amount_inscription: 5 });
      if (table === "migracion") return chainReturn([
        { id: 1, nombre: "HAIDEE", correo: null, mes_pagar: 1, anio_pagar: 2026, estado: "pagado", migrado: "no" },
      ]);
      return chainReturn(null);
    });

    const req = makeReq(baseBody);
    const { POST } = await import("@/app/api/migracion/route");
    const res = await POST(req);
    await res.json();

    expect(res.status).toBe(403);
    expect(mockSupabase.rpc).not.toHaveBeenCalled();
  });

  it("solo migra las filas cuyo correo es el reclamado", async () => {
    mockSupabase.from.mockImplementation((table: string) => {
      if (table === "gym_config") return chainReturn({ id: "1" });
      if (table === "gym_config_payment_methods") return chainReturn({ amount_monthly: 10, amount_inscription: 0 });
      if (table === "migracion") return chainReturn([
        { id: 101, nombre: "HAIDEE", correo: "haidee@test.com", mes_pagar: 1, anio_pagar: 2026, estado: "pagado", migrado: "no" },
        { id: 102, nombre: "HAIDEE", correo: "HAIDEE@test.com", mes_pagar: 2, anio_pagar: 2026, estado: "pagado", migrado: "no" },
        { id: 999, nombre: "HAIDEE", correo: "otra@test.com", mes_pagar: 3, anio_pagar: 2026, estado: "pagado", migrado: "no" },
      ]);
      if (table === "payment_detail") return chainReturn([{ payment_amount: 10 }]);
      if (table === "profiles") return chainReturn(null);
      return chainReturn(null);
    });
    mockSupabase.rpc.mockResolvedValue({
      data: { pagos_creados: 2, pagos_actualizados: 0 },
      error: null,
    });
    mockSupabase.auth.admin.createUser.mockResolvedValue({
      data: { user: { id: "user-1" } },
      error: null,
    });
    mockSupabase.auth.admin.listUsers.mockResolvedValue({
      data: { users: [] },
      error: null,
    });

    const req = makeReq(baseBody);
    const { POST } = await import("@/app/api/migracion/route");
    const res = await POST(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    const rpcCall = mockSupabase.rpc.mock.calls.find((c) => c[0] === "migrar_miembro_pago");
    expect(rpcCall?.[1]?.p_migracion_ids).toEqual([101, 102]);
    expect(body.pagosCreados).toBe(2);
  });
});
