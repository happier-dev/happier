import { describe, expect, it } from "vitest";
import { createDigitalOceanPreparationClient } from "./preparation.js";

const launch = {
  regionSlug: "nyc3",
  sizeSlug: "s-2vcpu-4gb",
  imageId: 1001,
  publicNetworking: { ipv6: false },
};

describe("W60-P4 machine-digitalocean preparation cost contracts", () => {
  it("overlaps droplet and snapshot fetches in locate() when snapshotId is known", async () => {
    let inFlight = 0;
    let peak = 0;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const operationTag = "happier-prepared-" + "a".repeat(48);

    const client = createDigitalOceanPreparationClient({
      token: "test-token",
      waitForObservation: async () => {},
      fetch: async (input) => {
        const path = new URL(String(input)).pathname;
        if (path === "/v2/droplets/42" || path === "/v2/snapshots/999") {
          inFlight++;
          peak = Math.max(peak, inFlight);
          if (inFlight >= 2) release();
          await Promise.race([gate, new Promise<void>(r => setTimeout(r, 35))]);
          inFlight--;
          if (path === "/v2/droplets/42") return new Response(JSON.stringify({ id: "not_found" }), { status: 404 });
          return Response.json({
            snapshot: { id: "999", name: operationTag, resource_id: "42", resource_type: "droplet", regions: ["nyc3"], tags: [operationTag] },
          });
        }
        throw new Error(`Unexpected: ${path}`);
      },
    });

    const result = await client.inspect({
      nativeOperation: { operationTag, launch, dropletId: 42, snapshotId: "999" },
    });
    expect(result).toMatchObject({ kind: "ready" });
    expect(peak).toBe(2);
  });

  it("uses full droplet payload from POST /v2/droplets in build() without an immediate redundant GET /v2/droplets/{id} before first wait", async () => {
    let dropletGetsBeforeWait = 0;
    let waited = 0;
    let snapCreated = false;
    let dropletDeleted = false;
    let opTag = "";

    const client = createDigitalOceanPreparationClient({
      token: "test-token",
      waitForObservation: async () => { waited++; },
      fetch: async (input, init) => {
        const path = new URL(String(input)).pathname;
        const method = init?.method ?? "GET";
        if (path === "/v2/droplets" && method === "POST") {
          const body = JSON.parse(String(init?.body)) as { name: string; tags: string[] };
          opTag = body.tags[0]!;
          return Response.json({
            droplet: { id: 42, name: body.name, status: "new", tags: [opTag], volume_ids: [], snapshot_ids: [] },
          }, { status: 202 });
        }
        if (path === "/v2/droplets/42" && method === "GET") {
          if (waited === 0) dropletGetsBeforeWait++;
          if (dropletDeleted) return new Response(JSON.stringify({ id: "not_found" }), { status: 404 });
          return Response.json({
            droplet: { id: 42, name: "happier-prepared", status: waited === 0 ? "new" : "off", tags: [opTag], volume_ids: [], snapshot_ids: snapCreated ? [999] : [] },
          });
        }
        if (path === "/v2/droplets/42/actions" && method === "POST") {
          snapCreated = true;
          return Response.json({ action: { id: 7, status: "completed", type: "snapshot", resource_id: 42, resource_type: "droplet" } });
        }
        if (path === "/v2/snapshots/999" && method === "GET") {
          return Response.json({
            snapshot: { id: "999", name: opTag, resource_id: "42", resource_type: "droplet", regions: ["nyc3"], tags: [opTag] },
          });
        }
        if (path === "/v2/droplets/42" && method === "DELETE") {
          dropletDeleted = true;
          return new Response(null, { status: 204 });
        }
        throw new Error(`Unexpected: ${method} ${path}`);
      },
    });

    const built = await client.build({
      operationId: "op-w60p4",
      input: {
        launch: { provider: { pluginId: "happier.machine.digitalocean", localId: "digitalocean" }, schemaVersion: 1, choices: launch },
        cli: { identity: "public:test", versionId: "v1", binaryPath: "/opt/happier/bin/happier", installScript: "true", files: [{ path: "happier", contentsBase64: Buffer.from("x").toString("base64") }] },
        setupScript: "true",
      },
    });
    expect(built).toMatchObject({ kind: "ready" });
    expect(dropletGetsBeforeWait).toBe(0);
  });
});
