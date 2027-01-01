import { runnerActivationKeyFixture } from "./ephemeralRunner/runnerActivationKey.testkit.js";
import { verifyRunnerClaimV1, signRunnerActivationStatementV1 } from './ephemeralRunner/runnerStatements.js';
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { encodeBase64 } from "./crypto/base64.js";
import { createCanonicalJsonSigningInput } from "./crypto/canonicalJson.js";
import { installationKeyPairFixture } from "./machines/identity/installationRecipientV1.testkit.js";
import { signMachineInstallationProof } from "./machines/identity/installationProof.js";
import { completeActionResult, completeExecutionRunServiceActionResult, settleActionOutput } from "./actions/executor/resultProjection.js";
import { PluginDomainChangeEntrySchema, buildPluginDomainAccountChangeEntityId } from "./changes/pluginDomain.js";
import { resolveSessionPersonalAttentionV1 } from "./sessions/personal/attention.js";
import { resolvePersonalFollowOnceAttentionV1 } from "./sessions/follow/accountFollow.js";
import { BuildDefaultProfileSchema } from "./organizationPolicy/buildDefaultProfile.js";
import { parseOrganizationPolicyV1 } from "./organizationPolicy/organizationPolicyV1.js";
import { projectOrganizationPolicy, OrganizationPolicyProjectionSchema } from "./organizationPolicy/organizationPolicyProjection.js";

const runnerXWingPublicKey = encodeBase64(new Uint8Array(1216).fill(69), "base64url");

const PROTOCOL_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

type DistGraphReport = Readonly<{
  total: number;
  proto: number;
  zod: number;
  ajv: number;
  files: readonly string[];
  directImports: readonly string[];
}>;

function measureBuiltDistGraph(distRelPath: string): DistGraphReport | null {
  const fullPath = path.join(PROTOCOL_ROOT, "dist", distRelPath);
  if (!existsSync(fullPath)) return null;
  const code = `
    import { registerHooks } from "node:module";
    import { pathToFileURL } from "node:url";
    const files = new Set();
    const direct = new Set();
    const rootUrl = pathToFileURL(${JSON.stringify(fullPath)}).href;
    registerHooks({
      resolve(specifier, context, nextResolve) {
        const res = nextResolve(specifier, context);
        if (res.url && res.url.startsWith("file://")) {
          files.add(res.url);
          if (context.parentURL === rootUrl) direct.add(res.url);
        }
        return res;
      },
    });
    await import(rootUrl);
    const list = [...files];
    console.log(JSON.stringify({
      total: list.length,
      proto: list.filter((u) => u.includes("/packages/protocol/")).length,
      zod: list.filter((u) => u.includes("/zod/")).length,
      ajv: list.filter((u) => u.includes("/ajv")).length,
      files: list,
      directImports: [...direct],
    }));
  `;
  const stdout = execFileSync(process.execPath, ["--input-type=module", "-e", code], {
    cwd: PROTOCOL_ROOT,
    encoding: "utf8",
    maxBuffer: 16 << 20,
    env: { ...process.env, NODE_OPTIONS: "" },
  }, 120_000);
  return JSON.parse(stdout.trim().split("\n").at(-1)!) as DistGraphReport;
}

function readSource(srcRelPath: string): string {
  return readFileSync(path.join(PROTOCOL_ROOT, "src", srcRelPath), "utf8");
}

