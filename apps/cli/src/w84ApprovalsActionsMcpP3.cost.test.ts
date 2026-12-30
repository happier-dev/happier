import { buildBackendTargetKeyV2 } from "@happier-dev/protocol/backends/targets/backendTargetRefV2";
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod/mini";
import type { ActionExecutorContext } from "@happier-dev/protocol";
import type { JsonSchemaObject } from "@happier-dev/protocol/actions/actionInputJsonSchema";
import { ACCOUNT_ERASURE_HTTP_PATH_V1 } from "@happier-dev/protocol/auth/accountErasure";
import { ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1 } from "@happier-dev/protocol/auth/accountErasureReview";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import type { StoredCredentials } from "@/persistence";
import { installAxiosFastifyAdapter } from "@/testkit/http/axiosAdapter";
import { projectMcpToolInputJsonSchema } from "@/mcp/server/projectMcpToolInputJsonSchema";
import { createHappierMcpServer } from "@/mcp/createHappierMcpServer";
import * as attachmentVerifier from "@/session/attachments/resolveTrustedSessionAttachmentLocalImagePaths";
import { createRoleActionExecutor } from "@/session/actions/roleActions";
import { createCliAccountLifecycleAction } from "@/session/actions/cliActionDeps/accountLifecycle";
import {
  readExternalSessionHookInstallationConfigSnapshot,
  type ExternalSessionHookInstallationVariant,
} from "@/session/actions/externalSessions/hookInstallationConfiguration";
import * as machineRpc from "@/session/transport/rpc/machineRpc";

const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of closers.splice(0).reverse()) {
    await close();
  }
});

