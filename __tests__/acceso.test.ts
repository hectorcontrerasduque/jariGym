import { describe, it, expect } from "vitest";
import { evaluarAcceso, type PerfilAcceso } from "@/lib/features/auth/domain/acceso";

const miembro: PerfilAcceso = {
  id: "u1",
  role: "miembro",
  activo: true,
  registered: true,
};

describe("evaluarAcceso (login OAuth)", () => {
  it("sin perfil → sin_perfil", () => {
    expect(evaluarAcceso(null, "u1")).toEqual({ permitido: false, motivo: "sin_perfil" });
  });

  it("perfil con el mismo correo pero otro auth user id → otra_cuenta", () => {
    expect(evaluarAcceso(miembro, "otro-id")).toEqual({ permitido: false, motivo: "otra_cuenta" });
  });

  it("miembro activo y registrado → permitido", () => {
    expect(evaluarAcceso(miembro, "u1")).toEqual({ permitido: true, esSuperAdmin: false });
  });

  it("miembro inactivo → inactivo", () => {
    expect(evaluarAcceso({ ...miembro, activo: false }, "u1")).toEqual({ permitido: false, motivo: "inactivo" });
  });

  it("activo null se trata como activo (legacy)", () => {
    expect(evaluarAcceso({ ...miembro, activo: null }, "u1")).toEqual({ permitido: true, esSuperAdmin: false });
  });

  it("miembro sin registrar → no_registrado", () => {
    expect(evaluarAcceso({ ...miembro, registered: false }, "u1")).toEqual({ permitido: false, motivo: "no_registrado" });
  });

  it("super_admin activo → permitido aunque no esté registered", () => {
    expect(evaluarAcceso({ ...miembro, role: "super_admin", registered: false }, "u1")).toEqual({
      permitido: true,
      esSuperAdmin: true,
    });
  });

  it("super_admin inactivo → inactivo", () => {
    expect(evaluarAcceso({ ...miembro, role: "super_admin", activo: false }, "u1")).toEqual({
      permitido: false,
      motivo: "inactivo",
    });
  });

  it("técnico sin perfil → permitido para hacer el bootstrap de configuración", () => {
    expect(evaluarAcceso(null, "u1", { esTecnico: true })).toEqual({
      permitido: true,
      esSuperAdmin: true,
      sinPerfil: true,
    });
  });

  it("sin perfil y sin ser técnico → sin_perfil", () => {
    expect(evaluarAcceso(null, "u1", { esTecnico: false })).toEqual({ permitido: false, motivo: "sin_perfil" });
  });

  it("técnico con perfil ajeno (mismo correo, otro id) → otra_cuenta", () => {
    expect(evaluarAcceso(miembro, "otro-id", { esTecnico: true })).toEqual({
      permitido: false,
      motivo: "otra_cuenta",
    });
  });
});
