export interface PerfilAcceso {
  id: string;
  role: "super_admin" | "miembro";
  activo: boolean | null;
  registered: boolean;
}

export interface OpcionesAcceso {
  esTecnico?: boolean;
}

export type MotivoDenegacion = "sin_perfil" | "otra_cuenta" | "inactivo" | "no_registrado";

export type ResultadoAcceso =
  | { permitido: true; esSuperAdmin: boolean; sinPerfil?: boolean }
  | { permitido: false; motivo: MotivoDenegacion };

export function evaluarAcceso(
  perfil: PerfilAcceso | null,
  authUserId: string,
  opciones: OpcionesAcceso = {}
): ResultadoAcceso {
  if (!perfil) {
    if (opciones.esTecnico) return { permitido: true, esSuperAdmin: true, sinPerfil: true };
    return { permitido: false, motivo: "sin_perfil" };
  }
  if (perfil.id !== authUserId) return { permitido: false, motivo: "otra_cuenta" };
  if (perfil.activo === false) return { permitido: false, motivo: "inactivo" };
  if (perfil.role === "super_admin") return { permitido: true, esSuperAdmin: true };
  if (perfil.registered !== true) return { permitido: false, motivo: "no_registrado" };
  return { permitido: true, esSuperAdmin: false };
}
