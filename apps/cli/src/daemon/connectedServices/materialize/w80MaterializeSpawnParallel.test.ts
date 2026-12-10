import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/plugins/runtime/reload/runtimeLease", () => ({
  acquireAuthoritativePluginRuntimeRegistryLease: vi.fn(async () => ({
    registry: {
      contributes: {
        agentDefinitionsById: new Map(),
        connectedServices: [],
        connectedAccountPurposeBindings: [],
        connectedAccountConsentByServiceKey: new Map(),
      },
      acquireAgentCatalogEntry: async () => ({
        id: "claude",
        getConnectedServiceStateSharingDescriptor: async () => ({
          providerSupportStatus: "supported",
          authIsolation: { secretEntries: [] },
          nativeHome: { kind: "directory", files: [] },
        }),
      }),
    },
    release: async () => {},
  })),
}));
vi.mock("@/daemon/connectedServices/stateSharing/materializeConnectedServiceNativeHomeCredentials", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/daemon/connectedServices/stateSharing/materializeConnectedServiceNativeHomeCredentials")>()),
  materializeConnectedServiceNativeHomeCredentials: vi.fn(async () => ({ env: {}, cleanup: async () => {} })),
  readConnectedServiceNativeHomeCredentialFiles: vi.fn(async () => Object.freeze({})),
}));
vi.mock("./materializeQualifiedConnectedAccountLaunchUses", () => ({
  materializeQualifiedConnectedAccountLaunchUses: vi.fn(async () => ({
    env: {},
    unsetEnvKeys: [],
    producedPurposeKeys: [],
  })),
}));
vi.mock("./resolveConnectedServiceNativeHomeTarget", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./resolveConnectedServiceNativeHomeTarget")>()),
  resolveConnectedServiceNativeHomePurposeSelection: vi.fn(() => ({
    purposes: Array.from({ length: 4 }, (_, i) => ({
      purpose: { consumer: { pluginId: "com.example.p1", localId: "claude" }, purpose: `auth-${i}` },
      serviceRefs: [{ pluginId: "com.example.p1", localId: `s${i}` }],
    })),
    prepareWithoutFiles: false,
  })),
}));

import { materializeConnectedServicesForSpawn } from "./materializeConnectedServicesForSpawn";

describe("W80 CLI materializeConnectedServicesForSpawn parallel binding read cost contract", () => {
  it("reads all native-home purpose bindings concurrently via Promise.all", async () => {
    const baseDir = mkdtempSync(join(tmpdir(), "w80-mat-"));
    let inFlight = 0;
    let peak = 0;
    try {
      const res = await materializeConnectedServicesForSpawn({
        agentId: "claude",
        materializationKey: "k-1",
        baseDir,
        activeServerDir: baseDir,
        nativeHomeOnly: false,
        processEnv: {},
        recordsByServiceId: new Map(),
        requestAuthRequired: false,
        connectedAccountMaterializationAuthority: { kind: "qualified", requestAuthPurposeBindings: [] } as never,
        purposeBindingSessionId: "sess-1",
        qualifiedPurposeBindingSnapshot: { bindings: [], fileMaterializationPurposes: [] } as never,
        connectedAccountsOwner: {
          getBinding: async (input: { purpose: { purpose: string } }) => {
            inFlight += 1;
            if (inFlight > peak) peak = inFlight;
            await new Promise((r) => setTimeout(r, 20));
            inFlight -= 1;
            return {
              account: {
                service: { pluginId: "com.example.p1", localId: input.purpose.purpose },
                accountId: `acc-${input.purpose.purpose}`,
              },
            };
          },
          materialize: async () => ({ env: {}, cleanup: async () => {} }),
        } as never,
      } as never);
      await res?.cleanupOnExit?.();
    } finally {
      rmSync(baseDir, { recursive: true, force: true });
    }
    expect(peak).toBe(4);
  });
});
