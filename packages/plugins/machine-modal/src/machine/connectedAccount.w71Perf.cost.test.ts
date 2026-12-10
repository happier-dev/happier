import { describe, expect, it } from "vitest";
import { MODAL_CONNECTED_ACCOUNT_RUNTIME } from "./connectedAccount.js";

describe("machine-modal connectedAccount W71 credential IPC concurrency cost contract", () => {
  it("overlaps tokenId and tokenSecret reads in status()", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const values: Record<string, string> = { tokenId: "ak-1", tokenSecret: "as-1" };
    const res = await MODAL_CONNECTED_ACCOUNT_RUNTIME.status({
      signal: new AbortController().signal,
      configuration: { values: { serverUrl: "https://api.modal.com" } },
      credentials: {
        get: async (key: string) => {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await new Promise<void>((r) => setTimeout(r, 20));
          inFlight -= 1;
          return values[key] ?? null;
        },
      },
    } as unknown as Parameters<typeof MODAL_CONNECTED_ACCOUNT_RUNTIME.status>[0]);
    expect(res.status).toBe("connected");
    expect(maxInFlight).toBeGreaterThan(1);
  });
});
