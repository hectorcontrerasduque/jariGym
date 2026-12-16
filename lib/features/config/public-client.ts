import type { GymConfig, PaymentMethod } from "@/lib/types";

export interface ConfigPublica {
  config: GymConfig | null;
  metodos: PaymentMethod[];
}

let enVuelo: Promise<ConfigPublica> | null = null;

export function fetchConfigPublica(): Promise<ConfigPublica> {
  if (!enVuelo) {
    enVuelo = (async () => {
      const res = await fetch(`/api/config/public?t=${Date.now()}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`config_public_${res.status}`);
      const data = (await res.json()) as Partial<ConfigPublica>;
      return {
        config: data.config ?? null,
        metodos: Array.isArray(data.metodos) ? data.metodos : [],
      };
    })().finally(() => {
      enVuelo = null;
    });
  }
  return enVuelo;
}
