import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";

import { readTeamSummaryCountsInTx } from "../teamSummaryCounts";
import { revokeExternalSourceFactsInTx } from "./externalFacts";

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>["summary"]>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

describe("W53-G Pillar 1: Team external-source revocation N+1 & membership P2029 cost contracts", () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w53g-extfacts-cost-",
            initAuth: false,
            env: {
                HAPPIER_FEATURE_TEAMS__ENABLED: "1",
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
            },
        });
    }, 180_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    it("revokes 12 external group bindings + 20 managed memberships with credential keys/grants/material in O(1) batched SQL", async () => {
        const BINDING_COUNT = 12;
        const MEMBER_COUNT = 20;
        const RESOURCE_COUNT = 2;

        const custodian = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: "plain" },
        });
        const nativeMemberAcc = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: "plain" },
        });
        const acme = await db.team.create({ data: { name: "W53G Revoke Cost Team" } });
        await db.teamMembership.create({
            data: { teamId: acme.id, accountId: custodian.id, role: "owner", status: "active" },
        });
        const nativeMembership = await db.teamMembership.create({
            data: { teamId: acme.id, accountId: nativeMemberAcc.id, role: "member", status: "active" },
        });

        const provider = await db.identityProviderInstance.create({
            data: { ownerTeamId: acme.id, kind: "workos_sso", displayName: "Okta", config: { v: 1 } },
        });
        const connection = await db.teamIdentityConnection.create({
            data: { teamId: acme.id, providerInstanceId: provider.id, externalReference: { v: 1 }, settings: { v: 1 } },
        });
        const directorySource = await db.teamDirectorySource.create({
            data: {
                teamId: acme.id,
                kind: "workos_directory",
                displayName: "Okta Dir",
                externalSourceKey: `workos:${acme.id}:${randomUUID()}`,
                bindingConfig: { v: 1, kind: "workos_directory" },
                teamIdentityConnectionId: connection.id,
            },
        });

        const resources = [];
        for (let r = 0; r < RESOURCE_COUNT; r++) {
            resources.push(await db.teamCredentialResource.create({
                data: {
                    teamId: acme.id,
                    custodianAccountId: custodian.id,
                    displayName: storedPlainPrivateLabel(`Cred Resource ${r}`),
                    sourceBindingJson: JSON.stringify({ v: 1, kind: "provider_connection", connectionId: `conn-${r}`, connectionSecurityFingerprint: `fp-${r}`, credentialSlotId: "apiKey" }),
                    disclosureCeiling: "brokered_only",
                    sessionUsePolicy: "personal_allowed",
                    enabled: true,
                    revision: 1,
                },
            }));
        }

        const groups = [];
        const bindings = [];
        for (let b = 0; b < BINDING_COUNT; b++) {
            const g = await db.teamGroup.create({
                data: { teamId: acme.id, name: storedPlainPrivateLabel(`Ext Group ${b}`) },
            });
            groups.push(g);
            const binding = await db.teamExternalGroupBinding.create({
                data: {
                    teamId: acme.id,
                    teamGroupId: g.id,
                    directorySourceId: directorySource.id,
                    externalGroupId: `ext-g-${b}`,
                    bindingMode: "native_target",
                },
            });
            bindings.push(binding);
        }

        // Preserve a native group contribution on group 0 to verify it survives revocation
        await db.teamGroupMembership.create({
            data: {
                teamId: acme.id,
                teamGroupId: groups[0]!.id,
                teamMembershipId: nativeMembership.id,
                nativeContribution: true,
            },
        });

        const managedMemberships = [];
        for (let m = 0; m < MEMBER_COUNT; m++) {
            const acc = await db.account.create({
                data: { publicKey: randomUUID(), encryptionMode: "plain" },
            });
            const mem = await db.teamMembership.create({
                data: { teamId: acme.id, accountId: acc.id, role: "member", status: "active" },
            });
            await db.teamProvisionedIdentity.create({
                data: {
                    directorySourceId: directorySource.id,
                    teamId: acme.id,
                    boundAccountId: acc.id,
                    teamMembershipId: mem.id,
                    teamMembershipTeamId: acme.id,
                    externalUserId: `ext-u-${m}`,
                    state: "active",
                },
            });
            managedMemberships.push({ acc, mem });

            // Give each member grants, recipient materials, and external API keys across all resources
            for (const res of resources) {
                await db.teamCredentialMemberGrant.create({
                    data: {
                        resourceId: res.id,
                        teamMembershipId: mem.id,
                        deliveryMode: JSON.stringify(["brokered"]),
                    },
                });
                await db.teamCredentialRecipientMaterial.create({
                    data: {
                        resourceId: res.id,
                        recipientAccountId: acc.id,
                        recipientMode: "plain",
                        storedMaterial: Buffer.from("{}"),
                        sourceVersion: "v1",
                        sourceMemberKey: `member-${m}`,
                    },
                });
                await db.teamCredentialExternalApiKey.create({
                    data: {
                        id: randomUUID(),
                        resourceId: res.id,
                        teamMembershipId: mem.id,
                        label: storedPlainPrivateLabel(`Key ${m}`),
                        displayPrefix: "hp_test",
                        secretDigest: `digest-${m}-${res.id}`,
                    },
                });
            }
        }

        // Add 2 external group contributions per binding (24 total)
        for (let b = 0; b < BINDING_COUNT; b++) {
            for (let k = 0; k < 2; k++) {
                const target = managedMemberships[(b * 2 + k) % MEMBER_COUNT]!;
                await db.teamGroupMembership.upsert({
                    where: { teamGroupId_teamMembershipId: { teamGroupId: groups[b]!.id, teamMembershipId: target.mem.id } },
                    create: { teamId: acme.id, teamGroupId: groups[b]!.id, teamMembershipId: target.mem.id, nativeContribution: false },
                    update: {},
                });
                await db.teamGroupMembershipExternalContribution.create({
                    data: {
                        teamGroupId: groups[b]!.id,
                        teamMembershipId: target.mem.id,
                        externalGroupBindingId: bindings[b]!.id,
                    },
                });
            }
        }

        const start = performance.now();
        const telemetry = await captureSqlTelemetry(() =>
            inTx((tx) => revokeExternalSourceFactsInTx(tx, {
                teamId: acme.id,
                owner: { kind: "directory_source", directorySourceId: directorySource.id },
            })),
        );
        const durationMs = performance.now() - start;

        const result = telemetry.result;
        const summary = telemetry.summary!;
        const metrics = {
            durationMs: Number(durationMs.toFixed(2)),
            totalQueries: summary.sqlCount,
            ormQueries: summary.ormCount,
            deleteTeamMembership: countTableVerb(summary, "DELETE", "TeamMembership"),
            deleteExtBinding: countTableVerb(summary, "DELETE", "TeamExternalGroupBinding"),
            deleteExtContrib: countTableVerb(summary, "DELETE", "TeamGroupMembershipExternalContribution"),
            selectExtApiKey: countTableVerb(summary, "SELECT", "TeamCredentialExternalApiKey"),
            deleteExtApiKey: countTableVerb(summary, "DELETE", "TeamCredentialExternalApiKey"),
            deleteMemberGrant: countTableVerb(summary, "DELETE", "TeamCredentialMemberGrant"),
            deleteRecipientMat: countTableVerb(summary, "DELETE", "TeamCredentialRecipientMaterial"),
            insertActivity: countTableVerb(summary, "INSERT", "TeamCredentialActivityEvent"),
        };
        console.log("[W53G-P1-MEASURE]", JSON.stringify(metrics));

        // Behavioral parity assertions
        expect(result.membershipsRemoved).toBe(MEMBER_COUNT);
        expect(result.contributionsRemoved).toBe(BINDING_COUNT * 2);
        expect(result.affectedAccountIds).toHaveLength(MEMBER_COUNT);

        expect(await db.teamExternalGroupBinding.count({ where: { directorySourceId: directorySource.id } })).toBe(0);
        expect(await db.teamGroupMembershipExternalContribution.count()).toBe(0);
        // Only custodian + nativeMember survive
        expect(await db.teamMembership.count({ where: { teamId: acme.id } })).toBe(2);
        // Native group membership on group 0 survives, all external-only group memberships gone
        const remainingGroupMemberships = await db.teamGroupMembership.findMany({ where: { teamId: acme.id } });
        expect(remainingGroupMemberships).toHaveLength(1);
        expect(remainingGroupMemberships[0]!.teamMembershipId).toBe(nativeMembership.id);
        expect(await db.teamCredentialExternalApiKey.count()).toBe(0);
        expect(await db.teamCredentialMemberGrant.count()).toBe(0);
        expect(await db.teamCredentialRecipientMaterial.count()).toBe(0);

        const keyRevokedCount = await db.teamCredentialActivityEvent.count({ where: { kind: "external_key_revoked" } });
        const audienceChangedCount = await db.teamCredentialActivityEvent.count({ where: { kind: "audience_changed" } });
        expect(keyRevokedCount).toBe(MEMBER_COUNT * RESOURCE_COUNT);
        expect(audienceChangedCount).toBe(MEMBER_COUNT * RESOURCE_COUNT);

        for (const res of resources) {
            const refreshed = await db.teamCredentialResource.findUniqueOrThrow({ where: { id: res.id }, select: { revision: true } });
            expect(refreshed.revision).toBeGreaterThan(1);
        }

        // Strict O(1)-batch SQL cost contract (FAILS RED before batching!)
        expect(metrics.totalQueries).toBeLessThanOrEqual(110);
        expect(metrics.deleteTeamMembership).toBeLessThanOrEqual(2);
        expect(metrics.deleteExtBinding).toBeLessThanOrEqual(2);
        expect(metrics.deleteExtContrib).toBeLessThanOrEqual(2);
        expect(metrics.selectExtApiKey).toBeLessThanOrEqual(2);
        expect(metrics.deleteExtApiKey).toBeLessThanOrEqual(2);
        expect(metrics.deleteMemberGrant).toBeLessThanOrEqual(2);
        expect(metrics.deleteRecipientMat).toBeLessThanOrEqual(2);
        expect(metrics.insertActivity).toBeLessThanOrEqual(4);
    });

    it("chunks >999 teamIds in readTeamSummaryCountsInTx without SQLite P2029", async () => {
        const team = await db.team.create({ data: { name: "W53G P2029 Summary Team" } });
        const ids = [team.id, ...Array.from({ length: 1_200 }, (_, i) => `missing-team-${i}`)];

        const counts = await inTx((tx) => readTeamSummaryCountsInTx(tx, ids));
        expect(counts.size).toBe(ids.length);
        expect(counts.get(team.id)).toEqual({
            members: 0,
            suspendedMembers: 0,
            groups: 0,
            archivedGroups: 0,
            waitingInvitations: 0,
        });
    });
});