describe("W84 CLI Approvals, Actions & MCP P3 cost contracts", () => {
  it("projects multi-branch oneOf MCP input schemas in O(B*F) without O(B^2*F^2) Array.prototype.includes scans (B=24, F=50)", () => {
    const B = 24;
    const F = 50;
    const commonKeys = Array.from({ length: 10 }, (_, k) => `common_${k}`);
    const branches = Array.from({ length: B }, (_, b) => {
      const properties: Record<string, unknown> = {};
      const required: string[] = [...commonKeys];
      for (const ck of commonKeys) {
        properties[ck] = { type: "string" };
      }
      for (let f = 0; f < F - commonKeys.length; f += 1) {
        const key = `branch_${b}_field_${f}`;
        properties[key] = { type: "string" };
        required.push(key);
      }
      return {
        type: "object",
        properties,
        required,
        additionalProperties: false,
      };
    });
    const schema: JsonSchemaObject = {
      type: "object",
      oneOf: branches,
    };

    const includesSpy = vi.spyOn(Array.prototype, "includes");
    const projected = projectMcpToolInputJsonSchema(schema);
    const includesCount = includesSpy.mock.calls.length;

    expect(projected.type).toBe("object");
    expect((projected.required as string[]).slice().sort()).toEqual(commonKeys.slice().sort());
    expect(projected.additionalProperties).toBe(false);
    // BEFORE: O(B^2 * F^2) = ~29,000+ Array.prototype.includes calls inside branchRequired intersection.
    // AFTER: Set-based O(B * F) (< 200 Array.prototype.includes calls total).
    expect(includesCount).toBeLessThan(200);
  });

  it("overlaps independent read phases and report writes concurrently in session.roles.apply_to_reports (N=8 reports)", async () => {
    let readInFlight = 0;
    let maxReadInFlight = 0;
    let writeInFlight = 0;
    let maxWriteInFlight = 0;
    const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
    const reports = Array.from({ length: 8 }, (_, i) => ({
      sessionId: `report-${i}`,
      ownerAccountId: "account-1",
    }));

    const execute = createRoleActionExecutor({
      sessionId: "lead",
      accountId: "account-1",
      readSessionMetadata: () => ({
        work: {
          sessionRolesV1: {
            roleId: "builder",
            overrides: {},
            sessionRoles: {},
            notes: "Lead notes",
          },
        },
      }),
      listReportSessions: async () => reports,
      readRoleSources: async () => {
        readInFlight += 1;
        maxReadInFlight = Math.max(maxReadInFlight, readInFlight);
        await delay(25);
        readInFlight -= 1;
        return { status: "ready" as const, entries: [], diagnostics: [] };
      },
      readSettingsOverrides: async () => {
        readInFlight += 1;
        maxReadInFlight = Math.max(maxReadInFlight, readInFlight);
        await delay(25);
        readInFlight -= 1;
        return { status: "ready", overrides: {} };
      },
      readRoleSnapshotInputs: async () => {
        readInFlight += 1;
        maxReadInFlight = Math.max(maxReadInFlight, readInFlight);
        await delay(25);
        readInFlight -= 1;
        return {
          defaultEngine: { agentTargetKey: buildBackendTargetKeyV2({ kind: "backend", backendId: "codex", sourceKind: "built_in" }), modelId: "m1" },
          availableAgentTargetKeys: [buildBackendTargetKeyV2({ kind: "backend", backendId: "codex", sourceKind: "built_in" })],
        };
      },
      writeReportSessionRoles: async () => {
        writeInFlight += 1;
        maxWriteInFlight = Math.max(maxWriteInFlight, writeInFlight);
        await delay(25);
        writeInFlight -= 1;
      },
    });

    const result = await execute({
      actionId: "session.roles.apply_to_reports",
      input: { sessionId: "lead" },
      context: { surface: "ui", authority: "present_user" },
    });

    expect(result).toEqual({ updatedSessionIds: reports.map((r) => r.sessionId) });
    // BEFORE: sequential reads (1) & sequential writes (1).
    // AFTER: concurrent reads (3) & concurrent writes (8).
    expect(maxReadInFlight).toBe(3);
    expect(maxWriteInFlight).toBe(8);
  });

  it("revokes independent connected OAuth accounts concurrently while keeping per-account machine failover short-circuit (M=6)", async () => {
    const accounts = Array.from({ length: 6 }, (_, i) => ({
      ref: { service: { pluginId: "example.oauth", localId: `provider-${i}` }, accountId: `acct-${i}` },
      status: "connected",
      authenticationModeId: null,
      revisionSemantics: "revisioned",
      credentialRevision: "csr_abcdefghijklmnopqrstuvwxyz",
      configurationReady: true,
      configurationRevision: "1",
      scopes: [],
      kind: "oauth",
    }));
    const app = Fastify();
    app.get("/v1/account/profile", async () => ({ id: "owner", connectedAccountsV4: accounts }));
    app.get("/v1/machines", async () => [{ id: "machine-1" }, { id: "machine-2" }]);
    app.get(ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1, async () => ({
      sharedEnvironments: [],
      managedResources: [],
      erasureBlocked: false,
    }));
    app.post(ACCOUNT_ERASURE_HTTP_PATH_V1, async () => ({ status: "deleted", unconfirmedExternalSteps: [] }));
    const restore = installAxiosFastifyAdapter({ app, origin: "https://w84-home.test" });
    closers.push(async () => {
      restore();
      await app.close();
    });

    let inFlight = 0;
    let maxInFlight = 0;
    let machine2Calls = 0;
    vi.spyOn(machineRpc, "callMachineRpc").mockImplementation(async (params) => {
      if (params.machineId === "machine-2") machine2Calls += 1;
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 25));
      inFlight -= 1;
      const req = params.request as { command: { account: unknown } };
      return { status: "remoteOnly", account: req.command.account, remoteStatus: "remoteRevoked" };
    });

    const token = `header.${Buffer.from(JSON.stringify({ sub: "owner" })).toString("base64url")}.signature`;
    const action = createCliAccountLifecycleAction({
      credentials: { token, encryption: null, credentialProvenance: "stored_session" } as unknown as StoredCredentials,
      serverId: "home",
      serverHttpBaseUrl: () => "https://w84-home.test",
      retireLocalSignIn: async () => undefined,
    });

    const context: ActionExecutorContext = {
      surface: "cli",
      authority: "present_user",
      actionCaller: { kind: "host" },
    };
    const result = await action({
      actionId: "account.delete",
      input: { serverId: "home", accountId: "owner" },
      context,
    });

    expect(result).toEqual({ ok: true, result: { status: "deleted", unconfirmedExternalSteps: [] } });
    // BEFORE: sequential accounts (maxInFlight = 1). AFTER: concurrent accounts (maxInFlight = 6).
    expect(maxInFlight).toBe(6);
    // Inner machine short-circuit preserved: machine-2 never called after machine-1 confirms.
    expect(machine2Calls).toBe(0);
  });

  it("reads hook installation targets concurrently in readExternalSessionHookInstallationConfigSnapshot (N=8 targets)", async () => {
    const N = 8;
    const targets = Array.from({ length: N }, (_, i) => ({
      targetId: `target-${i}`,
      absolutePath: `/tmp/w84-hook-target-${i}.json`,
      collectionId: `collection-${i}`,
    }));
    const variant: ExternalSessionHookInstallationVariant = {
      variantId: "v1",
      targets: targets.map((t) => ({
        targetId: t.targetId,
        collectionId: t.collectionId,
        format: "hook_event_json_arrays_v1" as const,
        hooksKey: "hooks",
      })),
      events: [],
    } as unknown as ExternalSessionHookInstallationVariant;

    let inFlight = 0;
    let maxInFlight = 0;
    const res = await readExternalSessionHookInstallationConfigSnapshot({
      selectedVariant: variant,
      targets: targets.map((t) => ({ targetId: t.targetId, absolutePath: t.absolutePath })),
      persistence: {
        readConfiguration: async () => {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await new Promise((r) => setTimeout(r, 20));
          inFlight -= 1;
          return Buffer.from(JSON.stringify({ hooks: {} }), "utf8");
        },
      },
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.snapshot.targets.map((t) => t.targetId)).toEqual(targets.map((t) => t.targetId));
    }
    // BEFORE: sequential target reads (maxInFlight = 1). AFTER: concurrent target reads (maxInFlight = 8).
    expect(maxInFlight).toBe(N);
  });

  it("verifies multiple browser screenshot media references concurrently on MCP fast toolCallOnly path (N=6 images)", async () => {
    const N = 6;
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    let inFlight = 0;
    let maxInFlight = 0;
    vi.spyOn(attachmentVerifier, "verifySessionStructuredImageInput").mockImplementation(async (params) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 20));
      inFlight -= 1;
      return {
        status: "verified",
        bytes: pngBytes,
        mimeType: "image/png",
        filename: typeof params.image.filename === "string" ? params.image.filename : "shot.png",
      };
    });

    const screenshots = Array.from({ length: N }, (_, i) => ({
      mediaKind: "image",
      mediaId: `shot-${i}`,
      width: 100,
      height: 100,
      sizeBytes: pngBytes.byteLength,
      file: {
        sessionId: "sess-w84",
        storage: "session",
        path: `shot-${i}.png`,
        sha256: "a".repeat(64),
        mimeType: "image/png",
      },
    }));

    const toolInventory = {
      tools: [{ name: "browser_context_capture_screenshot" }],
      registrations: [
        {
          actionId: "browser.context.captureScreenshot",
          tool: { name: "browser_context_capture_screenshot" },
          meta: { inputSchema: z.object({}) },
        },
      ],
      actionToolNameToId: new Map([["browser_context_capture_screenshot", "browser.context.captureScreenshot"]]),
    };

    const { mcp } = createHappierMcpServer(
      {
        sessionId: "sess-w84",
        getServerBinding: () => ({ serverId: "srv", serverUrl: "https://srv.test" }),
        rpcHandlerManager: { registerHandler: () => undefined } as never,
        updateMetadata: () => undefined,
        getCurrentSessionLocation: () => ({ path: "/tmp" }),
      },
      {
        happierToolsEnabled: true,
        toolCallOnly: true,
        toolInventory: toolInventory as never,
        toolExecutor: {
          executeTool: async () => ({
            ok: true,
            result: { screenshots },
          }),
          callWatch: async () => { throw new Error('Watch is not exercised by this test'); },
        },
      },
    );

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "w84-test", version: "1.0.0" });
    await mcp.connect(serverTransport);
    await client.connect(clientTransport);
    closers.push(async () => {
      await client.close();
      await mcp.close();
    });

    const response = await client.callTool({
      name: "browser_context_capture_screenshot",
      arguments: {},
    });

    const content = response.content as Array<{ type: string; data?: string }>;
    const images = content.filter((item) => item.type === "image");
    expect(images).toHaveLength(N);
    // BEFORE: sequential image verification (maxInFlight = 1). AFTER: concurrent (maxInFlight = 6).
    expect(maxInFlight).toBe(N);
  });
});
