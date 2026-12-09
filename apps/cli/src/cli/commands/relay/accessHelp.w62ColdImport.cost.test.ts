import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));

describe("W62-CLI-REG relay accessHelp zero-AJV cold-import contract", () => {
  afterEach(() => {
    vi.doUnmock("@happier-dev/protocol/plugins/actions/json-schema-validation");
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("imports relayAccess/descriptors instead of catalog and renders help with 0 AJV loads", async () => {
    const src = readFileSync(resolve(HERE, "accessHelp.ts"), "utf8");
    expect(src).toMatch(/from\s+["\x27]@happier-dev\/cli-common\/relayAccess\/descriptors["\x27]/);
    expect(src).not.toMatch(/from\s+["\x27]@happier-dev\/cli-common\/relayAccess\/catalog["\x27]/);

    let ajvLoads = 0;
    vi.resetModules();
    vi.doMock("@happier-dev/protocol/plugins/actions/json-schema-validation", () => {
      ajvLoads += 1;
      throw new Error("Unexpected eager AJV load during relay help");
    });

    const { showRelayAccessHelp } = await import("./accessHelp.js");
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    showRelayAccessHelp(() => true);
    expect(ajvLoads).toBe(0);
    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(String(logSpy.mock.calls[0]?.[0])).toContain("Providers: localOnly, lan, tailscaleServe, tailscaleFunnel, cloudflareNamed");
  });
});
