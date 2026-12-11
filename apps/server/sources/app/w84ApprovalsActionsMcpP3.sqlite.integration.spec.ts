import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyReply, FastifyRequest } from "fastify";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import {
  writeParsedSessionTeamCredentialBindingsInTx,
  validateSessionTeamCredentialBindingIntentsInTx,
} from "@/app/teams/credentials/sessionBinding";
import { TEST_AUTHENTICATION } from "@/app/teams/credentials/sessionBinding.testkit";
import {
  createRemoteMcpToolsListCatalog,
  sendRemoteMcpToolsListResponse,
  type RemoteMcpWireTool,
} from "@/app/api/routes/mcp/remoteMcpToolsListWire";

function createMockReply() {
  let payload: unknown;
  const reply = {
    code: () => reply,
    header: () => reply,
    send: (body: unknown) => {
      payload = body;
      return reply;
    },
    readPayload: () => payload,
  };
  return reply;
}

describe("W84 Server Approvals, Actions & MCP P3 cost contracts", () => {
  let harness: LightSqliteHarness;

  beforeAll(async () => {
    harness = await createLightSqliteHarness({
      tempDirPrefix: "w84-approvals-mcp-p3-",
      initAuth: true,
      initEncrypt: true,
      env: {
        HAPPIER_FEATURE_TEAMS__ENABLED: "1",
        HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: "1",
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
        HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
      },
    });
  }, 180_000);

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await harness?.close();
  });

  it("batches team credential resource, entitlement, authentication, visibility, and source reads in validateSessionTeamCredentialBindingIntentsInTx and writeParsedSessionTeamCredentialBindingsInTx (N=20)", async () => {
    const custodian = await db.account.create({ data: { encryptionMode: "plain" } });
    const creator = await db.account.create({ data: { encryptionMode: "plain" } });
    const team = await db.team.create({ data: { name: `W84 Batch Team ${crypto.randomUUID()}` } });
    await db.teamMembership.create({ data: { teamId: team.id, accountId: custodian.id, role: "owner" } });
    const creatorMembership = await db.teamMembership.create({
      data: { teamId: team.id, accountId: creator.id, role: "member" },
    });
    const session = await db.session.create({
      data: {
        accountId: creator.id,
        tag: `w84-session-${crypto.randomUUID()}`,
        metadata: "{}",
        metadataVersion: 1,
      },
    });
    await db.sessionGrant.create({
      data: {
        sessionId: session.id,
        principalKind: "team",
        teamId: team.id,
        accessLevel: "view",
        effectiveAt: new Date(),
      },
    });

    const N = 20;
    const resources = [];
    for (let i = 0; i < N; i += 1) {
      const resource = await db.teamCredentialResource.create({
        data: {
          teamId: team.id,
          custodianAccountId: custodian.id,
          displayName: `Shared Direct Credential ${i}`,
          disclosureCeiling: "direct_allowed",
          sessionUsePolicy: "team_visibility_required",
          sourceBindingJson: JSON.stringify({
            v: 1,
            kind: "provider_connection",
            connectionId: `pc_${i}`,
            connectionSecurityFingerprint:
              "connection-security:v1:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            credentialSlotId: "apiKey",
          }),
          memberGrants: {
            create: { teamMembershipId: creatorMembership.id, deliveryMode: "direct" },
          },
        },
      });
      resources.push(resource);
    }

    const intents = resources.map((resource, idx) => ({
      v: 1 as const,
      slot: { kind: "connected_service_purpose" as const, purpose: { consumer: { pluginId: "acme.test", localId: `act-${idx}` }, purpose: `purpose-${idx}` } },
      resourceId: resource.id,
      expectedResourceRevision: resource.revision,
      deliveryMode: "direct" as const,
      teamId: team.id,
    }));

    let validateQueries = 0;
    const stopValidate = observeSqliteRequests({
      before: () => {
        validateQueries += 1;
      },
    });
    const validateResult = await inTx((tx) =>
      validateSessionTeamCredentialBindingIntentsInTx(tx, {
        sessionId: session.id,
        accountId: creator.id,
        intents,
        authentication: TEST_AUTHENTICATION,
      }),
    ).finally(stopValidate);

    expect(validateResult).toEqual({ ok: true });
    // BEFORE: O(N) SQL (~80-100+ queries for N=20). AFTER: O(1) batched SQL (<= 16 queries).
    expect(validateQueries).toBeLessThanOrEqual(16);

    let writeQueries = 0;
    const stopWrite = observeSqliteRequests({
      before: () => {
        writeQueries += 1;
      },
    });
    const writeResult = await inTx((tx) =>
      writeParsedSessionTeamCredentialBindingsInTx(tx, {
        sessionId: session.id,
        accountId: creator.id,
        intents,
        authentication: TEST_AUTHENTICATION,
      }),
    ).finally(stopWrite);

    expect(writeResult).toEqual({ ok: true });
    // BEFORE: O(N) visibility/auth/source queries (~50-70 queries). AFTER: <= 24 queries total.
    expect(writeQueries).toBeLessThanOrEqual(24);

    // Fail-closed security contract: stale revision on one intent must refuse cleanly.
    const staleIntents = intents.map((intent, idx) =>
      idx === 10 ? { ...intent, expectedResourceRevision: intent.expectedResourceRevision + 1 } : intent,
    );
    const staleResult = await inTx((tx) =>
      validateSessionTeamCredentialBindingIntentsInTx(tx, {
        sessionId: session.id,
        accountId: creator.id,
        intents: staleIntents,
        authentication: TEST_AUTHENTICATION,
      }),
    );
    expect(staleResult).toMatchObject({ ok: false, reason: "resource_changed", revisionComparison: { expectedRevision: 1, observedRevision: 0 } });
  });

  it("avoids re-stringifying tool JSON schemas on paginated and query-filtered Remote MCP tools/list responses (N=1200 tools)", async () => {
    const tools: RemoteMcpWireTool[] = Array.from({ length: 1200 }, (_, i) => ({
      name: `happier_${i % 4 === 0 ? "session" : "workspace"}_domain_${i}_op`,
      description: `Execute structured operation ${i} on remote MCP catalog`,
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: `Identifier ${i}` },
          mode: { type: "string", enum: ["fast", "strict", "balanced"] },
          nested: {
            type: "object",
            properties: {
              a: { type: "number" },
              b: { type: "boolean" },
              tags: { type: "array", items: { type: "string" } },
            },
            required: ["a"],
          },
        },
        required: ["id"],
      },
      annotations: {
        title: `Operation ${i}`,
        readOnlyHint: i % 2 === 0,
        destructiveHint: false,
      },
    }));
    const catalog = createRemoteMcpToolsListCatalog(tools);
    const request = { headers: { "accept-encoding": "identity" } } as unknown as FastifyRequest;
    const prefixBuf = Buffer.from("{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"tools\":", "utf8");

    // Warm compact + search haystacks once
    const warmReply = createMockReply();
    await sendRemoteMcpToolsListResponse({
      request,
      reply: warmReply as unknown as FastifyReply,
      requestId: 1,
      protocolVersion: "2025-11-25",
      params: { query: "session", limit: 50, compact: true },
      prefixBuf,
      catalog,
    });
    const warmParsed = JSON.parse((warmReply.readPayload() as Buffer).toString("utf8")) as {
      result: { tools: RemoteMcpWireTool[]; nextCursor?: string };
    };
    expect(warmParsed.result.tools).toHaveLength(50);

    let toolArrayStringifyCalls = 0;
    const origStringify = JSON.stringify;
    vi.spyOn(JSON, "stringify").mockImplementation(((value: unknown, ...rest: unknown[]) => {
      if (Array.isArray(value) && value.length > 0 && typeof (value[0] as { name?: unknown })?.name === "string") {
        toolArrayStringifyCalls += 1;
      }
      return origStringify(value, ...(rest as [never, never]));
    }) as typeof JSON.stringify);

    let cursor: string | undefined;
    for (let page = 0; page < 10; page += 1) {
      const reply = createMockReply();
      await sendRemoteMcpToolsListResponse({
        request,
        reply: reply as unknown as FastifyReply,
        requestId: page + 2,
        protocolVersion: "2025-11-25",
        params: cursor ? { cursor } : { limit: 50 },
        prefixBuf,
        catalog,
      });
      const parsed = JSON.parse((reply.readPayload() as Buffer).toString("utf8")) as {
        result: { tools: RemoteMcpWireTool[]; nextCursor?: string };
      };
      expect(parsed.result.tools).toHaveLength(50);
      expect(parsed.result.tools[0]).toEqual(tools[page * 50]);
      cursor = parsed.result.nextCursor;
    }

    for (let q = 0; q < 10; q += 1) {
      const reply = createMockReply();
      await sendRemoteMcpToolsListResponse({
        request,
        reply: reply as unknown as FastifyReply,
        requestId: q + 100,
        protocolVersion: "2025-11-25",
        params: { query: "session", limit: 50 },
        prefixBuf,
        catalog,
      });
      const parsed = JSON.parse((reply.readPayload() as Buffer).toString("utf8")) as {
        result: { tools: RemoteMcpWireTool[] };
      };
      expect(parsed.result.tools).toHaveLength(50);
      expect(parsed.result.tools[0]).toEqual(tools[0]);
    }

    // BEFORE: 20 full-page JSON.stringify(pageTools) calls over 1,000 deep tool schemas.
    // AFTER: 0 tool-array JSON.stringify calls (uses pre-serialized catalog slices).
    expect(toolArrayStringifyCalls).toBe(0);
  });
});
