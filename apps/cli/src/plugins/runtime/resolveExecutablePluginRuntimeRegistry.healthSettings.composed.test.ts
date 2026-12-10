import axios, { AxiosHeaders, type AxiosResponse } from "axios";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { definePlugin } from "@happier-dev/plugin-sdk";
import { accountSettingsParse } from "@happier-dev/protocol/account/settings/accountSettings";
import {
  AUTOMATION_EVENT_STORED_DEFINITIONS_READ_HTTP_PATH_V1,
  AutomationEventStoredDefinitionsReadResultV1Schema,
} from "@happier-dev/protocol/automations/event";
import { HealthCheckDefinitionV1Schema } from "@happier-dev/protocol/activity/usageNoticeArtifactV1";
import { updateMachineRegistration } from "@/daemon/machineIdentity/machineRegistrationStore";
import * as persistence from "@/persistence";
import { createAuthoredAdmittedPluginRuntimeFixture } from "@/plugins/testkit/admittedRuntime";
import { readBundledPluginAvailabilityHttpFixture } from "@/plugins/testkit/bundledPluginAvailabilityHttpFixture";
import { createActionSettingsProvider } from "@/settings/actionsSettingsProvider";
import {
  resetActiveAccountSettingsSnapshotForTests,
  setActiveAccountSettingsSnapshot,
} from "@/settings/accountSettings/activeAccountSettingsSnapshot";
import { resolveAccountSettingsScopeKey } from "@/settings/accountSettings/accountSettingsScopeKey";
import { applyAccountSettingsV2Update } from "@/settings/accountSettings/bootstrapAccountSettingsContext";
import { createRequesterCurrentnessSocketHarness } from "@/testkit/backends/requesterCurrentnessSocketHarness";

const pluginId = "example.health-settings-owner";
const machineId = "machine-health-settings-owner";
const accountId = "account-health-settings-owner";
const credentials = {
  token: "fixture." + Buffer.from(JSON.stringify({ sub: accountId })).toString("base64url") + ".signature",
  encryption: null,
} as const;

function response<T>(data: T): AxiosResponse<T> {
  return { data, status: 200, statusText: "OK", headers: new AxiosHeaders(), config: { headers: new AxiosHeaders() } };
}

