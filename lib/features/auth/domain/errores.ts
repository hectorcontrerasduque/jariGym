import { messages } from "@/lib/messages";

interface ErrorConocido {
  patron: RegExp;
  mensaje: string;
}

const ERRORES_CONOCIDOS: ErrorConocido[] = [
  { patron: /signups? not allowed/i, mensaje: messages.auth.userNotRegistered },
  { patron: /user not found/i, mensaje: messages.auth.userNotRegistered },
  { patron: /email not confirmed/i, mensaje: messages.auth.emailNotConfirmed },
];

export function mensajeErrorAuth(descripcion: string | null | undefined): string | null {
  if (!descripcion) return null;
  const conocido = ERRORES_CONOCIDOS.find(({ patron }) => patron.test(descripcion));
  return conocido ? conocido.mensaje : descripcion;
}
