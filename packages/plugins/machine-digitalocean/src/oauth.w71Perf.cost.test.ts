import { describe, expect, it } from "vitest";
import { digitalOceanOAuthStatus, refreshDigitalOceanOAuth } from "./oauth.js";

describe("machine-digitalocean OAuth W71 credential IPC concurrency cost contract", () => {
  it("overlaps independent credential.get reads in status() and refresh(), and credential.set writes in stage()", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const values: Record<string, string> = {
      expiresAtMs: String(Date.now() + 60_000),
      subject: "user-1",
      teamId: "team-1",
      displayName: "Team One",
      refreshToken: "ref-1",
    };
    const credentials = {
      get: async (key: string) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise<void>((r) => setTimeout(r, 20));
        inFlight -= 1;
        return values[key] ?? null;
      },
    };
    const status = await digitalOceanOAuthStatus({
      signal: new AbortController().signal,
      credentials,
    } as Parameters<typeof digitalOceanOAuthStatus>[0]);
    expect(status.status).toBe("connected");
    expect(maxInFlight).toBeGreaterThan(1);

    let setInFlight = 0;
    let maxSetInFlight = 0;
    maxInFlight = 0;
    const refresh = await refreshDigitalOceanOAuth({
      signal: new AbortController().signal,
      credentials,
      stagedCredentials: {
        set: async () => {
          setInFlight += 1;
          maxSetInFlight = Math.max(maxSetInFlight, setInFlight);
          await new Promise<void>((r) => setTimeout(r, 20));
          setInFlight -= 1;
        },
        delete: async () => {},
      },
      services: {
        http: {
          request: async (req: { url: string }) => ({
            status: 200,
            finalUrl: req.url,
            headers: {},
            body: new TextEncoder().encode(JSON.stringify({
              token_type: "Bearer",
              access_token: "acc-2",
              refresh_token: "ref-2",
              expires_in: 3600,
            })),
          }),
        },
      },
    } as unknown as Parameters<typeof refreshDigitalOceanOAuth>[0]);
    expect(refresh.status).toBe("connected");
    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxSetInFlight).toBeGreaterThan(1);
  });
});
