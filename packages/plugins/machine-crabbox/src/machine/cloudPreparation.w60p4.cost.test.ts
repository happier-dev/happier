import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { computeSha256HexDigest, type PluginInvocationContext } from "@happier-dev/plugin-sdk";
import { createCrabboxCloudPreparation } from "./cloudPreparation.js";
import type { CrabboxHttp } from "./nativeClient.js";
import { crabboxLeaseId } from "./provider.js";

const launch = {
  backendId: "aws" as const, transport: "coordinator" as const, namespace: "test", target: "linux" as const,
  nativeImageId: "ami-base", nativeSizeId: "m7i.large", ttlSeconds: 5400, idleTimeoutSeconds: 1800,
};

describe("W60-P4 machine-crabbox cloudPreparation cost contracts", () => {
  it("overlaps checkpoint and lease observation in destroy() when coordinatorScope is known and reuses observed lease in retire()", async () => {
    let inFlight = 0;
    let peak = 0;
    let leaseGets = 0;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });

    const operationId = "w60p4-destroy-overlap";
    const hash = computeSha256HexDigest(operationId);
    const checkpointId = "chk_" + hash;
    const leaseId = crabboxLeaseId("prepare:" + operationId);
    const name = "happier-prepared-" + hash;
    const coordinatorScope = computeSha256HexDigest(JSON.stringify(["https://coordinator.test", "test"]));

    const http: CrabboxHttp = async (url, init) => {
      const method = init.method ?? "GET";
      const parsed = new URL(url);
      if (method === "GET" && (parsed.pathname === `/v1/checkpoints/${checkpointId}` || parsed.pathname === `/v1/leases/${leaseId}`)) {
        if (parsed.pathname.startsWith("/v1/leases/")) leaseGets++;
        inFlight++;
        peak = Math.max(peak, inFlight);
        if (inFlight >= 2) release();
        await Promise.race([gate, new Promise<void>(r => setTimeout(r, 40))]);
        inFlight--;
        if (parsed.pathname.startsWith("/v1/checkpoints/")) {
          return Response.json({
            checkpoint: {
              id: checkpointId, leaseID: leaseId, name,
              provider: "aws", target: "linux", strategy: "image", state: "ready",
              image: { id: "ami-built", kind: "aws-ami", state: "available", architecture: "amd64" },
            },
          });
        }
        return Response.json({
          lease: { id: leaseId, provider: "aws", org: "test", state: "released", cleanupStatus: "complete", cleanupCompletedAt: "2026-11-16T12:00:00Z", releaseDeletesServer: true },
        });
      }
      if (method === "DELETE" && parsed.pathname === `/v1/checkpoints/${checkpointId}`) {
        return Response.json({ checkpointID: checkpointId, deleted: true });
      }
      throw new Error(`Unexpected: ${method} ${parsed.pathname}`);
    };

    const context = { signal: new AbortController().signal, services: {} } as unknown as PluginInvocationContext;
    const client = createCrabboxCloudPreparation(context, {
      connection: { endpoint: "https://coordinator.test", namespace: "test", token: "tok" },
      http,
    });

    const res = await client.destroy({
      operationId,
      coordinatorScope,
      imageId: "ami-built",
      launch,
    });
    expect(res).toEqual({ kind: "confirmed" });
    expect(peak).toBe(2);
    expect(leaseGets).toBe(1);
  });

  it("hoists all defineProtocolObject schemas out of createCrabboxCloudPreparation()", async () => {
    const src = await readFile(join(import.meta.dirname, "cloudPreparation.ts"), "utf8");
    const fnBody = src.slice(src.indexOf("export function createCrabboxCloudPreparation("));
    expect(fnBody).not.toContain("defineProtocolObject(");
  });
});
