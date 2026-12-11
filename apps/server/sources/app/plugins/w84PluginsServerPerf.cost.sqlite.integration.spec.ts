import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { PluginManifestV2Schema } from "@happier-dev/protocol/plugins/manifest/v2";
import { PluginUiReleaseSlotV1Schema } from "@happier-dev/protocol/plugins/availability/v1";
import { PluginUiArtifactDigestV1Schema } from "@happier-dev/protocol/plugins/ui/artifactIntegrity";

import { db } from "@/storage/db";
import { inReadSnapshot } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";

import { resolveCurrentClaimablePluginMachineMaterializationsTx } from "./availability/claimableMaterializations";
import { encryptPluginWebhookCredentialSecretV1 } from "./webhooks/credentialCipher";
import { readPluginWebhookVerificationCredentialsBatchV1 } from "./webhooks/credentialStore";

function countTableVerb(
  summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>["summary"]>,
  verb: string,
  table: string,
): number {
  return (summary.sqlFingerprints ?? [])
    .filter((fp) => fp.verb === verb && fp.table === table)
    .reduce((total, fp) => total + fp.count, 0);
}

describe("W84-PLUGINS-P3 Server plugin hot-path cost contracts (SQLite)", () => {
  let harness: LightSqliteHarness | undefined;

  beforeAll(async () => {
    vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
    vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
    vi.stubEnv("HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "optional");
    vi.stubEnv("HANDY_MASTER_SECRET", "w84-test-master-secret-32-bytes-minimum!!");
    harness = await createLightSqliteHarness({
      tempDirPrefix: "happier-w84-server-cost-",
      initAuth: false,
      initEncrypt: true,
      initFiles: false,
    });
  }, 120_000);

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.pluginWebhookEndpoint.deleteMany();
    await db.pluginWebhookRoute.updateMany({ data: { currentCredentialId: null, previousCredentialId: null } });
    await db.pluginWebhookCredential.deleteMany();
    await db.pluginWebhookRoute.deleteMany();
    await db.pluginMachineMaterialization.deleteMany();
    await db.accountPluginRelease.deleteMany();
    await db.accountPluginIntent.deleteMany();
    await db.machine.deleteMany();
    await db.accountChange.deleteMany();
    await db.account.deleteMany();
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await harness?.close();
  });

  it("T4 resolveCurrentClaimablePluginMachineMaterializationsTx validates each unique release and release-less intent once across 25 machines", async () => {
    const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" }, select: { id: true } });
    const serverIdentityId = `srv_w84_${randomUUID().slice(0, 8)}`;
    const M = 25;
    const digestA = `sha256:${"a".repeat(64)}`;
    const digestB = `sha256:${"b".repeat(64)}`;
    const digestRL = `sha256:${"c".repeat(64)}`;
    const slots = Array.from({ length: 6 }, (_, i) => ({
      contributionId: `contrib-${i}`,
      artifactId: `art-${i}`,
      tier: "reactNative" as const,
      platform: "web" as const,
      artifactDigest: `sha256:${String(i + 1).repeat(64)}`,
      hostUiApiRange: ">=1.0.0",
    }));

    for (const [pluginId, digest] of [["com.w84.portable.a", digestA], ["com.w84.portable.b", digestB]] as const) {
      const manifest = PluginManifestV2Schema.parse({
        schemaVersion: 2,
        id: pluginId,
        version: "1.0.0",
        displayName: pluginId,
        engines: { happier: ">=0.3.0" },
        runtime: { apiVersion: 1 },
        contributes: {},
      });
      await db.accountPluginRelease.create({
        data: {
          accountId: account.id,
          pluginId,
          version: "1.0.0",
          archiveDigestSha256: digest,
          normalizedManifest: manifest,
          collectionContracts: [],
          uiSlots: slots,
        },
      });
    }

    const machines = Array.from({ length: M }, (_, i) => ({
      id: `w84-m-${String(i).padStart(3, "0")}`,
      accountId: account.id,
      installationId: `inst-${String(i).padStart(3, "0")}`,
      metadata: "{}",
      pluginMaterializationRevision: 1n,
    }));
    await db.machine.createMany({ data: machines });

    const rlPluginId = "com.w84.bundled.rl";
    await db.accountPluginIntent.create({
      data: {
        accountId: account.id,
        pluginId: rlPluginId,
        enabled: true,
        desiredVersion: null,
        writableCollections: [],
        releaseLessDeclaration: {
          schemaVersion: 4,
          legacyDeclaration: null,
          machines: machines.map((m) => ({
            machineId: m.id,
            machineInstallationId: m.installationId,
            declaration: {
              manifestDigestSha256: digestRL,
              manifest: { schemaVersion: 2, id: rlPluginId, version: "1.0.0", contributes: {} },
            },
          })),
        },
      },
    });

    const now = new Date();
    const uiArtifacts = slots.map((s) => ({ ...s }));
    await db.pluginMachineMaterialization.createMany({
      data: machines.flatMap((m, idx) => [
        {
          accountId: account.id, serverIdentityId, machineId: m.id, materializationId: `mat-a-${idx}`,
          pluginId: "com.w84.portable.a", version: "1.0.0", sourceClass: "registryPackage",
          portableRelease: true, archiveDigestSha256: digestA, uiArtifacts, enabled: true, trustState: "trusted", observedAt: now,
        },
        {
          accountId: account.id, serverIdentityId, machineId: m.id, materializationId: `mat-b-${idx}`,
          pluginId: "com.w84.portable.b", version: "1.0.0", sourceClass: "registryPackage",
          portableRelease: true, archiveDigestSha256: digestB, uiArtifacts, enabled: true, trustState: "trusted", observedAt: now,
        },
        {
          accountId: account.id, serverIdentityId, machineId: m.id, materializationId: `mat-rl-${idx}`,
          pluginId: rlPluginId, version: "1.0.0", sourceClass: "bundledFirstParty",
          portableRelease: false, archiveDigestSha256: null, uiArtifacts: [], enabled: true, trustState: "trusted", observedAt: now,
        },
      ]),
    });

    const slotParseSpy = vi.spyOn(PluginUiReleaseSlotV1Schema, "parse");
    const digestSafeParseSpy = vi.spyOn(PluginUiArtifactDigestV1Schema, "safeParse");

    const targets = machines.map((m) => ({ machineId: m.id, machineInstallationId: m.installationId }));
    const results = await inReadSnapshot((tx) =>
      resolveCurrentClaimablePluginMachineMaterializationsTx({ tx, accountId: account.id, serverIdentityId, targets }),
    );

    expect(results).toHaveLength(M * 3);
    // BEFORE: 25 * 12 = 300 slot parses and 25 * 25 = 625 digest safeParses.
    // AFTER: 12 slot parses (once per unique release) and <= 25 digest safeParses (once per unique intent).
    expect(slotParseSpy).toHaveBeenCalledTimes(12);
    expect(digestSafeParseSpy.mock.calls.length).toBeLessThanOrEqual(M + 1);
  });

  it("T5 readPluginWebhookVerificationCredentialsBatchV1 retires 16 expired previous credentials in one batched transaction instead of 16 serial transactions", async () => {
    const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" }, select: { id: true } });
    const now = new Date("2026-12-10T12:00:00.000Z");
    const expiredAt = new Date(now.getTime() - 60_000);
    const futureAt = new Date(now.getTime() + 60_000);
    const N = 16;
    const routeIds: string[] = [];

    for (let i = 0; i < N; i += 1) {
      const route = await db.pluginWebhookRoute.create({
        data: { opaqueRouteId: `w84-opaque-${i}-${randomUUID()}`, verifierKind: "github_hmac_sha256_v1", routingKind: "accountEndpoint", enabled: true },
        select: { id: true },
      });
      const curVer = `cur-${i}`;
      const prevVer = `prev-${i}`;
      const curEnc = encryptPluginWebhookCredentialSecretV1({ routeId: route.id, verifierKind: "github_hmac_sha256_v1", credentialVersionId: curVer, secret: `secret-cur-${i}` });
      const prevEnc = encryptPluginWebhookCredentialSecretV1({ routeId: route.id, verifierKind: "github_hmac_sha256_v1", credentialVersionId: prevVer, secret: `secret-prev-${i}` });
      const curCred = await db.pluginWebhookCredential.create({
        data: { routeId: route.id, credentialVersionId: curVer, verifierKind: "github_hmac_sha256_v1", encryptedSecret: Buffer.from(curEnc), state: "current" },
        select: { id: true },
      });
      const prevCred = await db.pluginWebhookCredential.create({
        data: { routeId: route.id, credentialVersionId: prevVer, verifierKind: "github_hmac_sha256_v1", encryptedSecret: Buffer.from(prevEnc), state: "previous", acceptUntil: expiredAt },
        select: { id: true },
      });
      await db.pluginWebhookRoute.update({ where: { id: route.id }, data: { currentCredentialId: curCred.id, previousCredentialId: prevCred.id } });
      await db.pluginWebhookEndpoint.create({
        data: { id: `w84-ep-${i}-${randomUUID()}`, routeId: route.id, accountId: account.id, routingKind: "accountEndpoint", pluginId: `example.hook.${i % 2}`, webhookContributionId: `c-${i}`, handlerActionId: "h", sourceInstanceId: `s-${i}`, setupKind: "manual" },
      });
      routeIds.push(route.id);
    }

    // Plus 1 route with non-expired previous credential
    const liveRoute = await db.pluginWebhookRoute.create({
      data: { opaqueRouteId: `w84-live-${randomUUID()}`, verifierKind: "github_hmac_sha256_v1", routingKind: "accountEndpoint", enabled: true },
      select: { id: true },
    });
    const liveCurEnc = encryptPluginWebhookCredentialSecretV1({ routeId: liveRoute.id, verifierKind: "github_hmac_sha256_v1", credentialVersionId: "live-cur", secret: "secret-live-cur" });
    const livePrevEnc = encryptPluginWebhookCredentialSecretV1({ routeId: liveRoute.id, verifierKind: "github_hmac_sha256_v1", credentialVersionId: "live-prev", secret: "secret-live-prev" });
    const liveCur = await db.pluginWebhookCredential.create({
      data: { routeId: liveRoute.id, credentialVersionId: "live-cur", verifierKind: "github_hmac_sha256_v1", encryptedSecret: Buffer.from(liveCurEnc), state: "current" },
      select: { id: true },
    });
    const livePrev = await db.pluginWebhookCredential.create({
      data: { routeId: liveRoute.id, credentialVersionId: "live-prev", verifierKind: "github_hmac_sha256_v1", encryptedSecret: Buffer.from(livePrevEnc), state: "previous", acceptUntil: futureAt },
      select: { id: true },
    });
    await db.pluginWebhookRoute.update({ where: { id: liveRoute.id }, data: { currentCredentialId: liveCur.id, previousCredentialId: livePrev.id } });
    routeIds.push(liveRoute.id);

    const { result, summary } = await captureSqlTelemetry(() =>
      readPluginWebhookVerificationCredentialsBatchV1({ routeIds, now }),
    );

    expect(result.size).toBe(N + 1);
    for (let i = 0; i < N; i += 1) {
      expect(result.get(routeIds[i]!)).toEqual([{ credentialVersionId: `cur-${i}`, secret: `secret-cur-${i}` }]);
    }
    expect(result.get(liveRoute.id)).toEqual([
      { credentialVersionId: "live-cur", secret: "secret-live-cur" },
      { credentialVersionId: "live-prev", secret: "secret-live-prev" },
    ]);
    // Expired previous credentials physically retired; live previous retained
    const remainingPrevious = await db.pluginWebhookCredential.count({ where: { state: "previous" } });
    expect(remainingPrevious).toBe(1);

    // Cost contract: BEFORE issued 16 separate transactions (16 route UPDATEs + 16 cred DELETEs, >80 total SQL statements).
    const routeUpdates = countTableVerb(summary!, "UPDATE", "PluginWebhookRoute");
    const credDeletes = countTableVerb(summary!, "DELETE", "PluginWebhookCredential");
    expect(routeUpdates).toBeLessThanOrEqual(2);
    expect(credDeletes).toBeLessThanOrEqual(2);
    expect(summary!.sqlCount).toBeLessThanOrEqual(24);
  });
});