describe("health-check preview Account settings owner through the executable registry", () => {
  const originalMode = process.env.HAPPIER_ACCOUNT_SETTINGS_MODE;

  beforeEach(() => {
    resetActiveAccountSettingsSnapshotForTests();
  });

  afterEach(() => {
    if (originalMode === undefined) delete process.env.HAPPIER_ACCOUNT_SETTINGS_MODE;
    else process.env.HAPPIER_ACCOUNT_SETTINGS_MODE = originalMode;
    resetActiveAccountSettingsSnapshotForTests();
    vi.restoreAllMocks();
  });

  it("makes 0 /v2/account/settings GET requests and reflects live push updates from the daemon Account settings owner", async () => {
    const check = HealthCheckDefinitionV1Schema.parse({
      checkId: "http",
      kind: { pluginId: "happier.machine.services", localId: "http" },
      binding: { kind: "healthCheck" },
      config: { endpoint: "http://127.0.0.1:40797", expectStatus: 200 },
      periodMs: 60000,
      consecutiveFailuresBeforeAlerting: 2,
    });

    await updateMachineRegistration(() => ({ machineId }));
    vi.spyOn(persistence, "readStoredCredentials").mockResolvedValue(credentials);

    // Seed the daemon push-maintained Account settings owner with an old loadedAtMs
    // (past any bootstrap cache TTL) to prove push-maintained snapshots are reused without a GET.
    setActiveAccountSettingsSnapshot({
      source: "network",
      settings: accountSettingsParse({
        deploymentDefaultsV1: { alertChannels: [{ channelId: "chan-initial" }] },
      }),
      rawSettings: { deploymentDefaultsV1: { alertChannels: [{ channelId: "chan-initial" }] } },
      settingsVersion: 1,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
      scopeKey: resolveAccountSettingsScopeKey(credentials),
    });

    let settingsGetCalls = 0;
    vi.spyOn(axios, "get").mockImplementation(async (url) => {
      const pathname = new URL(String(url)).pathname;
      if (pathname === "/v2/account/settings") {
        settingsGetCalls += 1;
        return response({
          version: 1,
          content: { t: "plain", v: { deploymentDefaultsV1: { alertChannels: [{ channelId: "chan-from-http" }] } } },
        });
      }
      if (pathname === "/v1/account/profile") return response({ id: accountId });
      if (pathname === "/v1/account/encryption/currentness") {
        return response({
          mode: "plain",
          version: 0,
          signingKeyFingerprint: null,
          contentKeyFingerprint: null,
          updatedAt: 1,
          recipientEnvelopeReadiness: { status: "unavailable", reason: "plain_account" },
        });
      }
      if (pathname === "/v2/changes") return response({ changes: [], nextCursor: 0 });
      throw new Error(`Unexpected GET ${String(url)}`);
    });
    vi.spyOn(axios, "post").mockImplementation(async (url, body) => {
      const path = new URL(String(url)).pathname;
      const availability = readBundledPluginAvailabilityHttpFixture(path, body);
      if (availability !== undefined) return response(availability);
      if (path === "/v3/automations/query") return response({ automations: [], nextCursor: null });
      if (path === AUTOMATION_EVENT_STORED_DEFINITIONS_READ_HTTP_PATH_V1) {
        return response(AutomationEventStoredDefinitionsReadResultV1Schema.parse({
          kind: "page",
          revision: "1",
          nextCursor: null,
          eventDeclarationRelease: {
            release: { pluginId, version: "1.0.0" },
            archiveDigestSha256: `sha256:${"a".repeat(64)}`,
          },
          definitions: [],
        }));
      }
      throw new Error(`Unexpected POST ${path}`);
    });

    let runPreview: (() => Promise<unknown>) | undefined;
    const plugin = definePlugin({
      id: pluginId,
      version: "1.0.0",
      entrypoints: { daemon: "./daemon.mjs" },
      activation: { events: [{ kind: "startup" }] },
      backgroundServices: [{
        declaration: { id: "observer", title: "Observer" },
        runner: async (context) => {
          runPreview = () => context.services.healthChecks.setup({
            sourceInstanceId: "source-health-settings",
            sourceConfig: {
              mode: "preview",
              v: 1,
              subject: { kind: "machineService", machineId, serviceId: "svc-1" },
              checks: [check],
            },
          });
          await new Promise<void>((resolve) => {
            if (context.signal.aborted) resolve();
            else context.signal.addEventListener("abort", () => resolve(), { once: true });
          });
        },
      }],
    });

    const channel = await createRequesterCurrentnessSocketHarness();
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({
      coldStart: true,
      plugins: [{
        manifest: plugin.manifest,
        includeAvailability: true,
        files: { "daemon.mjs": "export function activate() {}" },
        instantiateCommittedModule: () => ({ activate: plugin.activate }),
      }],
      runtimeOptions: {
        resolveCurrentMachineId: () => machineId,
        resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: "server-health-settings", machineId }),
        scopedActionRuntime: {
          credentials,
          actionsSettingsProvider: createActionSettingsProvider({
            getAccountSettings: () => accountSettingsParse({}),
            allowEnvironmentOverride: false,
          }),
        },
      },
    }).catch(async (error: unknown) => {
      await channel.close();
      throw error;
    });

    try {
      await vi.waitFor(() => expect(channel.clients.some((client) => client.connected)).toBe(true));
      await fixture.registry.startConfiguredActivation();
      await vi.waitFor(() => expect(runPreview).toBeTypeOf("function"));

      const first = await runPreview!();
      expect(settingsGetCalls).toBe(0);
      expect(first).toMatchObject({
        sourceConfig: {
          alerts: { channels: [{ channelId: "chan-initial" }] },
        },
      });

      // Push update into the daemon Account settings owner -> immediately visible with 0 GETs.
      await applyAccountSettingsV2Update({
        credentials,
        update: {
          version: 2,
          content: {
            t: "plain",
            v: { deploymentDefaultsV1: { alertChannels: [{ channelId: "chan-pushed" }] } },
          },
        },
      });

      const second = await runPreview!();
      expect(settingsGetCalls).toBe(0);
      expect(second).toMatchObject({
        sourceConfig: {
          alerts: { channels: [{ channelId: "chan-pushed" }] },
        },
      });

      // Cross-Account isolation: another Account snapshot must never be returned to this Account.
      const otherCredentials = {
        token: "fixture." + Buffer.from(JSON.stringify({ sub: "account-other" })).toString("base64url") + ".signature",
        encryption: null,
      } as const;
      setActiveAccountSettingsSnapshot({
        source: "network",
        settings: accountSettingsParse({
          deploymentDefaultsV1: { alertChannels: [{ channelId: "chan-other-account" }] },
        }),
        rawSettings: { deploymentDefaultsV1: { alertChannels: [{ channelId: "chan-other-account" }] } },
        settingsVersion: 3,
        loadedAtMs: Date.now(),
        settingsSecretsReadKeys: [],
        scopeKey: resolveAccountSettingsScopeKey(otherCredentials),
      });
      process.env.HAPPIER_ACCOUNT_SETTINGS_MODE = "never";
      await expect(runPreview!()).rejects.toMatchObject({ code: "account_settings_unavailable" });
      expect(settingsGetCalls).toBe(0);
    } finally {
      try {
        await fixture.dispose();
      } finally {
        await channel.close();
      }
    }
  });
});
