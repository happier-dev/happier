import { describe, expect, it } from "vitest";
import { createE2bNativeClient } from "./nativeClient.js";

function encodeEnvdExit(exitCode: number): Uint8Array {
  const encoder = new TextEncoder();
  const frame = (flags: number, body: unknown) => {
    const payload = encoder.encode(JSON.stringify(body));
    const out = new Uint8Array(5 + payload.byteLength);
    out[0] = flags;
    new DataView(out.buffer).setUint32(1, payload.byteLength, false);
    out.set(payload, 5);
    return out;
  };
  const end = frame(0, { event: { end: { exited: true, exitCode } } });
  const trailer = frame(2, {});
  const merged = new Uint8Array(end.byteLength + trailer.byteLength);
  merged.set(end, 0);
  merged.set(trailer, end.byteLength);
  return merged;
}

describe("W60-P4 machine-e2b guest session seeding cost contract", () => {
  it("seeds envd guest session from acquire(), inspect(), and power(resume) to avoid redundant GET /sandboxes/{id} RTTs", async () => {
    const requests: Array<{ method: string; url: string }> = [];
    let state: "running" | "paused" = "running";
    const fetchMock: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      requests.push({ method, url });
      const parsed = new URL(url);
      if (parsed.hostname === "api.e2b.app") {
        if (parsed.pathname === "/v2/sandboxes" && method === "POST") {
          return Response.json({ sandboxID: "sbx-123", envdAccessToken: "tok-acquire" }, { status: 201 });
        }
        if (parsed.pathname === "/sandboxes/sbx-123" && method === "GET") {
          return Response.json({
            sandboxID: "sbx-123",
            state,
            endAt: "2027-01-01T00:00:00Z",
            envdAccessToken: "tok-read",
            metadata: { "happier-managed-id": "m-1" },
          });
        }
        if (parsed.pathname === "/v2/sandboxes/sbx-123/connect" && method === "POST") {
          state = "running";
          return Response.json({ sandboxID: "sbx-123", envdAccessToken: "tok-resume" });
        }
      }
      if (parsed.hostname === "49983-sbx-123.e2b.app") {
        if (parsed.pathname === "/files") return new Response(null, { status: 200 });
        return new Response(encodeEnvdExit(0), { status: 200, headers: { "content-type": "application/connect+json" } });
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    };

    const client = createE2bNativeClient(fetchMock, new AbortController().signal, 1000);
    const resource = { sandboxId: "sbx-123", managedId: "m-1", timeoutSeconds: 300 };

    // 1. acquire() -> exec() + putFile() should perform 0 GET /sandboxes/sbx-123
    const acq = await client.acquire({ templateId: "base", timeoutSeconds: 300 }, "m-1");
    expect(acq.kind).toBe("bound");
    await client.exec({ resource, argv: ["true"] });
    await client.putFile({ resource, guestPath: "/tmp/x", bytesBase64: Buffer.from("hi").toString("base64") });
    expect(requests.filter(r => r.method === "GET" && r.url.endsWith("/sandboxes/sbx-123"))).toHaveLength(0);

    // 2. power(resume) from paused -> exec() should perform 0 extra GET /sandboxes/sbx-123 after /connect
    state = "paused";
    const beforeResumeGets = requests.filter(r => r.method === "GET" && r.url.endsWith("/sandboxes/sbx-123")).length;
    expect(await client.power(resource, "resume")).toEqual({ kind: "confirmed" });
    await client.exec({ resource, argv: ["true"] });
    const afterResumeGets = requests.filter(r => r.method === "GET" && r.url.endsWith("/sandboxes/sbx-123")).length;
    // Only the 1 pre-connect read inside power(), NOT a second read inside exec().
    expect(afterResumeGets - beforeResumeGets).toBe(1);
  });
});
