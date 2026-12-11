import { describe, expect, it } from "vitest";
import {
  comprimirImagen,
  esImagenComprimible,
  extensionDeImagen,
} from "@/lib/features/pagos/comprimir-imagen";

function archivo(tipo: string, nombre: string, bytes = 500 * 1024): File {
  return new File([new Uint8Array(bytes)], nombre, { type: tipo });
}

describe("extensionDeImagen", () => {
  it("mapea jpeg a jpg y conserva webp/png", () => {
    expect(extensionDeImagen("image/jpeg")).toBe("jpg");
    expect(extensionDeImagen("image/webp")).toBe("webp");
    expect(extensionDeImagen("image/png")).toBe("png");
  });

  it("cae a jpg ante tipos desconocidos o vacíos", () => {
    expect(extensionDeImagen("")).toBe("jpg");
    expect(extensionDeImagen("image/svg+xml")).toBe("jpg");
  });
});

describe("esImagenComprimible", () => {
  it("acepta imágenes que no son gif", () => {
    expect(esImagenComprimible(archivo("image/png", "a.png"))).toBe(true);
    expect(esImagenComprimible(archivo("image/jpeg", "a.jpg"))).toBe(true);
    expect(esImagenComprimible(archivo("image/webp", "a.webp"))).toBe(true);
  });

  it("rechaza gif, pdf y archivos sin tipo", () => {
    expect(esImagenComprimible(archivo("image/gif", "a.gif"))).toBe(false);
    expect(esImagenComprimible(archivo("application/pdf", "a.pdf"))).toBe(false);
    expect(esImagenComprimible(archivo("", "a.bin"))).toBe(false);
  });
});

describe("comprimirImagen", () => {
  it("devuelve el archivo tal cual si no es imagen comprimible", async () => {
    const pdf = archivo("application/pdf", "recibo.pdf");
    await expect(comprimirImagen(pdf)).resolves.toBe(pdf);
  });

  it("nunca bloquea el envío: sin canvas disponible devuelve el original", async () => {
    const foto = archivo("image/png", "foto.png", 900 * 1024);
    const resultado = await comprimirImagen(foto);
    expect(resultado).toBe(foto);
    expect(resultado.name).toBe("foto.png");
  });

  it("acepta las opciones del logo (512px + webp) sin lanzar", async () => {
    const logo = archivo("image/png", "logo.png", 700 * 1024);
    const resultado = await comprimirImagen(logo, {
      maxLado: 512,
      calidad: 0.85,
      mime: "image/webp",
    });
    expect(resultado).toBe(logo);
  });
});
