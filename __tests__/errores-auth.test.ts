import { describe, it, expect } from "vitest";
import { mensajeErrorAuth } from "@/lib/features/auth/domain/errores";
import { messages } from "@/lib/messages";

describe("mensajeErrorAuth", () => {
  it("traduce 'Signups not allowed' al mensaje estándar de la app", () => {
    expect(mensajeErrorAuth("Signups not allowed for this instance")).toBe(messages.auth.userNotRegistered);
  });

  it("no distingue mayúsculas", () => {
    expect(mensajeErrorAuth("SIGNUPS NOT ALLOWED")).toBe(messages.auth.userNotRegistered);
  });

  it("traduce 'User not found'", () => {
    expect(mensajeErrorAuth("User not found")).toBe(messages.auth.userNotRegistered);
  });

  it("traduce 'Email not confirmed'", () => {
    expect(mensajeErrorAuth("Email not confirmed")).toBe(messages.auth.emailNotConfirmed);
  });

  it("un error desconocido se conserva tal cual", () => {
    expect(mensajeErrorAuth("server_error")).toBe("server_error");
  });

  it("sin descripción → null", () => {
    expect(mensajeErrorAuth(null)).toBeNull();
    expect(mensajeErrorAuth("")).toBeNull();
  });
});
