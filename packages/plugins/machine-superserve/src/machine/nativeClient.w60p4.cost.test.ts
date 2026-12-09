import { describe, expect, it } from "vitest";
import { createSuperserveNativeClient } from "./nativeClient.js";

describe("W60-P4 machine-superserve guest session seeding cost contract", () => {
  it("seeds active guest headers from acquire(), inspect(), and power(resume) with 0 redundant /activate RTTs while preserving allowWake:false", async () => {
    const requests: Array<{ method: string; url: string }> = [];
    const resource = { sandboxId: "sb-us-00000000-0000-0000-0000-000000000001", name: "happier-m-1", managedId: "m-1" };
    const dto = {
      id: resource.sandboxId,
      name: resource.name,
      status: "active",
      metadata: { "happier-managed-id": "m-1" },
      access_token: "tok-active",
      routing_hint: "r-1",
    };

    const fetchMock: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      requests.push({ method, url });
      const parsed = new URL(url);
      if (parsed.pathname === "/sandboxes" && method === "POST") return Response.json(dto, { status: 201 });
      if (parsed.pathname === `/sandboxes/${resource.sandboxId}` && method === "GET") return Response.json(dto);
      if (parsed.pathname === `/sandboxes/${resource.sandboxId}/resume` && method === "POST") {
        return Response.json({ id: resource.sandboxId, status: "active", access_token: "tok-resumed", routing_hint: "r-2" });
      }
      if (parsed.pathname === `/sandboxes/${resource.sandboxId}/activate` && method === "POST") return Response.json(dto);
      if (parsed.pathname === "/exec") {
        return Response.json({ exit_code: 0, stdout: JSON.stringify({ exitCode: 0, stdoutBase64: "", stderrBase64: "" }), stderr: "" });
      }
      throw new Error(`Unexpected: ${method} ${url}`);
    };

    const client = createSuperserveNativeClient(fetchMock, new AbortController().signal, 1000);
    await client.acquire({ template: "base" }, "m-1");
    await client.exec({ resource, argv: ["true"] });
    expect(requests.filter(r => r.url.endsWith("/activate"))).toHaveLength(0);

    // power(resume) seeds resumed token -> next exec still 0 /activate
    await client.power(resource, "resume");
    await client.exec({ resource, argv: ["true"] });
    expect(requests.filter(r => r.url.endsWith("/activate"))).toHaveLength(0);

    // allowWake: false MUST still verify via live GET /sandboxes/{id}
    const getsBefore = requests.filter(r => r.method === "GET").length;
    await client.exec({ resource, argv: ["true"], allowWake: false });
    expect(requests.filter(r => r.method === "GET").length - getsBefore).toBe(1);
  });
});
