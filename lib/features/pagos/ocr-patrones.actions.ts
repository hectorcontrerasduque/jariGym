"use server";

import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  aprenderPatronDeFilas,
  obtenerCatalogoPatronesBase,
  type CatalogoPatronesOcr,
  type FilaJsonComprobante,
} from "./ocr";

const RUTA_CATALOGO = join(
  process.cwd(),
  "lib",
  "features",
  "pagos",
  "domain",
  "ocr-bancos.json"
);

/**
 * Lee el archivo ocr-bancos.json desde disco (o devuelve el catálogo base si no
 * está disponible).
 */
export async function leerCatalogoPatronesOcr(): Promise<CatalogoPatronesOcr> {
  try {
    const contenido = await readFile(RUTA_CATALOGO, "utf8");
    const parsed = JSON.parse(contenido) as Partial<CatalogoPatronesOcr>;
    if (Array.isArray(parsed.bancos)) {
      return { bancos: parsed.bancos };
    }
  } catch {
    // Fallback al JSON importado en memoria
  }
  return obtenerCatalogoPatronesBase();
}

/**
 * Actualiza el registro único del banco en ocr-bancos.json con las etiquetas
 * confirmadas por el usuario en la modal. Fail-open si el filesystem es solo lectura.
 */
export async function guardarPatronBancoOcr(
  banco: string,
  filas: FilaJsonComprobante[]
): Promise<CatalogoPatronesOcr> {
  const actual = await leerCatalogoPatronesOcr();
  const actualizado = aprenderPatronDeFilas(actual, banco, filas);
  try {
    await writeFile(RUTA_CATALOGO, `${JSON.stringify(actualizado, null, 2)}\n`, "utf8");
  } catch {
    // En entornos serverless (FS solo lectura) se conserva en memoria/cliente sin romper el flujo
  }
  return actualizado;
}