describe("W56-B protocol leaf-cut module-graph cost contracts", () => {
  it("Target #2a: resultProjection has zero static actionSpecs / execution-run barrel imports and preserves settlement parity", () => {
    const src = readSource("actions/executor/resultProjection.ts");
    expect(src).not.toMatch(/from\s+["\x27]\.\.\/actionSpecs\.js["\x27]/);
    expect(src).not.toMatch(/from\s+["\x27]\.\.\/\.\.\/execution\/runs\/(index|streaming|responseSchemas)\.js["\x27]/);

    const dist = measureBuiltDistGraph("actions/executor/resultProjection.js");
    if (dist) {
      expect(dist.files.some((u) => u.endsWith("/actions/actionSpecs.js"))).toBe(false);
      expect(dist.files.some((u) => u.endsWith("/execution/runs/streaming.js"))).toBe(false);
      expect(dist.files.some((u) => u.endsWith("/execution/runs/index.js"))).toBe(false);
      // The graph gained about 110 schema leaves since the cut, spread over some 60 folders; none is a barrel or the Action catalog.
      expect(dist.total).toBeLessThanOrEqual(1900);
    }

    // Runtime parity for sync settlement & execution-run response projection
    expect(settleActionOutput("session.capabilities.get", completeActionResult({ ok: false, code: "preview_timeout" })))
      .toMatchObject({ ok: false, errorCode: "preview_timeout" });
    expect(completeExecutionRunServiceActionResult("execution.run.send", { ok: true, data: {} }))
      .toEqual({ ok: true, result: { ok: true } });
    expect(completeExecutionRunServiceActionResult("execution.run.ensure", { ok: true, data: {} }))
      .toEqual({ ok: true, result: { ok: true } });
    expect(completeExecutionRunServiceActionResult("execution.run.stream.start", { ok: true, data: { streamId: "s1" } }))
      .toEqual({ ok: true, result: { streamId: "s1" } });
    expect(completeExecutionRunServiceActionResult("execution.run.stream.read", {
      ok: true,
      data: { streamId: "s1", events: [], nextCursor: 0, done: true },
    })).toEqual({ ok: true, result: { streamId: "s1", events: [], nextCursor: 0, done: true } });
  }, 120_000);

  it("Target #3: ephemeralRunner/endpoint and machines/machineStoredContent exclude installationIdentity and AJV while preserving claim verification", () => {
    const endpointSrc = readSource("ephemeralRunner/endpoint.ts");
    expect(endpointSrc).not.toMatch(/from\s+["\x27]\.\.\/machines\/identity\/installationIdentity\.js["\x27]/);

    const endpointDist = measureBuiltDistGraph("ephemeralRunner/endpoint.js");
    if (endpointDist) {
      expect(endpointDist.ajv).toBe(0);
      expect(endpointDist.files.some((u) => u.endsWith("/machines/identity/installationIdentity.js"))).toBe(false);
      expect(endpointDist.total).toBeLessThanOrEqual(250);
    }

    const storedDist = measureBuiltDistGraph("machines/machineStoredContent.js");
    if (storedDist) {
      expect(storedDist.ajv).toBe(0);
      expect(storedDist.total).toBeLessThanOrEqual(260);
    }

    // Runtime parity: verifyRunnerClaimV1 accepts valid proof and rejects forged machineId
    const activationKey = runnerActivationKeyFixture(new Uint8Array(32).fill(11));
    const installationKey = installationKeyPairFixture(new Uint8Array(32).fill(12));
    const binding = {
      activationId: "00000000-0000-4000-8000-000000000002",
      homeServerIdentityId: "srv_w56b_test",
      creatorAccountId: "acct_w56b",
      creatorTokenEpoch: 1,
      activationExpiresAt: null,
      workspace: { kind: "choose_on_endpoint" as const },
      sessionId: "sess_w56b",
      machineId: "mach_w56b",
      authoringCommitment: encodeBase64(new Uint8Array(32).fill(14), "base64url"),
      activationSigningPublicKey: encodeBase64(activationKey.publicKey, "base64url"),
      artifact: { product: "happier-runner", version: "0.3.0", target: "linux-x64", sha256: "b".repeat(64) },
      endpointFactsRecipient: { mode: "plain" as const, creatorAccountId: "acct_w56b" },
    };
    const payload = {
      v: 1 as const,
      purpose: "happier.ephemeral-session-runner.claim" as const,
      binding,
      installation: {
        installationId: "inst_w56b",
        publicKey: encodeBase64(installationKey.ed25519PublicKey, "base64url"), mlDsa65PublicKey: encodeBase64(installationKey.publicKey, "base64url"),
        installationXWingPublicKey: runnerXWingPublicKey,
        proof: signMachineInstallationProof({
          payload: { version: 1, installationXWingPublicKey: runnerXWingPublicKey, installationId: "inst_w56b", machineId: binding.machineId, accountId: binding.creatorAccountId },
          privateKey: installationKey.secretKey,
        }),
      },
      protocolEpoch: 1 as const,
    };
    const signature = signRunnerActivationStatementV1(new TextEncoder().encode(createCanonicalJsonSigningInput(payload)), activationKey.secretKey);
    expect(verifyRunnerClaimV1({ claim: { payload, signature }, expectedBinding: binding })).toEqual({ payload, signature });
    expect(verifyRunnerClaimV1({ claim: { payload, signature }, expectedBinding: { ...binding, machineId: "mach_other" } })).toBeNull();
  }, 120_000);

  it("Target #4: changes/pluginDomain, changes/index, and sessions/personal/attention exclude heavy SCC barrels and AJV", () => {
    const pluginDomainSrc = readSource("changes/pluginDomain.ts");
    expect(pluginDomainSrc).not.toMatch(/from\s+["\x27]\.\.\/plugins\/data\/collectionsV1\.js["\x27]/);

    const attentionSrc = readSource("sessions/personal/attention.ts");
    expect(attentionSrc).not.toMatch(/from\s+["\x27]\.\.\/follow\/accountFollow\.js["\x27]/);

    const pluginDomainDist = measureBuiltDistGraph("changes/pluginDomain.js");
    if (pluginDomainDist) {
      expect(pluginDomainDist.ajv).toBe(0);
      expect(pluginDomainDist.total).toBeLessThanOrEqual(160);
    }

    const changesDist = measureBuiltDistGraph("changes/index.js");
    if (changesDist) {
      expect(changesDist.ajv).toBe(0);
      expect(changesDist.total).toBeLessThanOrEqual(190);
    }

    const attentionDist = measureBuiltDistGraph("sessions/personal/attention.js");
    if (attentionDist) {
      expect(attentionDist.ajv).toBe(0);
      expect(attentionDist.files.some((u) => u.endsWith("/sessions/follow/accountFollow.js"))).toBe(false);
      expect(attentionDist.total).toBeLessThanOrEqual(280);
    }

    // Runtime parity
    const hint = { pluginDomain: "availability" as const, pluginId: "acme.demo" };
    const entityId = buildPluginDomainAccountChangeEntityId(hint);
    expect(PluginDomainChangeEntrySchema.safeParse({
      cursor: 1, kind: "pluginDomain", entityId, changedAt: 100, hint,
    }).success).toBe(true);
    expect(resolvePersonalFollowOnceAttentionV1({
      delivery: { event: "ready", turnId: "turn_1", agentStateVersion: 1 },
    })).toBe("ready_after_read");
    expect(resolveSessionPersonalAttentionV1({
      tracked: false, accessible: true, accountSuspended: false, contentAvailable: true,
      visibleSessionSeq: 1, readState: { state: "tracking", lastViewedSessionSeq: 1 },
      latestReadyEventSeq: null, latestFailureSeq: null, hasPrimarySessionFailure: false,
      pendingBlockedCount: 0, pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0,
      capabilities: { canSubmitAgentInput: true, canApprovePermissions: true },
      responsible: false, discussion: { hasUnread: false, hasMention: false },
      attentionStanding: "none", reminderDue: false,
      onceDelivery: { event: "ready", turnId: "turn_1", agentStateVersion: 1 },
    })).toMatchObject({ needsAttention: true, primary: "ready_after_read" });
  }, 120_000);

  it("Target #5: organizationPolicyV1, buildDefaultProfile, and organizationPolicyProjection use zod/mini with exact validation parity", () => {
    for (const rel of [
      "organizationPolicy/organizationPolicyV1.ts",
      "organizationPolicy/buildDefaultProfile.ts",
      "organizationPolicy/organizationPolicyProjection.ts",
    ]) {
      const src = readSource(rel);
      expect(src).not.toMatch(/from\s+["\x27]zod["\x27]/);
      expect(src).toMatch(/from\s+["\x27]\.\.\/zodRuntimePolicy\.js["\x27]/);
    }

    const profileDist = measureBuiltDistGraph("organizationPolicy/buildDefaultProfile.js");
    if (profileDist) {
      expect(profileDist.files.some((u) => u.endsWith("/node_modules/zod/index.js"))).toBe(false);
    }

    const orgDist = measureBuiltDistGraph("organizationPolicy/organizationPolicyV1.js");
    if (orgDist) {
      expect(orgDist.directImports.some((u) => u.endsWith("/node_modules/zod/index.js"))).toBe(false);
    }

    // Runtime parity: URL trim + trailing-slash strip, V1/V2/V3 parsing, projection
    expect(BuildDefaultProfileSchema.parse({ home: { url: "  https://home.example.org///  " } }))
      .toEqual({ home: { url: "https://home.example.org" } });
    const parsed = parseOrganizationPolicyV1(JSON.stringify({
      schemaVersion: 3,
      organization: "Example",
      home: { url: "https://home.example.org/", locked: true },
      relays: { policy: "automatic", urls: ["https://relay.example.org"] },
      limits: { permissionCeiling: "acceptEdits", allowedAgents: ["example/agent"] },
    }));
    expect(parsed.status).toBe("loaded");
    const projected = projectOrganizationPolicy(parsed);
    expect(OrganizationPolicyProjectionSchema.safeParse(projected).success).toBe(true);
  }, 120_000);
});
