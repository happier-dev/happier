import { describe, expect, it } from "vitest";
import { createMaritimeNativeClient } from "./nativeClient.js";

describe("W60-P4 machine-maritime confirmedRunning seeding cost contract", () => {
  it("seeds confirmedRunning from acquire() and inspect() to eliminate redundant GET readiness RTT before bootstrap/exec", async () => {
    const requests: Array<{ method: string; path: string }> = [];
    const resource = { machineId: "ag-1", managedId: "m-1", kind: "agent-box" as const, alwaysOn: true };
    const agentDto = { id: "ag-1", status: "active", externalId: "m-1" };

    const fetchMock: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      const method = init?.method ?? "GET";
      requests.push({ method, path: url.pathname });
      if (url.pathname === "/api/agents" && method === "GET") return Response.json([]);
      if (url.pathname === "/api/agents" && method === "POST") return Response.json(agentDto, { status: 201 });
      if (url.pathname === "/api/agents/ag-1" && method === "GET") return Response.json(agentDto);
      if (url.pathname === "/api/agents/ag-1/resize" && method === "POST") return Response.json({ ok: true, alwaysOn: true });
      if (url.pathname === "/api/agents/ag-1/exec" && method === "POST") {
        return Response.json({ status: "completed", exitCode: 0, stdout: JSON.stringify({ exitCode: 0, stdoutBase64: "", stderrBase64: "" }), stderr: "" });
      }
      throw new Error(`Unexpected: ${method} ${url.pathname}`);
    };

    const client = createMaritimeNativeClient(fetchMock, new AbortController().signal, 1000);
    const acq = await client.acquire({ kind: "agent-box", templateId: "t1", memMb: 2048, diskGb: 10, alwaysOn: true }, "m-1");
    expect(acq.kind).toBe("bound");
    await client.bootstrap(resource);
    await client.exec({ resource, argv: ["true"] });

    // 0 redundant GET /api/agents/ag-1 after active acquire()
    expect(requests.filter(r => r.method === "GET" && r.path === "/api/agents/ag-1")).toHaveLength(0);

    // allowWake: false still performs live GET
    await client.exec({ resource, argv: ["true"], allowWake: false });
    expect(requests.filter(r => r.method === "GET" && r.path === "/api/agents/ag-1")).toHaveLength(1);
  });
});
