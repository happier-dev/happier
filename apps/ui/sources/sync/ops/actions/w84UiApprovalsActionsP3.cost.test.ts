import "fake-indexeddb/auto";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MachineSetupApplyInputV1Schema } from "@happier-dev/protocol/machines/managed/actionsV1";
import {
  machineOutcomeSummaryAddress,
  type MachineResourceOutcomeV1,
} from "@happier-dev/protocol/machines/resources/machineOutcomeSummaryV1";
import { PrivateActionInputContinuationV1Schema } from "@happier-dev/protocol/approvals/privateSecretContinuationV1";
import {
  SHARED_SAVED_SECRET_ACTION_PATHS_V1,
  SharedSavedSecretCreateInputV1Schema,
} from "@happier-dev/protocol/account/settings/savedSecretResourceActionsV1";
import { formatSharedSavedSecretRefV1 } from "@happier-dev/protocol/account/settings/savedSecretReferenceV1";
import { ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1 } from "@happier-dev/protocol/auth/accountErasureReview";
import { RPC_METHODS } from "@happier-dev/protocol/rpc/methods";
import { SOCKET_RPC_EVENTS } from "@happier-dev/protocol/socketRpc";
import { createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from "@/dev/testkit/fixtures/machineFixtures";
import { createEmptyAccountBootstrapHttpResponse } from "@/dev/testkit/fixtures/accountBootstrapHttpBoundary";
import { createPlainAccountEncryptionCurrentnessFixture } from "@/dev/testkit/fixtures/accountEncryptionCurrentness";
import {
  configureConnectedServerSocketBoundary,
  installDisconnectedServerSocketBoundary,
  restoreServerAccountForTest,
} from "@/dev/testkit/harness/serverAccountConnectionHarness";
import { loadSyncSingletonForTests } from "@/dev/testkit/harness/syncSingletonLoader";
import { resolveServerProfileScopeIdForIdentifier } from "@/sync/domains/server/serverProfiles";
import { storage } from "@/sync/domains/state/storage";
import * as currentAuthModule from "@/auth/context/currentAuth";
import { TokenStorage } from "@/auth/storage/tokenStorage";
import * as connectedAccountDaemonModule from "@/sync/ops/connectedAccounts/connectedAccountDaemon";
import * as deleteCurrentAccountModule from "@/sync/api/account/deleteCurrentAccount";
import * as presentFirstKeyModule from "@/components/account/presentFirstKeyCredentialLifecycle";
import * as openProgressModule from "@/components/settings/account/openAccountDeletionProgress";
import { createUiAccountKvCipherForStorageContext } from "@/sync/ops/account/accountKvJsonTransport";
import { readMachineResourcesOutcomes } from "./readMachineResourcesOutcomes";
import * as agentInventoryProbe from "./agentInventoryProbe";
import { listAgentSessionModesForActions } from "./agentInventoryActionDeps";
import { createUiAccountLifecycleAction } from "./accountLifecycleActionDeps";
import { renderScreen, standardCleanup } from "@/dev/testkit";
import { installApprovalCommonModuleMocks } from "@/components/approvals/approvalsTestHelpers";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("socket.io-client", async (original) =>
  (await import("@/dev/testkit/harness/serverAccountConnectionHarness")).createSocketIoClientBoundary(original),
);

installApprovalCommonModuleMocks({
  text: () => vi.importActual<typeof import("@/text")>("@/text"),
  router: async () => {
    const { createExpoRouterMock } = await import("@/dev/testkit/mocks/router");
    return createExpoRouterMock().module;
  },
});

installDisconnectedServerSocketBoundary((socket) => {
  configureConnectedServerSocketBoundary(socket);
  vi.spyOn(socket, "timeout").mockReturnValue(socket);
  vi.spyOn(socket, "emitWithAck").mockImplementation(async (event, payload: unknown) => {
    if (event !== SOCKET_RPC_EVENTS.CALL) return { v: 1, ok: true, admittedSessionIds: [] };
    if (
      payload &&
      typeof payload === "object" &&
      Reflect.get(payload, "method") === `machine-1:${RPC_METHODS.APPROVAL_REQUEST_SECRET_CONTINUE}`
    ) {
      return { ok: true, result: { ok: true, result: { consumed: true } } };
    }
    return { ok: true, result: { ok: true } };
  });
});

await loadSyncSingletonForTests();
const { ApprovalPreviewCard } = await import("@/components/approvals/ApprovalPreviewCard");
const { continueConfidentialActionInputs } = await import("./confidentialSecretContinuation");

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

afterEach(async () => {
  vi.restoreAllMocks();
  standardCleanup();
});

describe("W84 UI Approvals & Actions P3 cost contracts", () => {
  it("opens/decrypts KV machine outcome rows concurrently in readMachineResourcesOutcomes (N=30 rows)", async () => {
    const N = 30;
    const expectedOutcomes: MachineResourceOutcomeV1[] = Array.from({ length: N }, (_, i) => ({
      kind: "backup",
      serverId: "srv-1",
      machineId: `m-${i}`,
      environmentId: `env-${i}`,
      operationId: `op-${i}`,
      state: "succeeded",
      occurredAt: 1000 + i,
      errorCode: null,
    }));
    const credentials = { token: "tok", secret: Buffer.alloc(32, 7).toString("base64url") };
    const sealer = createUiAccountKvCipherForStorageContext(credentials, { mode: "e2ee", encryption: null });
    const items = await Promise.all(expectedOutcomes.map(async (outcome) => ({
      key: machineOutcomeSummaryAddress(outcome).key,
      value: await sealer.seal({ v: 1, outcomes: [outcome] }),
      version: 1,
    })));

    let inFlight = 0;
    let maxInFlight = 0;
    const realDecrypt = globalThis.crypto.subtle.decrypt.bind(globalThis.crypto.subtle);
    vi.spyOn(globalThis.crypto.subtle, "decrypt").mockImplementation(async (alg, key, data) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await delay(10);
      inFlight -= 1;
      return realDecrypt(alg, key, data);
    });

    const fakeAccount = {
      serverId: "srv-1",
      credentials,
      assertCurrent: () => {},
      resolveAccountEncryption: async () => ({
        accountMode: "e2ee" as const,
        encryption: null,
      }),
      request: async () => Response.json({ items }),
    };

    const res = await readMachineResourcesOutcomes(
      fakeAccount as unknown as Parameters<typeof readMachineResourcesOutcomes>[0],
      "srv-1",
      undefined,
    );

    expect(res.status).toBe("ready");
    if (res.status === "ready") {
      expect(res.outcomes).toHaveLength(N);
      expect(res.outcomes[0]?.machineId).toBe("m-0");
      expect(res.outcomes[N - 1]?.machineId).toBe(`m-${N - 1}`);
    }
    // BEFORE: sequential row decryption (maxInFlight = 1). AFTER: concurrent (maxInFlight = 30).
    expect(maxInFlight).toBe(N);
  });

  it("remembers multiple once-valued confidential inputs concurrently after effect consumption (N=6 secrets)", async () => {
    const N = 6;
    let inFlight = 0;
    let maxInFlight = 0;
    const saves: Array<ReturnType<typeof SharedSavedSecretCreateInputV1Schema.parse>> = [];

    const connection = await restoreServerAccountForTest({
      serverUrl: "https://w84-confidential.example.test",
      serverIdentityId: "srv_w84_confidential",
      accountId: "account-a",
      request: async (url, init) => {
        const path = new URL(String(url)).pathname;
        if (path === "/v1/machines/read-batch") {
          return createMachineReadBatchResponseFixture(init?.body, (id) =>
            id === "machine-1" ? createPlainMachineRowFixture({ id, accountId: "account-a" }) : null,
          );
        }
        const bootstrap = createEmptyAccountBootstrapHttpResponse(path, init);
        if (bootstrap) return bootstrap;
        if (path === "/v1/account/encryption") return Response.json({ mode: "plain", updatedAt: 1 });
        if (path === "/v1/account/encryption/currentness") {
          return Response.json(createPlainAccountEncryptionCurrentnessFixture());
        }
        if (path === "/v1/features" || path === "/v1/features/authenticated") {
          return Response.json({ features: { teams: { enabled: true } }, capabilities: {} });
        }
        if (path === "/v2/account/settings") {
          return Response.json({
            content: {
              t: "plain",
              v: { actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { "secrets.shared.create": ["ui"] } } },
            },
            version: 1,
          });
        }
        if (path === SHARED_SAVED_SECRET_ACTION_PATHS_V1["secrets.shared.create"]) {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await delay(30);
          inFlight -= 1;
          const saved = SharedSavedSecretCreateInputV1Schema.parse(JSON.parse(String(init?.body)));
          saves.push(saved);
          return Response.json({ resourceId: saved.resourceId, revision: 1 });
        }
        if (path === "/v1/account/saved-secrets/resources/materials") {
          return Response.json({
            resources: saves.map((saved) => ({
              resourceId: saved.resourceId,
              encryptionMode: "plain",
              recipientEnvelope: null,
              entry: {
                ref: formatSharedSavedSecretRefV1(saved.resourceId),
                source: "shared_resource",
                relationship: "owner",
                name: saved.displayName,
                kind: saved.kind,
                encryptionMode: "plain",
                revision: 1,
                materialStatus: "ready",
                capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true },
              },
              storedContent: saved.storedContent,
            })),
          });
        }
        return new Response("{}", { status: 503 });
      },
    });
    try {
      const serverId = resolveServerProfileScopeIdForIdentifier(connection.home.id);
      const choices = Array.from({ length: N }, (_, i) => ({
        path: `secret_${i}`,
        choice: { kind: "once" as const, value: `super-secret-${i}` },
      }));
      const continuation = PrivateActionInputContinuationV1Schema.parse({
        v: 1,
        kind: "action_inputs",
        artifactId: "approval-w84",
        requestId: "req-w84",
        actionId: "secrets.create",
        request: { name: "Multi-secret request" },
        serverId,
        machineId: "machine-1",
        accountEncryptionMode: "plain",
        choices,
      });

      const outcome = await continueConfidentialActionInputs({
        continuation,
        scope: { serverId, accountId: "account-a" },
        expectedServerIdentityId: "srv_w84_confidential",
        isCurrent: () => true,
        remember: choices.map((c, i) => ({
          path: c.path,
          name: `Saved Secret ${i}`,
        })),
      });

      expect(outcome.execution).toEqual({ ok: true, result: { consumed: true } });
      expect(outcome.remember).toHaveLength(N);
      expect(outcome.remember.every((r) => r.status === "saved")).toBe(true);
      // Security: every once-value must be zeroized in finally.
      expect(continuation.choices.every((c) => c.choice.kind === "once" && c.choice.value === "")).toBe(true);
      // BEFORE: sequential secret saves (maxInFlight = 1). AFTER: concurrent (maxInFlight = 6).
      expect(maxInFlight).toBe(N);
    } finally {
      await connection.dispose();
    }
  });

  it("deduplicates agent session modes in O(N) without O(N^2) Array.prototype.findIndex scans (N=1500)", async () => {
    const N = 1500;
    const availableModes = Array.from({ length: N }, (_, i) => ({
      id: `mode-${i % 1000}`,
      name: `Mode ${i % 1000}`,
      description: `Description ${i}`,
    }));
    vi.spyOn(agentInventoryProbe, "probeAgentInventory").mockResolvedValue({
      ok: true,
      result: { source: "dynamic", availableModes },
    });

    const findIndexSpy = vi.spyOn(Array.prototype, "findIndex");
    const result = (await listAgentSessionModesForActions(
      { agentId: "codex", machineId: "m1", limit: 200 },
      { agentId: "codex", backendTargetParam: { kind: "builtInAgent", agentId: "codex" } },
    )) as { items: Array<{ id: string }> };

    expect(result.items).toHaveLength(200);
    expect(result.items[0]?.id).toBe("mode-0");
    // BEFORE: O(N^2) 1,500 findIndex calls (~1M+ iterations). AFTER: 0 findIndex calls (Set O(N)).
    expect(findIndexSpy.mock.calls.length).toBe(0);
  });

  it("indexes deploymentReview scripts by target key in O(T+R) instead of O(T*R) Array.prototype.find scans in ApprovalPreviewCard (N=60)", async () => {
    const N = 60;
    const targets = Array.from({ length: N }, (_, i) => ({
      homeId: "home",
      machineId: `vps-${i}`,
      desiredRevision: 1,
      recipePlans: [],
      sources: [{ kind: "direct" as const, setup: { scripts: [{ body: `echo target-${i}` }] } }],
    }));
    const actionArgs = MachineSetupApplyInputV1Schema.parse({
      homeId: "home",
      machineId: "vps-0",
      targets,
    });
    const scripts = Array.from({ length: N }, (_, i) => ({
      targetIndex: i,
      homeId: "home",
      machineId: `vps-${i}`,
      review: {
        presetUpdateEffects: { toolchain: false, scripts: [{ sourceIndex: 0, scriptIndex: 0 }] },
        steps: [{ id: `step-${i}`, kind: "script", shell: "bash", body: `echo target-${i}` }],
      },
    }));

    const findSpy = vi.spyOn(Array.prototype, "find");
    const screen = await renderScreen(
      React.createElement(ApprovalPreviewCard, {
        preview: { summary: "Review setup", deploymentReview: { kind: "machineSetup", scripts } },
        request: { actionId: "machines.setup.apply", actionArgs },
      }),
    );
    await screen.unmount();

    // BEFORE: 60+ Array.prototype.find calls inside readMachineSetupApprovalEntries (+ per-row machine lookup).
    // AFTER: Map-indexed O(1) lookup (< 15 Array.prototype.find calls from surrounding React internals).
    expect(findSpy.mock.calls.length).toBeLessThan(15);
  });

  it("revokes OAuth connected accounts concurrently across accounts in createUiAccountLifecycleAction (M=6)", async () => {
    const M = 6;
    let inFlight = 0;
    let maxInFlight = 0;
    const revokedAccounts = new Set<string>();

    const oauthRows = Array.from({ length: M }, (_, i) => ({
      ref: {
        service: { pluginId: "example.oauth", localId: "provider" },
        accountId: `acct-${i}`,
      },
      status: "connected",
      authenticationModeId: null,
      revisionSemantics: "revisioned",
      credentialRevision: "csr_abcdefghijklmnopqrstuvwxyz",
      configurationReady: true,
      configurationRevision: "1",
      scopes: [],
      kind: "oauth",
    }));

    const prevMachineList = storage.getState().machineListByServerId;
    storage.setState({
      machineListByServerId: {
        ...prevMachineList,
        "srv-w84-del": [{ id: "m-1" }, { id: "m-2" }] as never,
      },
    });

    // Device credential store boundary: deletion records native erasure under the Home's stored keys, which this
    // harness does not seed (the shared test platform is not web). The deletion lifecycle above it stays real.
    vi.spyOn(TokenStorage, "rememberNativeConfirmedAccountErasure").mockResolvedValue();
    vi.spyOn(currentAuthModule, "getCurrentAuth").mockReturnValue({
      logout: async (opts?: { beforeMutation?: () => Promise<void> }) => { await opts?.beforeMutation?.(); return { kind: "completed" }; },
    } as never);
    vi.spyOn(presentFirstKeyModule, "presentFirstKeyCredentialLifecycle").mockImplementation(async ({ run, onCompleted }) => {
      await run();
      onCompleted?.();
      return { kind: "completed" } as never;
    });
    vi.spyOn(openProgressModule, "openAccountDeletionProgress").mockReturnValue({ pending: () => {}, update: () => {}, close: () => {} } as never);
    vi.spyOn(deleteCurrentAccountModule, "deleteCurrentAccount").mockResolvedValue({
      status: "deleted",
      unconfirmedExternalSteps: [],
    });
    vi.spyOn(connectedAccountDaemonModule, "runConnectedAccountControlCommand").mockImplementation(async (params) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await delay(30);
      inFlight -= 1;
      if ("account" in params.command) revokedAccounts.add(params.command.account.accountId);
      return { status: "remoteOnly", remoteStatus: "remoteRevoked" } as never;
    });

    try {
      const action = createUiAccountLifecycleAction(
        {
          accountId: "acc-w84-del",
          serverId: "srv-w84-del",
          endpointUrl: "https://w84-del.example.test",
          credentials: { token: "t", secret: "s" },
          accountLifetime: { serverId: "srv-w84-del", accountId: "acc-w84-del", scope: { serverId: "srv-w84-del", accountId: "acc-w84-del" }, isCurrent: () => true },
          assertCurrent: () => {},
          request: async (path: string) => {
            if (path.startsWith(ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1)) {
              return Response.json({
                sharedEnvironments: [],
                erasureBlocked: false,
                managedResources: [],
              });
            }
            if (path === "/v1/account/profile") {
              return Response.json({
                id: "acc-w84-del",
                timestamp: 1,
                connectedAccountsV4: oauthRows,
              });
            }
            return new Response("{}", { status: 404 });
          },
        } as never,
        async () => {},
      );

      const res = await action({
        actionId: "account.delete" as never,
        input: { serverId: "srv-w84-del", accountId: "acc-w84-del" } as never,
        context: {
          surface: "ui",
          authority: "present_user",
          actionCaller: { kind: "host" },
          serverId: "srv-w84-del",
          expectedAccountId: "acc-w84-del",
        } as never,
      });

      expect(res).toMatchObject({ ok: true, result: { status: "deleted", unconfirmedExternalSteps: [] } });
      expect(revokedAccounts.size).toBe(M);
      // BEFORE: sequential across M=6 OAuth accounts (maxInFlight = 1). AFTER: concurrent (maxInFlight = 6).
      expect(maxInFlight).toBe(M);
    } finally {
      storage.setState({ machineListByServerId: prevMachineList });
    }
  });
});
