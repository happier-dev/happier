import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import { createMaritimeNativeClient } from "./nativeClient.js";

function delay(ms: number) { return new Promise((resolve) => setTimeout(resolve, ms)); }
function median(values: number[]) {
  const s = [...values].sort((a, b) => a - b);
  return Number(s[Math.floor(s.length / 2)]!.toFixed(3));
}

describe("W87-W7 Maritime exec() empty-stdin 3-RTT -> 1-RTT cost contract", () => {
  it("executes empty inputBase64 in 1 HTTP RTT via /dev/null while keeping 0700 mktemp+upload for non-empty private stdin", async () => {
    const resource = { machineId: "ag-w87", managedId: "m-w87", kind: "agent-box" as const, alwaysOn: true };
    const agentDto = { id: "ag-w87", status: "active", externalId: "m-w87" };

    const runEmptyStdin = async (latencyMs: number) => {
      const requests: Array<{ method: string; path: string; body?: unknown }> = [];
      const fetchMock: typeof fetch = async (input, init) => {
        const url = new URL(String(input));
        const method = init?.method ?? "GET";
        const bodyText = typeof init?.body === "string" ? init.body : undefined;
        requests.push({ method, path: url.pathname, body: bodyText });
        if (latencyMs > 0 && url.pathname !== "/api/agents/ag-w87") await delay(latencyMs);
        if (url.pathname === "/api/agents/ag-w87" && method === "GET") return Response.json(agentDto);
        if (url.pathname === "/api/agents/ag-w87/exec" && method === "POST") {
          const parsed = bodyText ? JSON.parse(bodyText) as { command?: string[] } : {};
          if (parsed.command?.[0] === "mktemp") {
            return Response.json({ status: "completed", exitCode: 0, stdout: "/data/.happier-input.abcdef1234\n", stderr: "" });
          }
          return Response.json({
            status: "completed", exitCode: 0,
            stdout: JSON.stringify({ exitCode: 0, stdoutBase64: "b2s=", stderrBase64: "" }),
            stderr: "",
          });
        }
        if (url.pathname === "/api/agents/ag-w87/files/upload" && method === "POST") {
          return Response.json({ ok: true });
        }
        throw new Error(`Unexpected: ${method} ${url.pathname}`);
      };
      const client = createMaritimeNativeClient(fetchMock, new AbortController().signal, 1000);
      await client.inspect(resource); // seed confirmedRunning
      requests.length = 0;
      const t0 = performance.now();
      const result = await client.exec({ resource, argv: ["echo", "ok"], inputBase64: "" });
      const elapsed = performance.now() - t0;
      return { elapsed, requests, result };
    };

    // Warmup + N=5 paired timing at 25ms/RTT
    await runEmptyStdin(5);
    const times: number[] = [];
    let execRtts = 0;
    let lastResult: Awaited<ReturnType<typeof runEmptyStdin>>["result"] | undefined;
    for (let i = 0; i < 5; i++) {
      const res = await runEmptyStdin(25);
      times.push(res.elapsed);
      execRtts = res.requests.length;
      lastResult = res.result;
    }
    console.log("W87_BENCH_W7=" + JSON.stringify({ medianMs: median(times), rtts: execRtts, samples: times.map(t => Number(t.toFixed(2))) }));

    expect(lastResult).toMatchObject({
      stdoutBase64: "b2s=",
      termination: { observed: { kind: "exit", exitCode: 0 } },
    });

    // Security/negative parity: non-empty stdin MUST still use mktemp + /files/upload and never put secret bytes in argv!
    const secretReqs: Array<{ method: string; path: string; body?: string }> = [];
    const secretFetch: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      const method = init?.method ?? "GET";
      const bodyText = typeof init?.body === "string" ? init.body : undefined;
      secretReqs.push({ method, path: url.pathname, body: bodyText });
      if (url.pathname === "/api/agents/ag-w87" && method === "GET") return Response.json(agentDto);
      if (url.pathname === "/api/agents/ag-w87/exec" && method === "POST") {
        const parsed = bodyText ? JSON.parse(bodyText) as { command?: string[] } : {};
        if (parsed.command?.[0] === "mktemp") {
          return Response.json({ status: "completed", exitCode: 0, stdout: "/data/.happier-input.sec1234567\n", stderr: "" });
        }
        return Response.json({
          status: "completed", exitCode: 0,
          stdout: JSON.stringify({ exitCode: 0, stdoutBase64: "", stderrBase64: "" }),
          stderr: "",
        });
      }
      if (url.pathname === "/api/agents/ag-w87/files/upload" && method === "POST") return Response.json({ ok: true });
      throw new Error(`Unexpected: ${method} ${url.pathname}`);
    };
    const secClient = createMaritimeNativeClient(secretFetch, new AbortController().signal, 1000);
    await secClient.inspect(resource);
    secretReqs.length = 0;
    await secClient.exec({ resource, argv: ["cat"], inputBase64: Buffer.from("top-secret-token").toString("base64") });
    expect(secretReqs.some(r => r.path.endsWith("/files/upload"))).toBe(true);
    expect(secretReqs.every(r => !(r.body ?? "").includes("top-secret-token"))).toBe(true);

    // Cost contract: empty stdin MUST use exactly 1 HTTP RTT (no mktemp, no /files/upload)
    expect(execRtts).toBe(1);
  });
});
