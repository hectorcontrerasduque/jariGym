import { describe, it, expect, vi, afterEach } from "vitest";
import { fetchConfigPublica } from "@/lib/features/config/public-client";

const respuesta = {
  config: { id: "cfg1", gym_name: "Gym" },
  metodos: [{ payment_method: "efectivo", is_active: true }],
};

function stubFetch() {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => respuesta,
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("fetchConfigPublica", () => {
  it("deduplica llamadas concurrentes en un solo request", async () => {
    const fetchMock = stubFetch();

    const [a, b, c] = await Promise.all([
      fetchConfigPublica(),
      fetchConfigPublica(),
      fetchConfigPublica(),
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(a).toEqual(b);
    expect(b).toEqual(c);
    expect(a.config?.gym_name).toBe("Gym");
    expect(a.metodos).toHaveLength(1);
  });

  it("una llamada posterior vuelve a consultar (no hay caché persistente)", async () => {
    const fetchMock = stubFetch();

    await fetchConfigPublica();
    await fetchConfigPublica();

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("usa un URL fresco para evitar caché", async () => {
    const fetchMock = stubFetch();

    await fetchConfigPublica();

    const url = fetchMock.mock.calls[0][0] as string;
    expect(url).toMatch(/^\/api\/config\/public\?t=\d+$/);
    expect(fetchMock.mock.calls[0][1]).toEqual({ cache: "no-store" });
  });

  it("propaga el error si la respuesta no es ok", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 500 }));

    await expect(fetchConfigPublica()).rejects.toThrow("config_public_500");
  });
});
