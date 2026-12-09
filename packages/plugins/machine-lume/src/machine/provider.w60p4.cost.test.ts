import { describe, expect, it } from "vitest";
import { createLumeNativeClientForTest as createLumeNativeClient } from "./nativeClient.testkit.js";
import { createLumeProvider } from "./provider.js";

const details = {
  name: "happier-managed-1",
  locationName: "home",
  status: "stopped",
  os: "linux",
  cpuCount: 2,
  memorySize: 4 * 1024 ** 3,
  diskSize: { allocated: 1024 ** 3, total: 20 * 1024 ** 3 },
  display: "1024x768",
};

describe("W60-P4 machine-lume cost contracts", () => {
  it("overlaps prepared source inspect with check and locations during prepared acquire", async () => {
    const source = { storage: "prepared_disk", vmName: "happier-prepared-base" };
    const destination = { storage: "home", vmName: "happier-managed-1" };
    let cloned = false;
    let destinationInspects = 0;
    let preflightInFlight = 0;
    let preflightPeak = 0;
    let releasePreflight!: () => void;
    const preflightGate = new Promise<void>(resolve => { releasePreflight = resolve; });

    const native = createLumeNativeClient({
      baseUrl: "http://localhost:7777",
      fetch: async (input) => {
        const path = new URL(String(input)).pathname;
        if (path === "/lume/host/status" || path === "/lume/config/locations" || path.endsWith(`/${source.vmName}`)) {
          preflightInFlight++;
          preflightPeak = Math.max(preflightPeak, preflightInFlight);
          if (preflightInFlight >= 3) releasePreflight();
          await Promise.race([preflightGate, new Promise<void>(r => setTimeout(r, 35))]);
          preflightInFlight--;
          if (path === "/lume/host/status") return Response.json({ version: "0.6.1" });
          if (path === "/lume/config/locations") return Response.json([{ name: "home" }, { name: "prepared_disk" }]);
          return Response.json({ ...details, name: source.vmName, locationName: source.storage });
        }
        if (path === "/lume/vms/clone") {
          cloned = true;
          return Response.json({ source: source.vmName, destination: destination.vmName });
        }
        if (path.endsWith(`/${destination.vmName}/run`)) return new Response(null, { status: 202 });
        if (path === "/lume/vms") return Response.json([{ ...details, name: source.vmName, locationName: source.storage }]);
        if (path.endsWith(`/${destination.vmName}`)) {
          destinationInspects++;
          if (!cloned) return Response.json({ message: `Virtual machine not found: ${destination.vmName}` }, { status: 400 });
          return Response.json({ ...details, name: destination.vmName, locationName: destination.storage });
        }
        throw new Error(`Unexpected path: ${path}`);
      },
    });

    const result = await createLumeProvider({ native, observedAt: 1 }).acquire({
      storage: destination.storage,
      image: { kind: "prepared", ...source, privateCarrier: { kind: "lume-default-password", guestOs: "linux", user: "lume" } },
      cpu: details.cpuCount,
      memoryBytes: details.memorySize,
      diskBytes: details.diskSize.total,
    }, "managed-1");

    expect(result).toMatchObject({ kind: "bound", startPending: true });
    expect(preflightPeak).toBe(3);
    expect(destinationInspects).toBe(2);
  });

  it("overlaps selected catalog imageDiskBytes lookup with initial locations/inventory/catalog wave in options()", async () => {
    let overlapInFlight = 0;
    let overlapPeak = 0;
    let releaseOverlap!: () => void;
    const overlapGate = new Promise<void>(resolve => { releaseOverlap = resolve; });

    const native = createLumeNativeClient({
      baseUrl: "http://localhost:7777",
      fetch: async (input) => {
        const url = new URL(String(input));
        const path = url.pathname;
        if (path === "/lume/config/locations" || path === "/v2/trycua/macos/manifests/26-slim") {
          overlapInFlight++;
          overlapPeak = Math.max(overlapPeak, overlapInFlight);
          if (overlapInFlight >= 2) releaseOverlap();
          await Promise.race([overlapGate, new Promise<void>(r => setTimeout(r, 40))]);
          overlapInFlight--;
        }
        if (path === "/lume/config/locations") return Response.json([{ name: "home" }]);
        if (path === "/lume/vms") return Response.json([]);
        if (path === "/token") return Response.json({ token: "anon-token" });
        if (path === "/v2/trycua/macos/tags/list") return Response.json({ name: "trycua/macos", tags: ["26-slim"] });
        if (path === "/v2/trycua/macos-tahoe-cua/tags/list") return Response.json({ name: "trycua/macos-tahoe-cua", tags: [] });
        if (path === "/v2/trycua/macos/manifests/26-slim") return Response.json({ annotations: { "org.trycua.lume.disk-size": String(150 * 1024 ** 3) } });
        throw new Error(`Unexpected URL: ${url.href}`);
      },
    });

    const opts = await createLumeProvider({ native, observedAt: 1 }).options({
      storage: "home",
      image: { kind: "catalog", id: "ghcr.io/trycua/macos:26-slim" },
      cpu: 4,
      memoryBytes: 8 * 1024 ** 3,
    });

    expect(opts.base?.launch).toMatchObject({ cpu: 4, memoryBytes: 8 * 1024 ** 3, diskBytes: 150 * 1024 ** 3 });
    expect(overlapPeak).toBe(2);
  });
});
