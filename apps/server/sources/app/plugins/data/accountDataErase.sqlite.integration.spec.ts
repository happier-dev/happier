import { storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";
import { createHash } from 'node:crypto';
import Fastify from "fastify";
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from "fastify-type-provider-zod";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as blobFiles from '@/storage/blob/files';
import * as logging from '@/utils/logging/log';
import { markBackupVaultAttached, readAttachedBackupVaultPrefixInTx } from '@/app/backupVault/lifecycle';
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import type { Prisma } from "@prisma/client";
import * as privacyKit from 'privacy-kit';
import {
    ACCOUNT_STORED_CONTENT_PLUGIN_DATA_PROTOCOL_VERSION,
    PluginAccountDataEraseServerOutputV1Schema,
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    MACHINE_PLAIN_DATA_KEY_MARKER,
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
    buildAccountStoredContentCompatibilityHttpHeadersV1,
    encodePlainArtifactStoredContent,
    encodePlainMachineStoredContent,
} from "@happier-dev/protocol";
import { DESIGN_WORK_ARTIFACT_KIND_V1, encodeArtifactKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';

import { pluginDataRoutes } from "@/app/api/routes/plugins/data/pluginDataRoutes";
import { enableAuthentication } from "@/app/api/utils/enableAuthentication";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { auth } from "@/app/auth/auth";
import { getActivePrismaRuntime } from "@/storage/prisma";
import { reserveHostedUsageBucketInTx, settleHostedUsageBucketInTx } from "@/app/plans/hostedUsageBucket";
import { writeVerifiedAccountBackupVaultInTx } from "@/app/plans/accountPlanAddOns";
import { eventRouter } from "@/app/events/connectionEventRouter";
import { resolveMachineAdmissionInTx } from "@/app/machines/machineAccess";
import {
    materializePluginCollectionContractsFromManifestTx,
    readMaterializedPluginCollectionContract,
} from "@/app/plugins/data/collections/contracts";
import { buildPluginCollectionIndexValues } from "./collections/mutation";
import { deleteAccountForErasure, finishPendingAccountErasures } from "./accountDataErase";
import { recordDeliveredSessionRetentionNotice } from "@/app/retention/sessionRetentionNoticeDelivery";
import {
    buildPluginAccountStoragePhysicalKey,
    buildPluginDeclarativeSettingsPhysicalKey,
} from "@/app/kv/accountScopedKv";
import { db } from "@/storage/db";
import { inTx, type Tx } from "@/storage/inTx";
import { backfillPluginCollectionUsageTotalsInTx } from "./collections/usageTotals";
import { assertPluginCollectionUsageTotalsMatchRows } from "./collections/usageTotals.testkit";
import { observePrismaReads } from "@/testkit/observePrismaReads";
import { createNativeSessionTeamCredentialFixture, createPlannedSessionTeamCredentialFixture,
    TEST_AUTHENTICATION } from '@/app/teams/credentials/sessionBinding.testkit';
import { writeSessionTeamCredentialBindingsInTx, stampSessionTeamCredentialNativeDeliveryInTx,
    submitSessionTeamCredentialNativeDeliveryInTx, completeSessionTeamCredentialNativeDeliveryInTx,
    readQualifiedSessionTeamCredentialNativeDeliveriesForManagedMachineInTx } from '@/app/teams/credentials/sessionBinding';
import { readManagedResourceDependenciesInTx } from '@/app/machines/managed/managedRead';
import { publicShareRoutes } from '@/app/api/routes/share/publicShareRoutes';
import { resolveArtifactAccessInTx } from '@/app/artifacts/artifactAccessService';
import { prepareArtifactSignedInLinkJoin } from '@/app/share/artifactSignedInLink';
import { beginHostedSandboxLeaseInTx, recordSandboxCreditEntryInTx, reserveHostedSandboxLease } from '@/app/sandboxes/sandboxLedger';

const PLUGIN_ID = "example.erase";
const COLLECTION_ID = "tasks";

const COLLECTION_MANIFEST = {
    schemaVersion: 2,
    id: PLUGIN_ID,
    version: "1.0.0",
    displayName: "Erase fixture",
    engines: { happier: "^1.0.0" },
    runtime: { apiVersion: 1 },
    contributes: {
        accountCollections: [{
            id: COLLECTION_ID,
            schemaVersion: 1,
            schema: {
                type: "object",
                properties: {
                    id: { type: "string", maxLength: 256 },
                    status: { type: "string", enum: ["open", "closed"] },
                },
                required: ["id", "status"],
                additionalProperties: false,
            },
            serverReadable: ["status"],
            indexes: [{
                id: "by-status",
                fields: [{ field: "status", direction: "asc" }],
            }],
            quota: { maxRowsByIndexPrefix: [{ indexId: "by-status", prefix: ["open"], maxRows: 2 }] },
        }],
    },
} as const;

function toPrismaJson(value: unknown): Prisma.InputJsonValue {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) throw new TypeError("Fixture JSON must be serializable.");
    return JSON.parse(serialized) as Prisma.InputJsonValue;
}

async function createPlainAccount(accountId: string): Promise<void> {
    await db.account.create({
        data: {
            id: accountId,
            publicKey: null,
            encryptionMode: "plain",
            seq: 0,
        },
    });
}

async function materializeFixtureContract() {
    const [ref] = await inTx(async (tx) => (
        await materializePluginCollectionContractsFromManifestTx({
            tx,
            manifest: COLLECTION_MANIFEST,
        })
    ));
    if (!ref) throw new Error("Expected fixture contract.");
    return await db.pluginCollectionContract.findFirstOrThrow({
        where: {
            pluginId: ref.pluginId,
            collectionId: ref.collectionId,
            schemaVersion: ref.schemaVersion,
            contractDigest: ref.contractDigest,
        },
    });
}

async function seedAccountCollectionData(input: Readonly<{
    accountId: string;
    contract: Awaited<ReturnType<typeof materializeFixtureContract>>;
}>) {
    const state = await db.pluginCollectionIndexState.create({
        data: {
            accountId: input.accountId,
            pluginId: PLUGIN_ID,
            collectionId: COLLECTION_ID,
            indexId: "by-status",
            contractId: input.contract.id,
            contractDigest: input.contract.contractDigest,
            buildState: "ready",
            indexedThroughRevision: 1,
        },
    });
    const first = await db.pluginCollectionRow.create({
        data: {
            accountId: input.accountId,
            pluginId: PLUGIN_ID,
            collectionId: COLLECTION_ID,
            rowId: "task-1",
            schemaVersion: input.contract.schemaVersion,
            revision: 1,
            contractId: input.contract.id,
            contractDigest: input.contract.contractDigest,
            contentEnvelope: toPrismaJson({ t: "plain", v: { privateNote: "erase-this-task-1" } }),
        },
    });
    const second = await db.pluginCollectionRow.create({
        data: {
            accountId: input.accountId,
            pluginId: PLUGIN_ID,
            collectionId: COLLECTION_ID,
            rowId: "task-2",
            schemaVersion: input.contract.schemaVersion,
            revision: 1,
            contractId: input.contract.id,
            contractDigest: input.contract.contractDigest,
            contentEnvelope: toPrismaJson({ t: "plain", v: { privateNote: "erase-this-task-2" } }),
        },
    });
    await db.pluginCollectionProjection.createMany({
        data: [first, second].map((row) => ({
            rowDbId: row.id,
            accountId: input.accountId,
            pluginId: PLUGIN_ID,
            collectionId: COLLECTION_ID,
            rowId: row.rowId,
            fieldId: "status",
            typedEncodedValue: JSON.stringify("open"),
            rowRevision: 1,
        })),
    });
    await db.pluginCollectionIndexEntry.createMany({
        data: [first, second].map((row) => ({
            indexStateId: state.id,
            encodedSortKey: buildPluginCollectionIndexValues({
                contract: readMaterializedPluginCollectionContract(input.contract),
                rowId: row.rowId, projection: { status: "open" },
            })[0]!.encodedSortKey,
            rowId: row.rowId,
            rowRevision: 1,
        })),
    });
    await db.pluginCollectionRelation.create({
        data: {
            accountId: input.accountId,
            sourceRowDbId: first.id,
            sourcePluginId: PLUGIN_ID,
            sourceCollectionId: COLLECTION_ID,
            sourceRowId: first.rowId,
            relationId: "task-link",
            targetKind: "collection",
            targetPluginId: PLUGIN_ID,
            targetCollectionId: COLLECTION_ID,
            targetRowId: second.rowId,
            sourceRevision: 1,
        },
    });
    return { state, first, second };
}

async function withProductionAuthenticatedPluginDataApp(
    run: (app: any) => Promise<void>,
): Promise<void> {
    const app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    const typed = app.withTypeProvider<ZodTypeProvider>() as any;
    enableAuthentication(typed);
    pluginDataRoutes(typed);
    await typed.ready();
    try {
        await run(typed);
    } finally {
        await typed.close();
    }
}

describe("plugin Account data erasure", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-plugin-account-data-erase-",
            initAuth: true,
            initEncrypt: false,
            initFiles: false,
            env: {
                HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1',
                HAPPIER_SERVER_IDENTITY_ID: `srv_${'a'.repeat(32)}`,
            },
        });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.simpleCache.deleteMany({ where: { key: { startsWith: 'account-erasure.' } } }),
            () => db.accountChange.deleteMany(),
            () => db.pluginCollectionCandidatePreparationStage.deleteMany(),
            () => db.pluginCollectionIndexEntry.deleteMany(),
            () => db.pluginCollectionProjection.deleteMany(),
            () => db.pluginCollectionRelation.deleteMany(),
            () => db.pluginCollectionRow.deleteMany(),
            () => db.pluginCollectionIndexState.deleteMany(),
            () => db.pluginCollectionContract.deleteMany(),
            () => db.userKVStore.deleteMany(),
            () => db.homeAdministrationEvent.deleteMany(),
            () => db.uploadedFile.deleteMany(),
            () => db.session.deleteMany(),
            () => db.teamCredentialResource.deleteMany(),
            () => db.managedMachine.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it('clears Review handover recipient and sealed note when either Account is erased', async () => {
        const ownerId = 'review-handover-owner';
        const recipientId = 'review-handover-recipient';
        const taskOwnerId = 'review-handover-task-owner';
        await createPlainAccount(taskOwnerId);
        await createPlainAccount(ownerId);
        await createPlainAccount(recipientId);
        const reviewId = crypto.randomUUID();
        await db.artifact.create({ data: {
            id: reviewId, accountId: ownerId, kind: 'review.v1', header: Buffer.from('{}'), body: Buffer.from('{}'),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            reviewMetadata: { create: {
                subjectKind: 'repository', sourceKind: 'direct', state: 'running', currentRoundOrdinal: 1,
                startedAt: new Date(), handoverRecipientAccountId: recipientId,
                handover: { roundOrdinal: 1, giverAccountId: ownerId, note: { t: 'plain', v: { message: 'keep private' } } },
                owningTask: { ownerAccountId: taskOwnerId, taskId: 'task-1' },
            } },
        } });

        await expect(deleteAccountForErasure({ accountId: recipientId })).resolves.toMatchObject({ status: 'deleted' });
        await expect(db.reviewMetadata.findUnique({ where: { artifactId: reviewId }, select: {
            handoverRecipientAccountId: true, handover: true, owningTask: true,
        } })).resolves.toEqual({ handoverRecipientAccountId: null, handover: null,
            owningTask: { ownerAccountId: taskOwnerId, taskId: 'task-1' } });

        await expect(deleteAccountForErasure({ accountId: taskOwnerId })).resolves.toMatchObject({ status: 'deleted' });
        await expect(db.reviewMetadata.findUnique({ where: { artifactId: reviewId }, select: { owningTask: true } }))
            .resolves.toEqual({ owningTask: null });

        await db.reviewMetadata.update({ where: { artifactId: reviewId }, data: {
            handoverRecipientAccountId: ownerId,
            handover: { roundOrdinal: 1, giverAccountId: ownerId, note: { t: 'plain', v: { message: 'erase owner' } } },
            owningTask: { ownerAccountId: ownerId, taskId: 'task-2' },
        } });
        await expect(deleteAccountForErasure({ accountId: ownerId })).resolves.toMatchObject({ status: 'deleted' });
        await expect(db.reviewMetadata.findUnique({ where: { artifactId: reviewId } })).resolves.toBeNull();
    });

    it("preserves Team billing work when erasure removes its sole owner", async () => {
        const accountId = "sole-team-billing-owner";
        const survivingOwnerId = "remaining-team-billing-owner";
        await createPlainAccount(accountId);
        await createPlainAccount(survivingOwnerId);
        const sole = await db.team.create({ data: { name: "Sole owner", paidSeats: 2 } });
        const shared = await db.team.create({ data: { name: "Shared owner", paidSeats: 3 } });
        await db.teamMembership.createMany({ data: [
            { teamId: sole.id, accountId, role: "owner" },
            { teamId: shared.id, accountId, role: "owner" },
            { teamId: shared.id, accountId: survivingOwnerId, role: "owner" },
        ] });
        await expect(deleteAccountForErasure({ accountId })).resolves.toEqual({ status: "deleted", unconfirmedExternalSteps: [] });
        await expect(db.account.findUnique({ where: { id: accountId } })).resolves.toBeNull();
        await expect(db.teamBillingCancellation.findMany({
            where: { teamId: { in: [sole.id, shared.id] }, completedAt: null },
            select: { teamId: true, immediate: true },
        })).resolves.toEqual([{ teamId: sole.id, immediate: true }]);
    });

    it("deletes a Team with its last membership, and keeps one that somebody can still recover or that holds its own files", async () => {
        const accountId = "last-team-member";
        const suspendedId = "suspended-team-member";
        await createPlainAccount(accountId);
        await createPlainAccount(suspendedId);
        const empty = await db.team.create({ data: { name: "Nobody left", paidSeats: 2 } });
        const recoverable = await db.team.create({ data: { name: "Suspended member left" } });
        const custody = await db.team.create({ data: { name: "Keeps a file" } });
        const cloud = await db.team.create({ data: { name: "Keeps a cloud computer preset" } });
        await db.teamMembership.createMany({ data: [
            ...[empty, recoverable, custody, cloud].map(team => ({ teamId: team.id, accountId, role: "owner" as const })),
            { teamId: recoverable.id, accountId: suspendedId, role: "member", status: "suspended" },
        ] });
        await db.teamInvitation.create({ data: { teamId: empty.id, tokenHash: Buffer.from("last-member-invite"), role: "member",
            historyAccess: "from_membership", createdByAccountId: accountId, expiresAt: new Date(Date.now() + 60_000) } });
        await db.artifact.create({ data: { id: crypto.randomUUID(), ownerTeamId: custody.id, teamEncryptionMode: "plain",
            kind: "markdown", header: Buffer.from("{}"), headerVersion: 1, body: Buffer.from("{}"), bodyVersion: 1,
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) } });
        // A cloud computer somebody still has to clean up needs its preset and the Team's credential.
        await db.managedMachinePreset.create({ data: { homeId: "home", teamId: cloud.id, name: "Build box" } });
        const source = (name: string, teamId: string, audience: Prisma.InputJsonValue[] = []) => db.projectSource.create({ data: {
            name, owner: { kind: "team", teamId }, attachments: [], createdByAccountId: accountId,
            audience: [{ principal: { kind: "team", teamId }, level: "view" }, ...audience] } });
        const sources = [await source("Goes with its Team", empty.id), await source("Somebody else reads it", empty.id,
            [{ principal: { kind: "account", accountId: suspendedId }, level: "view" }]), await source("Its Team stays", recoverable.id)];
        const paying = { planId: "erased-plan", startedMonth: "2026-01", recordedMonth: "2026-01" };
        await db.planSubscriberPeriod.createMany({ data: [
            { ...paying, subjectKind: "account", subjectId: accountId, endedMonth: "2026-02" },
            { ...paying, subjectKind: "account", subjectId: accountId },
            { ...paying, subjectKind: "team", subjectId: empty.id },
            { ...paying, subjectKind: "team", subjectId: recoverable.id },
        ] });

        await expect(deleteAccountForErasure({ accountId })).resolves.toEqual({ status: "deleted", unconfirmedExternalSteps: [] });

        await expect(db.team.findMany({ where: { id: { in: [empty.id, recoverable.id, custody.id, cloud.id] } }, select: { name: true }, orderBy: { name: "asc" } }))
            .resolves.toEqual([{ name: "Keeps a cloud computer preset" }, { name: "Keeps a file" }, { name: "Suspended member left" }]);
        await expect(db.teamInvitation.count({ where: { teamId: empty.id } })).resolves.toBe(0);
        // What they paid for stays as a number without the person or their Team, and ends with them.
        const month = new Date().toISOString().slice(0, 7);
        const periods = await db.planSubscriberPeriod.findMany({ where: { planId: "erased-plan" }, omit: { id: true },
            orderBy: [{ subjectKind: "asc" }, { endedMonth: "asc" }] });
        expect(periods.filter(({ subjectId }) => subjectId === null)).toMatchObject([
            { subjectKind: "account", endedMonth: "2026-02" }, { subjectKind: "account", endedMonth: month }, { subjectKind: "team", endedMonth: month }]);
        expect(periods.filter(({ subjectId }) => subjectId !== null)).toMatchObject([{ subjectId: recoverable.id, endedMonth: null }]);
        await expect(db.projectSource.findMany({ where: { id: { in: sources.map(({ id }) => id) } }, select: { name: true }, orderBy: { name: "asc" } }))
            .resolves.toEqual([{ name: "Its Team stays" }, { name: "Somebody else reads it" }]);
        await db.projectSource.deleteMany({ where: { id: { in: sources.map(({ id }) => id) } } });
        // Ending the paid plan doesn't depend on the Team's row.
        await expect(db.teamBillingCancellation.count({ where: { teamId: empty.id, completedAt: null } })).resolves.toBe(1);
        await db.artifact.deleteMany({ where: { ownerTeamId: custody.id } });
        await db.team.deleteMany({ where: { id: { in: [recoverable.id, custody.id, cloud.id] } } });
    });

    it('erases Account content and retries every live Polar subscription after a provider failure', async () => {
        const accountId = 'polar-erasure-owner';
        await createPlainAccount(accountId);
        const privateSession = await db.session.create({ data: { accountId, tag: 'polar-outage', metadata: '{}' } });
        const otherAccountId = 'polar-erasure-other';
        await createPlainAccount(otherAccountId);
        const otherSession = await db.session.create({ data: { accountId: otherAccountId, tag: 'foreign-polar', metadata: '{}' } });
        const vault = { productId: 'vault-product', tierId: 'vault_500gb', storageBytes: 500_000_000_000 } as const;
        const vaultReadback = (owner: string) => db.simpleCache.findUnique({
            where: { key: `billing.polar-backup-vault.v1:${owner}` },
        });
        await inTx(async tx => {
            await writeVerifiedAccountBackupVaultInTx(tx, accountId, vault);
            await writeVerifiedAccountBackupVaultInTx(tx, otherAccountId, vault);
        });
        process.env.POLAR_ACCESS_TOKEN = 'polar_oat_erasure_test';
        const subscriptions = [
            { id: 'plan-monthly', status: 'active', product_id: 'plan-product', recurring_interval: 'month', metadata: { reference_id: accountId } },
            { id: 'vault-monthly', status: 'active', product_id: 'vault-product', recurring_interval: 'month', metadata: { reference_id: accountId } },
        ];
        const revoked: string[] = [];
        let providerAvailable = false;
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname === '/v1/subscriptions/') return Response.json({ items: subscriptions,
                pagination: { total_count: subscriptions.length, max_page: 1 } });
            if (init?.method === 'DELETE' && url.pathname.startsWith('/v1/subscriptions/')) {
                if (!providerAvailable) return new Response('{}', { status: 503 });
                const id = url.pathname.split('/').at(-1)!;
                revoked.push(id);
                subscriptions.find(subscription => subscription.id === id)!.status = 'canceled';
                return new Response(null, { status: 204 });
            }
            throw new Error(`unexpected Polar request: ${url.pathname}`);
        });
        const result = await deleteAccountForErasure({ accountId });
        await expect(db.account.findUnique({ where: { id: accountId } })).resolves.toBeNull();
        await expect(db.session.findUnique({ where: { id: privateSession.id } })).resolves.toBeNull();
        expect(result).toEqual({ status: 'deleted', unconfirmedExternalSteps: ['billing'] });
        await expect(vaultReadback(accountId)).resolves.toBeNull();
        await expect(db.session.findUnique({ where: { id: otherSession.id } })).resolves.toMatchObject({ accountId: otherAccountId });
        const markerKey = `account-erasure.self.v1:${accountId}`;
        await expect(db.simpleCache.findUnique({ where: { key: markerKey } })).resolves.not.toBeNull();
        await finishPendingAccountErasures();
        expect(revoked).toEqual([]);
        await expect(db.simpleCache.findUnique({ where: { key: markerKey } })).resolves.not.toBeNull();
        providerAvailable = true;
        await finishPendingAccountErasures();
        await expect(db.simpleCache.findUnique({ where: { key: markerKey } })).resolves.toBeNull();
        expect(await deleteAccountForErasure({ accountId })).toEqual({ status: 'already-deleted' });
        expect(revoked.sort()).toEqual(['plan-monthly', 'vault-monthly']);
        expect(await vaultReadback(accountId)).toBeNull();
        expect(await vaultReadback(otherAccountId)).not.toBeNull();
    });

    it('answers a retirement failure with a typed retryable not-started result and leaves the Account untouched', async () => {
        const accountId = 'retire-failure-owner';
        await createPlainAccount(accountId);
        const before = await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { status: true, tokenEpoch: true } });
        const warn = vi.spyOn(logging, 'warn');
        await db.$executeRawUnsafe(`CREATE TRIGGER "erasure_retire_failure" BEFORE UPDATE ON "Account" BEGIN SELECT RAISE(ABORT, 'retire refused'); END`);
        try {
            expect(await deleteAccountForErasure({ accountId })).toEqual({ status: 'failed', code: 'account_erasure_not_started' });
        } finally {
            await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "erasure_retire_failure"`);
        }
        expect(await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { status: true, tokenEpoch: true } })).toEqual(before);
        expect(await db.simpleCache.count({ where: { key: { endsWith: accountId } } })).toBe(0);
        expect(warn).toHaveBeenCalledWith(expect.objectContaining({ module: 'account-erasure', reason: 'retire_failed' }), expect.any(String));
    });

    it('ends links and shares with the Account, also while a failed file deletion keeps the erasure pending', async () => {
        const accountId = 'pending-shares-owner';
        const viewerId = 'pending-shares-viewer';
        await createPlainAccount(accountId);
        await createPlainAccount(viewerId);
        const token = 'pending-shares-public-session';
        const lookupId = crypto.randomUUID();
        const digest = (value: string) => new Uint8Array(createHash('sha256').update(value, 'utf8').digest());
        const session = await db.session.create({ data: { accountId, tag: 'pending-shares', encryptionMode: 'plain',
            currentStorageState: 'hosted', metadata: JSON.stringify({ v: 1 }), metadataLayoutVersion: 1,
            ownerMetadata: JSON.stringify({ t: 'plain', v: { v: 1 } }) }, select: { id: true } });
        await db.publicSessionShare.create({ data: { sessionId: session.id, createdByUserId: accountId, tokenHash: digest(token) } });
        const artifact = await db.artifact.create({ data: { id: crypto.randomUUID(), accountId, headerVersion: 1, bodyVersion: 1,
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ title: 'Shared' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: 'shared text' })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) } });
        await db.artifactSignedInLink.create({ data: { artifactId: artifact.id, createdByUserId: accountId, tokenHash: digest(lookupId) } });
        await db.artifactGrant.create({ data: { artifactId: artifact.id, principalKind: 'account', accountId: viewerId,
            accessLevel: 'view', createdByAccountId: accountId } });
        const folder = await db.artifactSharedFolder.create({ data: { accountId: viewerId, name: 'Shared folder' } });
        const filed = await db.artifact.create({ data: { ...artifact, id: crypto.randomUUID(), sharedFolderId: folder.id,
            kind: encodeArtifactKindV1({ kind: 'prompt', kindHint: null }) } });
        await db.uploadedFile.createMany({ data: [
            { accountId, path: 'pending-shares-file' },
            { accountId, path: 'another-file' },
        ] });
        await db.account.update({ where: { id: accountId }, data: { name: 'Test name', settings: '{}' } });
        await db.accountEmail.create({ data: { accountId, address: 'test@example.test', normalizedEmail: 'test@example.test' } });
        await db.accountSignIn.create({ data: { accountId, kind: 'interactive' } });
        await db.accountPushToken.create({ data: { accountId, token: 'test-push-token' } });
        await db.usageReport.create({ data: { accountId, key: 'test', data: { tokens: { total: 0 }, cost: { total: 0 } } } });
        const foreign = await db.session.create({ data: { accountId: viewerId, tag: 'foreign', metadata: '{}' } });
        const foreignDocument = await db.artifact.create({ data: { ...artifact, id: crypto.randomUUID(), accountId: viewerId,
            bodyWrittenBy: accountId, revisions: { create: { bodyVersion: 0, body: artifact.body, bodyWrittenBy: accountId } } } });
        const otherDesign = await db.artifact.create({ data: {
            ...artifact, id: crypto.randomUUID(), accountId: viewerId,
            kind: encodeArtifactKindV1({ kind: 'other', kindHint: DESIGN_WORK_ARTIFACT_KIND_V1 }),
        } });
        const endingTeam = await db.team.create({ data: { name: 'Ending Design readers' } });
        const survivingTeam = await db.team.create({ data: { name: 'Surviving Design readers' } });
        await db.teamMembership.createMany({ data: [
            { teamId: endingTeam.id, accountId, role: 'owner' },
            { teamId: survivingTeam.id, accountId: viewerId, role: 'owner' },
        ] });
        const endingGroup = await db.teamGroup.create({
            data: { teamId: endingTeam.id, name: storedPlainPrivateLabel('Ending Group') },
        });
        const retainedScope = { requesterAccountId: viewerId, sessionId: foreign.id,
            principals: [{ kind: 'account', accountId: viewerId }, { kind: 'team', teamId: survivingTeam.id }] };
        await db.artifactDesignBuild.createMany({ data: [
            { number: 1, audienceApproval: { requesterAccountId: accountId, sessionId: session.id, principals: [] } },
            { number: 2, audienceApproval: { ...retainedScope,
                principals: [...retainedScope.principals, { kind: 'account', accountId },
                    { kind: 'team', teamId: endingTeam.id }, { kind: 'group', teamId: endingTeam.id, groupId: endingGroup.id }] } },
        ].map(build => ({ ...build, artifactId: otherDesign.id, requestId: crypto.randomUUID(),
            manifest: artifact.body, blobIds: [], storedSizeBytes: BigInt(artifact.body.byteLength),
        })) });
        await withAuthenticatedTestApp(app => { publicShareRoutes(app); }, async app => {
            const readAsOthers = async () => ({
                publicSession: (await app.inject({ method: 'GET', url: `/v1/public-share/${token}`,
                    headers: buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) })).statusCode,
                signedInLink: await prepareArtifactSignedInLinkJoin({ actorAccountId: viewerId, lookupId }) !== null,
                grant: await inTx(tx => resolveArtifactAccessInTx(tx, { actorAccountId: viewerId, artifactId: artifact.id })) !== null,
                folder: await inTx(tx => resolveArtifactAccessInTx(tx, { actorAccountId: viewerId, artifactId: filed.id })) !== null,
            });
            expect(await readAsOthers()).toEqual({ publicSession: 200, signedInLink: true, grant: true, folder: true });
            let storageAvailable = false;
            const removeFile = vi.spyOn(blobFiles, 'deletePublicFile').mockImplementation(async path => {
                if (!storageAvailable && path === 'pending-shares-file') throw new Error('Storage unavailable');
            });
            expect(await deleteAccountForErasure({ accountId })).toEqual({ status: 'disabled_pending_completion' });
            expect(await db.artifact.count({ where: { accountId } })).toBe(0);
            expect(await db.session.count({ where: { accountId } })).toBe(0);
            expect(await db.usageReport.count({ where: { accountId } })).toBe(0);
            expect(await db.uploadedFile.findMany({ where: { accountId }, select: { path: true } }))
                .toEqual([{ path: 'pending-shares-file' }]);
            expect(await db.account.findUnique({ where: { id: accountId } }))
                .toMatchObject({ status: 'disabled', name: null, settings: null });
            expect(await db.artifact.findUnique({ where: { id: foreignDocument.id },
                select: { bodyWrittenBy: true, updatedAt: true, revisions: { select: { bodyWrittenBy: true } } },
            })).toEqual({ bodyWrittenBy: null, updatedAt: foreignDocument.updatedAt, revisions: [{ bodyWrittenBy: null }] });
            expect(await db.team.findUnique({ where: { id: endingTeam.id } })).toBeNull();
            expect(await db.teamGroup.findUnique({ where: { id: endingGroup.id } })).toBeNull();
            expect(await db.artifactDesignBuild.findMany({ where: { artifactId: otherDesign.id },
                orderBy: { number: 'asc' }, select: { number: true, audienceApproval: true },
            })).toEqual([{ number: 1, audienceApproval: null }, { number: 2, audienceApproval: retainedScope }]);
            expect(await db.accountEmail.count({ where: { accountId } })).toBe(0);
            expect(await db.accountSignIn.count({ where: { accountId } })).toBe(0);
            expect(await db.accountPushToken.count({ where: { accountId } })).toBe(0);
            expect(await readAsOthers()).toEqual({ publicSession: 404, signedInLink: false, grant: false, folder: false });

            removeFile.mockClear();
            expect(await deleteAccountForErasure({ accountId })).toEqual({ status: 'disabled_pending_completion' });
            expect(removeFile.mock.calls).toEqual([['pending-shares-file']]);
            storageAvailable = true;
            await finishPendingAccountErasures();
            await finishPendingAccountErasures();
            expect(await db.account.findUnique({ where: { id: accountId } })).toBeNull();
            expect(await db.uploadedFile.count({ where: { accountId } })).toBe(0);
            expect(await db.session.findUnique({ where: { id: foreign.id } })).toMatchObject({ accountId: viewerId });
        });
    });

    it('keeps a retired Account whole and pending when the purge transaction fails, then completes it on resume', async () => {
        const accountId = 'purge-failure-owner';
        await createPlainAccount(accountId);
        const session = await db.session.create({ data: { accountId, tag: 'purge-failure', metadata: '{}' }, select: { id: true } });
        // A real database refusal inside the purge transaction, after retirement committed.
        await db.$executeRawUnsafe(`CREATE TRIGGER "erasure_purge_failure" BEFORE DELETE ON "Session" BEGIN SELECT RAISE(ABORT, 'purge refused'); END`);
        try {
            expect(await deleteAccountForErasure({ accountId })).toEqual({ status: 'disabled_pending_completion' });
            expect(await db.account.findUnique({ where: { id: accountId }, select: { status: true } })).toEqual({ status: 'disabled' });
            expect(await db.session.findUnique({ where: { id: session.id }, select: { id: true } })).toEqual({ id: session.id });
        } finally {
            await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "erasure_purge_failure"`);
        }
        await finishPendingAccountErasures();
        expect(await db.account.findUnique({ where: { id: accountId } })).toBeNull();
        expect(await db.session.findUnique({ where: { id: session.id } })).toBeNull();
    });

    it('retries Polar cancellation after the admitted Home-admin erasure purges the Account', async () => {
        const accountId = 'polar-admin-erasure-target';
        const administratorId = 'polar-admin-erasure-owner';
        await createPlainAccount(accountId);
        await createPlainAccount(administratorId);
        await db.account.update({ where: { id: administratorId }, data: { homeRole: 'owner' } });
        const machine = await db.machine.create({ data: { id: 'erased-account-machine', accountId, metadata: '{}' } });
        await db.homeAdministrationEvent.createMany({ data: [
            { actorKind: 'account', actorAccountId: accountId, action: 'account.role.set',
                targetKind: 'account', targetId: administratorId, summary: { from: 'member', to: 'owner' } },
            { actorKind: 'account', actorAccountId: administratorId, action: 'account.status.set',
                targetKind: 'account', targetId: accountId, summary: { from: 'active', to: 'disabled' } },
            { actorKind: 'managed_controller', action: 'machine.infrastructure_action',
                targetKind: 'machine', targetId: machine.id, summary: { operation: 'create' } },
            { actorKind: 'account', actorAccountId: administratorId, action: 'home.settings.set',
                targetKind: 'setting', targetId: 'unrelated-setting', summary: { secret: true, key: 'unrelated-setting', from: 'unset', to: 'set' } },
        ] });
        process.env.POLAR_ACCESS_TOKEN = 'polar_oat_erasure_test';
        const subscriptions = [{ id: 'admin-plan', status: 'active', product_id: 'plan-product',
            recurring_interval: 'month', metadata: { reference_id: accountId } }];
        let revokeAttempts = 0;
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname === '/v1/subscriptions/') return Response.json({ items: subscriptions,
                pagination: { total_count: subscriptions.length, max_page: 1 } });
            if (init?.method === 'DELETE' && url.pathname === '/v1/subscriptions/admin-plan') {
                revokeAttempts++;
                if (revokeAttempts === 1) return new Response('{}', { status: 503 });
                subscriptions[0]!.status = 'canceled';
                return new Response(null, { status: 204 });
            }
            throw new Error(`unexpected Polar request: ${url.pathname}`);
        });

        expect(await deleteAccountForErasure({ accountId,
            actor: { kind: 'home_administration', actorAccountId: administratorId },
        })).toEqual({ status: 'deleted', unconfirmedExternalSteps: ['billing'] });
        expect(await db.account.findUnique({ where: { id: accountId } })).toBeNull();
        expect(revokeAttempts).toBe(1);

        await finishPendingAccountErasures();
        expect(revokeAttempts).toBe(2);
        expect(await db.account.findUnique({ where: { id: accountId } })).toBeNull();
        expect(await db.homeAdministrationEvent.count({ where: { OR: [
            { actorAccountId: accountId },
            { targetKind: 'account', targetId: accountId },
            { targetKind: 'machine', targetId: machine.id },
        ] } })).toBe(0);
        expect(await db.homeAdministrationEvent.count({ where: {
            actorAccountId: administratorId, targetKind: 'setting', targetId: 'unrelated-setting',
        } })).toBe(1);
    });

    it.each([
        ['custodian', 'prepared'], ['custodian', 'confirmed'], ['custodian', 'unknown'],
        ['custodian', 'submitted'], ['custodian', 'corrupt'],
        ['session_owner', 'prepared'], ['session_owner', 'confirmed'], ['session_owner', 'submitted'],
    ] as const)(
        'honors %s erasure with native %s evidence before retirement or blob IO', async (subject, installation) => {
            const { deleteAccountForErasure } = await import('./accountDataErase');
            const f = await createNativeSessionTeamCredentialFixture();
            if (subject === 'custodian') await db.teamMembership.update({ where: { id: f.membership.id }, data: { role: 'owner' } });
            const accountId = subject === 'custodian' ? f.custodian.id : f.creator.id;
            const blobPath = `native-erasure-${crypto.randomUUID()}.png`;
            await db.uploadedFile.create({ data: { accountId, path: blobPath } });
            // Object storage is the genuine outward boundary. All native
            // acceptance, lifecycle fences and Account erasure stay real.
            const deleteBlob = vi.spyOn(blobFiles, 'deletePublicFile').mockResolvedValue(undefined);
            await expect(inTx(tx => writeSessionTeamCredentialBindingsInTx(tx, {
                sessionId: f.session.id, accountId: f.creator.id, intents: [f.intent], authentication: TEST_AUTHENTICATION,
            }))).resolves.toEqual({ ok: true });
            const prepared = await inTx(tx => stampSessionTeamCredentialNativeDeliveryInTx(tx, {
                sessionId: f.session.id, accountId: f.creator.id, response: f.sourceResponse, authentication: TEST_AUTHENTICATION,
            }));
            if (!prepared.ok) throw new Error('Expected prepared native delivery');
            const complete = async (operation: 'install' | 'release') => {
                const input = {
                    sessionId: f.session.id, accountId: f.creator.id, bindingKey: prepared.binding.safeFacet.bindingKey,
                    expectedResourceRevision: f.credential.revision, expectedSourceRevision: f.nativeSource.sourceRevision,
                    expectedProviderTicket: f.nativeSource.providerTicket, operation,
                    requestId: crypto.randomUUID(),
                    outcome: operation === 'install' && installation === 'unknown' ? 'unknown' : 'confirmed', authentication: TEST_AUTHENTICATION,
                } as const;
                await expect(inTx(tx => submitSessionTeamCredentialNativeDeliveryInTx(tx, input)))
                    .resolves.toEqual({ ok: true, submitted: true });
                const cohort = await inTx(tx => readQualifiedSessionTeamCredentialNativeDeliveriesForManagedMachineInTx(tx, {
                    accountId: input.accountId, request: { ...input, managedId: prepared.binding.managedId },
                    authentication: input.authentication,
                }));
                if (!cohort.ok) throw new Error('Expected qualified submitted native cohort');
                const completion = { ...input, appliedPolicy: {
                    ownedBindingKeys: cohort.ownedBindings.map(row => row.safeFacet.bindingKey),
                    desiredBindingKeys: cohort.desiredBindings.map(row => row.safeFacet.bindingKey),
                } };
                return inTx(tx => completeSessionTeamCredentialNativeDeliveryInTx(tx, completion));
            };
            if (installation === 'confirmed' || installation === 'unknown') {
                await expect(complete('install')).resolves.toEqual({ ok: true });
            } else if (installation === 'submitted') {
                await expect(inTx(tx => submitSessionTeamCredentialNativeDeliveryInTx(tx, {
                    sessionId: f.session.id, accountId: f.creator.id, bindingKey: prepared.binding.safeFacet.bindingKey,
                    expectedResourceRevision: f.credential.revision, expectedSourceRevision: f.nativeSource.sourceRevision,
                    expectedProviderTicket: f.nativeSource.providerTicket, requestId: crypto.randomUUID(),
                    operation: 'install', authentication: TEST_AUTHENTICATION,
                }))).resolves.toEqual({ ok: true, submitted: true });
            } else if (installation === 'corrupt') {
                await db.sessionTeamCredentialBinding.updateMany({ where: { sessionId: f.session.id }, data: { nativeDeliveryJson: '{' } });
            }
            const dependencies = await inTx(tx => readManagedResourceDependenciesInTx(tx, {
                kind: 'account', accountId,
            }));
            const managedResourceDispositions = dependencies.map(dependency => ({
                managedId: dependency.managedId, expectedIntentRevision: dependency.intentRevision,
                expectedAllocation: dependency.allocation,
                ...('provider' in dependency ? { expectedResource: dependency.resource,
                    expectedNativeOperationRef: dependency.nativeOperationRef, expectedRecovery: dependency.recovery } : {}),
                responsibility: 'manual' as const,
            }));
            const erase = () => deleteAccountForErasure({ accountId, managedResourceDispositions });
            const assertErased = async () => {
                expect(deleteBlob).toHaveBeenCalledWith(blobPath);
                expect(await db.account.findUnique({ where: { id: accountId } })).toBeNull();
                expect(await db.sessionTeamCredentialBinding.findMany({ where: { sessionId: f.session.id } })).toEqual([]);
                if (subject === 'custodian') {
                    expect(await db.teamCredentialResource.findUnique({ where: { id: f.credential.id } })).toBeNull();
                    expect(await db.managedMachine.findUnique({ where: { id: f.row.id } })).toBeNull();
                    expect(await db.session.findUnique({ where: { id: f.session.id } })).not.toBeNull();
                } else {
                    expect(await db.teamCredentialResource.findUnique({ where: { id: f.credential.id } })).not.toBeNull();
                    expect(await db.managedMachine.findUnique({ where: { id: f.row.id } })).not.toBeNull();
                    expect(await db.session.findUnique({ where: { id: f.session.id } })).toBeNull();
                }
            };
            await expect(erase()).resolves.toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
            await assertErased();
        },
    );

    it.each(['brokered', 'direct'] as const)('allows custodian erasure with only another Account %s binding', async deliveryMode => {
        const { deleteAccountForErasure } = await import('./accountDataErase');
        const f = await createPlannedSessionTeamCredentialFixture('personal_allowed');
        await db.teamMembership.update({ where: { id: f.creatorMembership.id }, data: { role: 'owner' } });
        await db.teamCredentialResource.update({ where: { id: f.resource.id }, data: { disclosureCeiling: 'direct_allowed' } });
        await db.teamCredentialMemberGrant.updateMany({ where: { resourceId: f.resource.id }, data: { deliveryMode } });
        const session = await db.session.create({ data: { accountId: f.creator.id, tag: crypto.randomUUID(), metadata: '{}' } });
        await expect(inTx(tx => writeSessionTeamCredentialBindingsInTx(tx, {
            sessionId: session.id, accountId: f.creator.id, authentication: TEST_AUTHENTICATION,
            intents: [{ v: 1, slot: { kind: 'provider_model' }, resourceId: f.resource.id,
                expectedResourceRevision: f.resource.revision, deliveryMode }],
        }))).resolves.toEqual({ ok: true });
        await expect(deleteAccountForErasure({ accountId: f.custodian.id })).resolves.toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(await db.account.findUnique({ where: { id: f.custodian.id } })).toBeNull();
        expect(await db.session.findUnique({ where: { id: session.id } })).not.toBeNull();
        expect(await db.sessionTeamCredentialBinding.findMany({ where: { sessionId: session.id } })).toEqual([]);
    });

    it("does not recreate hosted metering after an Account is erased during reserved work", async () => {
        const accountId = "erase-with-reserved-hosted-work";
        await createPlainAccount(accountId);
        const key = { ownerKind: "account", ownerId: accountId, metric: "analytics_events", period: "2026-12" } as const;
        await expect(inTx(tx => reserveHostedUsageBucketInTx(tx, { ...key, delta: 3, limit: 10 })))
            .resolves.toMatchObject({ ok: true, bucket: { reserved: 3, settled: 0 } });
        await expect(deleteAccountForErasure({ accountId })).resolves.toEqual({ status: "deleted", unconfirmedExternalSteps: [] });
        const count = () => db.hostedUsageBucket.count({ where: { ownerId: accountId, ownerKind: "account" } });
        expect(await count()).toBe(0);
        await inTx(tx => settleHostedUsageBucketInTx(tx, { ...key, reservedDelta: 3, settledDelta: 2 }));
        expect(await count()).toBe(0);
    });

    it("erases the Contributor record bound to the deleted Account", async () => {
        const accountId = "erase-with-contributor-pass";
        await createPlainAccount(accountId);
        const attached = await db.contributorRecord.create({ data: { accountId, githubLogin: "fixture-login" } });
        const detached = await db.contributorRecord.create({ data: {} });

        await expect(deleteAccountForErasure({ accountId })).resolves.toEqual({ status: "deleted", unconfirmedExternalSteps: [] });
        await expect(db.contributorRecord.findUnique({ where: { number: attached.number } })).resolves.toBeNull();
        await expect(db.contributorRecord.findUnique({ where: { number: detached.number } })).resolves.toEqual(detached);
    });

    it("removes a delivered retention notice when its Account is erased", async () => {
        const accountId = "erase-with-retention-notice";
        await createPlainAccount(accountId);
        await recordDeliveredSessionRetentionNotice({
            mode: "delete_inactive", startsAt: Date.now() - 86_400_000, noticeDays: 30, retentionDays: 60,
        }, accountId, new Date());
        const key = `retention.session-notice.v1:${accountId}`;
        expect(await db.simpleCache.findUnique({ where: { key } })).not.toBeNull();
        expect(await deleteAccountForErasure({ accountId })).toEqual({ status: "deleted", unconfirmedExternalSteps: [] });
        expect(await db.simpleCache.findUnique({ where: { key } })).toBeNull();
    });

    it("reports account-not-found through the real Account-first erasure fence", async () => {
        const { erasePluginAccountDataInTx } = await import("./accountDataErase");

        await expect(inTx(async (tx) => await erasePluginAccountDataInTx({
            tx,
            accountId: "missing-plugin-data-account",
            pluginId: PLUGIN_ID,
        }))).resolves.toEqual({ status: "account-not-found" });
    });

    it('wakes every foreign Machine recipient after Account erasure, including Team and Group access', async () => {
        const { deleteAccountForErasure } = await import('./accountDataErase');
        const custodianId = 'z-erased-custodian';
        const recipientIds = ['a-direct-recipient', 'b-team-recipient', 'c-group-recipient'];
        const outsiderId = 'unrelated-custodian';
        for (const id of [custodianId, ...recipientIds, outsiderId]) await createPlainAccount(id);
        const machine = await db.machine.create({ data: {
            id: 'erased-shared-machine', accountId: custodianId, installationId: 'erased-installation',
            metadata: encodePlainMachineStoredContent({ host: 'shared', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
        } });
        const team = await db.team.create({ data: { name: 'Erasure recipients' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: recipientIds[0]!, role: 'owner' },
            { teamId: team.id, accountId: recipientIds[1]!, role: 'member' },
        ] });
        const groupMember = await db.teamMembership.create({ data: {
            teamId: team.id, accountId: recipientIds[2]!, role: 'member',
        } });
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel('Group') } });
        await db.teamGroupMembership.create({ data: {
            teamId: team.id, teamGroupId: group.id, teamMembershipId: groupMember.id, nativeContribution: true,
        } });
        // Group access uses a separate Team so the third recipient cannot inherit the Team grant.
        const grantedTeam = await db.team.create({ data: { name: 'Team grant' } });
        await db.teamMembership.create({ data: {
            teamId: grantedTeam.id, accountId: recipientIds[1]!, role: 'owner',
        } });
        await db.machineGrant.create({ data: { principalKind: 'account',
            machineId: machine.id, accountId: recipientIds[0]!, accessLevel: 'view', createdByAccountId: custodianId,
        } });
        await db.machineGrant.create({ data: { principalKind: 'team',
            machineId: machine.id, teamId: grantedTeam.id, accessLevel: 'view', createdByAccountId: custodianId,
        } });
        await db.machineGrant.create({ data: { principalKind: 'group',
            machineId: machine.id, teamGroupId: group.id, accessLevel: 'view', createdByAccountId: custodianId,
        } });
        await db.machine.createMany({ data: Array.from({ length: 100 }, (_, index) => ({
            id: `unrelated-machine-${index}`, accountId: outsiderId, metadata: '{}',
        })) });
        const admission = (actorAccountId: string) => inTx(tx => resolveMachineAdmissionInTx(tx, {
            actorAccountId, machineId: machine.id,
        }));
        for (const accountId of recipientIds) expect(await admission(accountId)).toMatchObject({ kind: 'admitted', role: 'use' });
        const emit = vi.spyOn(eventRouter, 'emitUpdate'); // Observe the real publisher; no domain logic is replaced.
        expect(await deleteAccountForErasure({ accountId: custodianId })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(await db.machine.findUnique({ where: { id: machine.id } })).toBeNull();
        expect(await db.machineGrant.count({ where: { principalKind: 'account', machineId: machine.id } })).toBe(0);
        expect(await db.machineGrant.count({ where: { principalKind: 'team', machineId: machine.id } })).toBe(0);
        expect(await db.machineGrant.count({ where: { principalKind: 'group', machineId: machine.id } })).toBe(0);
        for (const accountId of recipientIds) expect(await admission(accountId)).toEqual({ kind: 'denied', code: 'access_denied' });
        expect(await db.machine.count({ where: { accountId: outsiderId } })).toBe(100);
        expect(await db.accountChange.findMany({ where: { kind: 'machineRecipientAccess' },
            orderBy: { accountId: 'asc' }, select: { accountId: true, entityId: true } }))
            .toEqual(recipientIds.map(accountId => ({ accountId, entityId: machine.id })));
        const machineWakes = () => emit.mock.calls.map(([update]) => update).filter(update =>
            update.payload.body.t === 'account-change' && update.payload.body.changeKinds?.includes('machineRecipientAccess'));
        expect(machineWakes().map(update => update.userId).sort()).toEqual(recipientIds);
        for (const wake of machineWakes()) expect(wake.payload.body).toMatchObject({ entityIds: expect.arrayContaining([machine.id]) });
        emit.mockClear();
        expect(await deleteAccountForErasure({ accountId: custodianId })).toEqual({ status: 'already-deleted' });
        expect(machineWakes()).toEqual([]);
        await db.team.deleteMany({ where: { id: { in: [team.id, grantedTeam.id] } } });
    });

    it('reads erased resource audiences and socket bindings as sets and keeps a foreign Machine binding', async () => {
        const { deleteAccountForErasure } = await import('./accountDataErase');
        const [target, requester] = ['batch-binding-target', 'batch-binding-requester'];
        await createPlainAccount(target);
        await createPlainAccount(requester);
        const session = await db.session.create({ data: {
            accountId: requester, tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'plain',
        } });
        const machineIds = Array.from({ length: 8 }, () => crypto.randomUUID());
        const retained = crypto.randomUUID();
        await db.machine.createMany({ data: [...machineIds, retained].map(id => ({
            id, accountId: id === retained ? requester : target, metadata: '{}',
        })) });
        await db.accessKey.createMany({ data: [...machineIds, retained].map(machineId => ({
            machineId, accountId: requester, sessionId: session.id, data: 'fixture',
        })) });
        // More Discussions than the erasure has steps: each step reads the audience as one set.
        const discussionIds = Array.from({ length: 24 }, () => crypto.randomUUID());
        await db.discussion.createMany({ data: discussionIds.map(id => ({
            id, ownerAccountId: target, createdByAccountId: target, creationLocalId: id,
            encryptionMode: 'plain', dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            titleContent: { t: 'plain', v: { v: 1, title: 'Erasure audience' } }, lastMessageAt: new Date(),
            creationEqualityEvidenceV1: { kind: 'plainDigest', digest: 'A'.repeat(43) },
        })) });

        const disconnect = vi.spyOn(eventRouter, 'disconnectMachineAndSessionSockets');
        const original = db.$transaction;
        const reads: string[] = [];
        let machineAudienceReads = 0;
        let discussionAudienceReads = 0;
        db.$transaction = new Proxy(original, { apply(fn, receiver, args) {
            const [callback, options] = args;
            if (typeof callback !== 'function') return Reflect.apply(fn, receiver, args);
            return Reflect.apply(fn, receiver, [(tx: Tx) => {
                const observed = observePrismaReads(tx, ['accessKey']);
                const traced = new Proxy(observed.tx, { get(target, property, receiver) {
                    const value = Reflect.get(target, property, receiver);
                    if (property === '$queryRawUnsafe') {
                        return (...args: unknown[]) => {
                            if (typeof args[0] === 'string' && args[0].includes('FROM selected s LEFT JOIN audience')) {
                                machineAudienceReads += 1;
                            }
                            return Reflect.apply(value, target, args);
                        };
                    }
                    if (property !== 'discussion') return value;
                    return new Proxy(tx.discussion, { get(delegate, method, receiver) {
                        const query = Reflect.get(delegate, method, receiver);
                        if (method !== 'findMany') return query;
                        return (args: Prisma.DiscussionFindManyArgs) => {
                            if (args.select?.grants && args.select?.ownerAccount) discussionAudienceReads += 1;
                            return Reflect.apply(query, delegate, [args]);
                        };
                    } });
                } });
                return Promise.resolve(callback(traced)).finally(() => reads.push(...observed.reads));
            }, options]);
        } });
        try {
            expect(await deleteAccountForErasure({ accountId: target })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
            expect(await db.accessKey.findMany({ where: { sessionId: session.id }, select: { machineId: true } }))
                .toEqual([{ machineId: retained }]);
            expect(await db.discussion.count({ where: { id: { in: discussionIds } } })).toBe(0);
            const disconnected = new Map(disconnect.mock.calls.map(([input]) => [input.machineId, input.sessionBindings]));
            expect(disconnected).toEqual(new Map(machineIds.map(id => [id, [
                { accountId: requester, sessionId: session.id },
            ]])));
            expect({
                socketBindingReads: reads.filter(read => read === 'accessKey.findMany').length,
                machineAudienceUsesSetReads: machineAudienceReads > 0 && machineAudienceReads < machineIds.length,
                discussionAudienceUsesSetReads: discussionAudienceReads > 0 && discussionAudienceReads < discussionIds.length,
            }).toEqual({ socketBindingReads: 1, machineAudienceUsesSetReads: true, discussionAudienceUsesSetReads: true });
        } finally {
            db.$transaction = original;
            disconnect.mockRestore();
        }
    });

    it('publishes authored Machine-grant withdrawal before the erased grant creator cascades away', async () => {
        const { deleteAccountForErasure } = await import('./accountDataErase');
        for (const id of ['grant-custodian', 'grant-creator', 'grant-recipient']) await createPlainAccount(id);
        const machine = await db.machine.create({ data: {
            id: 'retained-foreign-machine', accountId: 'grant-custodian', metadata: '{}',
        } });
        await db.machineGrant.createMany({ data: [
            { principalKind: 'account', machineId: machine.id, accountId: 'grant-creator', accessLevel: 'admin', createdByAccountId: 'grant-custodian' },
            { principalKind: 'account', machineId: machine.id, accountId: 'grant-recipient', accessLevel: 'view', createdByAccountId: 'grant-creator' },
        ] });
        expect(await deleteAccountForErasure({ accountId: 'grant-creator' })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(await db.machine.findUnique({ where: { id: machine.id } })).not.toBeNull();
        expect(await db.machineGrant.count({ where: { principalKind: 'account', machineId: machine.id } })).toBe(0);
        expect(await db.accountChange.findMany({ where: { kind: 'machineRecipientAccess', entityId: machine.id },
            select: { accountId: true }, orderBy: { accountId: 'asc' } }))
            .toEqual([{ accountId: 'grant-custodian' }, { accountId: 'grant-recipient' }]);
    });

    it('erases a non-owner Session admin who authored Team and Group grants and keeps those grants under the Session owner', async () => {
        const { deleteAccountForErasure } = await import('./accountDataErase');
        const [ownerId, adminId, recipientId] = ['session-grant-owner', 'session-grant-admin', 'session-grant-recipient'];
        for (const id of [ownerId, adminId, recipientId]) await createPlainAccount(id);
        const session = await db.session.create({ data: { accountId: ownerId, tag: crypto.randomUUID(), metadata: '{}' } });
        const team = await db.team.create({ data: { name: 'Admin-authored Session grant' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: ownerId, role: 'owner' } });
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: 'Authored' } });
        const effectiveAt = new Date();
        await db.sessionGrant.createMany({ data: [
            { principalKind: 'account', sessionId: session.id, accountId: adminId, accessLevel: 'admin', createdByAccountId: ownerId },
            { principalKind: 'account', sessionId: session.id, accountId: recipientId, accessLevel: 'view', createdByAccountId: adminId },
            { principalKind: 'team', sessionId: session.id, teamId: team.id, accessLevel: 'view', createdByAccountId: adminId, effectiveAt },
            { principalKind: 'group', sessionId: session.id, teamGroupId: group.id, accessLevel: 'edit', createdByAccountId: adminId, effectiveAt },
        ] });

        expect(await deleteAccountForErasure({ accountId: adminId })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });

        expect(await db.account.findUnique({ where: { id: adminId } })).toBeNull();
        // Every retained authored grant, whatever its principal, moves to the Session owner.
        expect(await db.sessionGrant.findMany({ where: { sessionId: session.id },
            select: { principalKind: true, accountId: true, teamId: true, teamGroupId: true, accessLevel: true, createdByAccountId: true },
            orderBy: { principalKind: 'asc' } })).toEqual([
            { principalKind: 'account', accountId: recipientId, teamId: null, teamGroupId: null, accessLevel: 'view', createdByAccountId: ownerId },
            { principalKind: 'group', accountId: null, teamId: null, teamGroupId: group.id, accessLevel: 'edit', createdByAccountId: ownerId },
            { principalKind: 'team', accountId: null, teamId: team.id, teamGroupId: null, accessLevel: 'view', createdByAccountId: ownerId },
        ]);
        await db.team.deleteMany({ where: { id: team.id } });
    });

    it('erases owned archived Discussion bytes privately and preserves foreign bytes when a recipient is erased', async () => {
        const { deleteAccountForErasure } = await import('./accountDataErase');
        await createPlainAccount('attachment-owner');
        await createPlainAccount('attachment-recipient');
        const discussion = await db.discussion.create({ data: { ownerAccountId: 'attachment-owner', createdByAccountId: 'attachment-owner',
            creationLocalId: 'erasure-discussion', encryptionMode: 'plain', dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            titleContent: { t: 'plain', v: { v: 1, title: 'Archived' } }, lastMessageAt: new Date(), archivedAt: new Date(),
            creationEqualityEvidenceV1: { kind: 'plainDigest', digest: 'A'.repeat(43) },
            messages: { create: { localId: 'erasure-message', seq: 1, authorAccountId: 'attachment-owner',
                content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'File' }] } },
                requestEqualityEvidenceV1: { kind: 'plainDigest', digest: 'B'.repeat(43) } } },
            grants: { create: { principalKind: 'account', accountId: 'attachment-recipient', accessLevel: 'view', createdByAccountId: 'attachment-owner' } },
        }, include: { messages: true } });
        await db.discussionParticipant.create({ data: { discussionId: discussion.id, participantSlotId: 'owned-model',
            modelLaunch: { prompt: 'Private model request' }, createdByAccountId: 'attachment-owner' } });
        const blobId = 'a70dc166-a682-42cf-a1bf-09cc07dadcaa';
        const storageKey = `discussions/${blobId}/retained`;
        await db.discussionAttachment.create({ data: { blobId, messageId: discussion.messages[0]!.id,
            storageKey, encryptionMode: 'plain', storedSizeBytes: 7n } });
        const rejectedKey = `discussions/${blobId}/rejected`;
        await db.uploadedFile.create({ data: { accountId: 'attachment-owner', path: rejectedKey,
            reuseKey: 'discussion-attachment-rejected-v1:retained' } });
        const stagedKey = `discussions/${blobId}/staged`;
        await db.uploadedFile.create({ data: { accountId: 'attachment-owner', path: stagedKey,
            reuseKey: `discussion-attachment-conversion-v1:${blobId}:e2ee:35` } });
        const removePrivate = vi.spyOn(blobFiles, 'deletePrivateFile').mockResolvedValue(undefined);
        const removePublic = vi.spyOn(blobFiles, 'deletePublicFile').mockResolvedValue(undefined);
        expect(await deleteAccountForErasure({ accountId: 'attachment-recipient' })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(removePrivate).not.toHaveBeenCalled();
        expect(await db.discussionAttachment.count()).toBe(1);
        const writingKey = `discussions/${blobId}/writing`;
        await db.uploadedFile.create({ data: { accountId: 'attachment-owner',
            path: writingKey, reuseKey: `discussion-attachment-writing-v1:${blobId}` } });
        removePrivate.mockImplementation(async key => {
            if (key === storageKey) throw new Error('Private storage unavailable');
        });
        expect(await deleteAccountForErasure({ accountId: 'attachment-owner' })).toMatchObject({ status: 'disabled_pending_completion' });
        expect(await db.discussionAttachment.findMany({ select: { storageKey: true } })).toEqual([{ storageKey }]);
        expect(await db.uploadedFile.count({ where: { accountId: 'attachment-owner' } })).toBe(0);
        expect(await db.discussion.findUnique({ where: { id: discussion.id }, select: { titleContent: true } }))
            .toEqual({ titleContent: null });
        expect(await db.discussionMessage.findUnique({ where: { id: discussion.messages[0]!.id }, select: { content: true } }))
            .toEqual({ content: null });
        expect(await db.discussionParticipant.count({ where: { discussionId: discussion.id } })).toBe(0);
        removePrivate.mockResolvedValue(undefined);
        expect(await deleteAccountForErasure({ accountId: 'attachment-owner' })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(removePrivate).toHaveBeenCalledWith(storageKey);
        expect(removePrivate).toHaveBeenCalledWith(rejectedKey);
        expect(removePrivate).toHaveBeenCalledWith(stagedKey);
        expect(removePrivate).toHaveBeenCalledWith(writingKey);
        expect(removePublic).not.toHaveBeenCalled();
    });

    it('requests Backup Vault erasure once after retirement commits, then again at final deletion', async () => {
        const accountId = crypto.randomUUID();
        await createPlainAccount(accountId);
        await markBackupVaultAttached(accountId);
        await db.uploadedFile.create({ data: { accountId, path: 'pending-vault-file' } });
        await db.session.create({ data: { accountId, tag: 'pending-vault-session', metadata: '{}', encryptionMode: 'plain' } });
        vi.stubEnv('HAPPIER_BACKUP_VAULT__B2', JSON.stringify({
            v: 1, endpoint: 'https://s3.us-east-005.backblazeb2.com', region: 'us-east-005', bucket: 'test-vault',
            bucketId: 'test-bucket', applicationKeyId: 'test-key', applicationKey: 'test-secret',
        }));
        let fileAvailable = false;
        let vaultAvailable = false;
        const vaultAttempts: Array<{ status: string | null; sessions: number }> = [];
        const removeFile = vi.spyOn(blobFiles, 'deletePublicFile').mockImplementation(async path => {
            if (path === 'pending-vault-file' && !fileAvailable) throw new Error('Storage unavailable');
        });
        const fetchBoundary = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
            const path = new URL(String(input)).pathname;
            if (path.endsWith('/b2_authorize_account')) return Response.json({ accountId: 'operator-account',
                apiInfo: { storageApi: { apiUrl: 'https://api001.backblazeb2.com' } }, authorizationToken: 'operator-token' });
            if (path.endsWith('/b2_list_keys')) return Response.json({ keys: [] });
            if (path.endsWith('/b2_list_file_versions')) {
                const account = await db.account.findUnique({ where: { id: accountId }, select: { status: true } });
                vaultAttempts.push({ status: account?.status ?? null, sessions: await db.session.count({ where: { accountId } }) });
                return vaultAvailable ? Response.json({ files: [] }) : new Response('{}', { status: 503 });
            }
            throw new Error(`Unexpected Vault request ${path}`);
        });
        try {
            expect(await deleteAccountForErasure({ accountId })).toEqual({ status: 'disabled_pending_completion' });
            expect(vaultAttempts).toEqual([{ status: 'disabled', sessions: 0 }]);
            expect(await deleteAccountForErasure({ accountId })).toEqual({ status: 'disabled_pending_completion' });
            expect(vaultAttempts).toHaveLength(1);
            expect(await inTx(tx => readAttachedBackupVaultPrefixInTx(tx, accountId))).toEqual(expect.any(String));
            fileAvailable = vaultAvailable = true;
            expect(await deleteAccountForErasure({ accountId })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
            expect(vaultAttempts).toEqual([{ status: 'disabled', sessions: 0 }, { status: null, sessions: 0 }]);
            expect(await inTx(tx => readAttachedBackupVaultPrefixInTx(tx, accountId))).toBeNull();
        } finally {
            fetchBoundary.mockRestore();
            removeFile.mockRestore();
            vi.unstubAllEnvs();
        }
    });

    it('reviews retained native custody before the existing authenticated plugin data erase mutates either data destination', async () => {
        const accountId = 'plugin-data-native-review';
        await createPlainAccount(accountId);
        const provider = { pluginId: PLUGIN_ID, localId: 'cloud' };
        const resource = { contributionRef: provider, schemaVersion: 1, value: { id: 'retained-plugin-data-native' } };
        const recovery = { reference: 'retained-plugin-data-native', reason: 'manual_recovery' };
        const retained = await db.managedMachine.create({ data: {
            homeId: 'plugin-data-home', custodianAccountId: accountId,
            controllerMachineId: 'unavailable-controller', controllerInstallationId: 'installation-data-erase',
            admittedActionRequestId: 'plugin-data-review', admittedInput: {},
            launch: { provider, schemaVersion: 1, name: 'Retained', choices: {} },
            allocation: 'bound', resource, recovery, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            archivedAt: new Date('2026-10-01T00:00:00.000Z'),
        } });
        const storageKey = buildPluginAccountStoragePhysicalKey(PLUGIN_ID);
        const settingsKey = buildPluginDeclarativeSettingsPhysicalKey(PLUGIN_ID);
        await db.userKVStore.createMany({ data: [storageKey, settingsKey].map(key => ({
            accountId, key, value: new TextEncoder().encode('native-recovery-data'), version: 1,
        })) });
        await withAuthenticatedTestApp(app => pluginDataRoutes(app), async app => {
            const request = { method: 'POST' as const, url: '/v1/plugins/data/account-erase', headers: {
                'content-type': 'application/json', 'x-test-user-id': accountId,
                'x-happier-account-stored-content-protocol': String(ACCOUNT_STORED_CONTENT_PLUGIN_DATA_PROTOCOL_VERSION),
            } };
            const review = await app.inject({ ...request, payload: { pluginId: PLUGIN_ID } });
            expect(review.statusCode).toBe(409);
            expect(review.json()).toMatchObject({ error: 'managed_resources_review_required', resources: [{
                managedId: retained.id, allocation: 'bound', resource, recovery,
            }] });
            expect(await db.userKVStore.findMany({ where: { accountId }, select: { value: true } }))
                .toEqual([expect.objectContaining({ value: expect.any(Uint8Array) }), expect.objectContaining({ value: expect.any(Uint8Array) })]);
            const erased = await app.inject({ ...request, payload: { pluginId: PLUGIN_ID, managedResourceDispositions: [{
                managedId: retained.id, expectedIntentRevision: 0, expectedAllocation: 'bound',
                expectedResource: resource, expectedRecovery: recovery, responsibility: 'manual',
            }] } });
            expect(erased.statusCode).toBe(200);
            expect(erased.json()).toMatchObject({ status: 'erased', changed: true });
            expect(await db.userKVStore.findMany({ where: { accountId }, select: { value: true } }))
                .toEqual([{ value: null }, { value: null }]);
            expect(await db.managedMachine.findUniqueOrThrow({ where: { id: retained.id } })).toMatchObject({ allocation: 'bound', resource });
        });
    });

    it("purges Account-owned metering for a lease without a managed Machine to clean up", async () => {
        const accountId = "hosted-sandbox-account-erasure";
        const managedMachineId = "pending-hosted-sandbox-erasure";
        await createPlainAccount(accountId);
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: managedMachineId, accountId, kind: "included", credits: 500,
        }));
        const lease = await reserveHostedSandboxLease({
            accountId, managedMachineId, provider: "fly", resourceTier: "standard_2vcpu_4gb",
            now: new Date(),
        });
        await inTx(tx => beginHostedSandboxLeaseInTx(tx, {
            leaseId: lease.id, fenceToken: lease.fenceToken, providerResourceId: "native-sandbox",
            resource: { machineId: "native-sandbox" }, startedAt: new Date(),
        }));

        await expect(deleteAccountForErasure({ accountId })).resolves.toEqual({
            status: "deleted", unconfirmedExternalSteps: [],
        });
        await expect(db.account.findUnique({ where: { id: accountId } })).resolves.toBeNull();
        await expect(db.hostedSandboxLease.findUnique({ where: { id: lease.id } })).resolves.toBeNull();
    });

    it("reviews retained native custody before retirement and erases only after exact manual responsibility", async () => {
        const { deleteAccountForErasure } = await import("./accountDataErase");
        const accountId = "managed-erasure-review";
        await createPlainAccount(accountId);
        const controller = await db.machine.create({ data: {
            id: "managed-erasure-controller", accountId, installationId: "installation-erase", metadata: '{"t":"plain","v":{}}',
        } });
        const provider = { pluginId: "fixture.compute", localId: "cloud" };
        const retained = await db.managedMachine.create({ data: {
            id: "retained-native-resource", homeId: "managed-erasure-home", custodianAccountId: accountId,
            controllerMachineId: controller.id, controllerInstallationId: controller.installationId!,
            admittedActionRequestId: "retained-request", admittedInput: {},
            launch: { provider, schemaVersion: 1, name: "Retained", choices: { privateLaunchNote: "not-for-recovery" } },
            allocation: "bound", resource: { contributionRef: provider, schemaVersion: 1, value: { id: "native-123" } },
            retention: { kind: "until-delete" }, wakeOnAcceptedMessage: false, intentRevision: 3,
            observation: { observedAt: 7, availability: "unavailable", billing: { location: "cloud", stoppedBilling: "billed" } },
            cleanup: { disposition: "unavailable", reason: "credential_missing" },
            recovery: { reference: "native-123", reason: "credential_missing", consoleUrl: "https://provider.example/resources/native-123" },
            archivedAt: new Date(1),
        } });
        const first = await deleteAccountForErasure({ accountId });
        expect(first).toMatchObject({ status: "failed", code: "account_erasure_managed_resources_review_required", resources: [{
            managedId: retained.id, intentRevision: 3, controller: { machineId: controller.id, installationId: "installation-erase" },
            resource: { value: { id: "native-123" } }, cleanup: { disposition: "unavailable" },
            observation: { availability: "unavailable", billing: { stoppedBilling: "billed" } },
            recovery: { reference: "native-123" },
        }] });
        expect(JSON.stringify(first)).not.toContain("not-for-recovery");
        expect(await db.account.findUniqueOrThrow({ where: { id: accountId } })).toMatchObject({ status: "active" });
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: retained.id } })).toMatchObject({ allocation: "bound" });
        await expect(deleteAccountForErasure({ accountId, managedResourceDispositions: [{
            managedId: retained.id, expectedIntentRevision: 2, responsibility: "manual",
            expectedAllocation: 'bound', expectedResource: { contributionRef: provider, schemaVersion: 1, value: { id: 'native-123' } },
            expectedRecovery: { reference: 'native-123', reason: 'credential_missing', consoleUrl: 'https://provider.example/resources/native-123' },
        }] })).resolves.toMatchObject({ status: "failed", code: "account_erasure_managed_resources_review_required" });
        await expect(deleteAccountForErasure({ accountId, managedResourceDispositions: [{
            managedId: retained.id, expectedIntentRevision: 3, responsibility: "manual",
            expectedAllocation: 'bound', expectedResource: { contributionRef: provider, schemaVersion: 1, value: { id: 'native-123' } },
            expectedRecovery: { reference: 'native-123', reason: 'credential_missing', consoleUrl: 'https://provider.example/resources/native-123' },
        }] })).resolves.toEqual({ status: "deleted", unconfirmedExternalSteps: [] });
        expect(await db.managedMachine.findUnique({ where: { id: retained.id } })).toBeNull();
        expect(await db.account.findUnique({ where: { id: accountId } })).toBeNull();
    });

    it("does not require manual native cleanup for an unsubmitted or confirmed-absent allocation", async () => {
        const { deleteAccountForErasure } = await import("./accountDataErase");
        const accountId = "managed-erasure-absent";
        await createPlainAccount(accountId);
        const otherAccountId = "other-managed-erasure-owner";
        await createPlainAccount(otherAccountId);
        const auditIds = [];
        for (const [custodianAccountId, allocation] of [
            [accountId, "unsubmitted"], [accountId, "confirmed-absent"], [otherAccountId, "confirmed-absent"],
        ] as const) {
            const machine = await db.managedMachine.create({ data: {
                homeId: "managed-erasure-home", custodianAccountId,
                controllerMachineId: "gone-controller", controllerInstallationId: "gone-installation",
                admittedActionRequestId: `${custodianAccountId}-${allocation}`, admittedInput: {},
                launch: { provider: { pluginId: "fixture.compute", localId: "cloud" }, schemaVersion: 1, name: allocation, choices: {} },
                allocation, retention: { kind: "until-delete" }, wakeOnAcceptedMessage: false,
            } });
            const event = await db.homeAdministrationEvent.create({ data: {
                actorKind: "managed_controller", action: "machine.infrastructure_action",
                targetKind: "machine", targetId: machine.id, summary: { operation: "create" },
            } });
            auditIds.push({ eventId: event.id, custodianAccountId });
        }
        await expect(deleteAccountForErasure({ accountId })).resolves.toEqual({ status: "deleted", unconfirmedExternalSteps: [] });
        expect(await db.managedMachine.count({ where: { custodianAccountId: accountId } })).toBe(0);
        expect(await db.homeAdministrationEvent.findMany({
            where: { id: { in: auditIds.map(({ eventId }) => eventId) } }, select: { id: true },
        })).toEqual(auditIds.filter((event) => event.custodianAccountId === otherAccountId).map(({ eventId }) => ({ id: eventId })));
    });

    it('requires refreshed native identity review when a paid resource is reported during Account blob erasure', async () => {
        const { deleteAccountForErasure } = await import('./accountDataErase');
        const accountId = 'late-native-erasure';
        await createPlainAccount(accountId);
        const provider = { pluginId: 'fixture.compute', localId: 'cloud' };
        const recovery = { reference: 'purchase-in-progress', reason: 'manual_recovery' };
        const managed = await db.managedMachine.create({ data: {
            homeId: 'late-native-home', custodianAccountId: accountId,
            controllerMachineId: 'late-controller', controllerInstallationId: 'late-installation',
            admittedActionRequestId: 'late-native-request', admittedInput: {},
            launch: { provider, schemaVersion: 1, name: 'Purchasing', choices: {} },
            allocation: 'may-exist', recovery, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
        } });
        const { managedServerEnrollmentKey } = await import('@/app/plans/accountPlanEntitlement');
        const machineId = 'late-native-erasure-machine';
        const installationId = 'late-native-erasure-installation';
        await db.machine.create({ data: { id: machineId, accountId, metadata: '{}', installationId } });
        await db.machineRepairCredential.create({ data: {
            machineId, installationId, homeId: 'late-native-home', setupId: 'fixture-setup',
            address: 'repair.example', port: 22, repairPublicKey: 'fixture-public', sealedKey: 'fixture-sealed',
        } });
        const enrollmentKey = managedServerEnrollmentKey(accountId, machineId);
        await db.simpleCache.create({ data: { key: enrollmentKey, value: 'alwaysOn' } });
        await db.uploadedFile.create({ data: { accountId, path: 'isolated-late-native-blob' } });
        const resource = { contributionRef: provider, schemaVersion: 1, value: { id: 'paid-after-review' } };
        // The blob store is a genuine outside-Tx boundary. No file or user storage is erased.
        vi.spyOn(blobFiles, 'deletePublicFile').mockImplementationOnce(async () => {
            await db.managedMachine.update({ where: { id: managed.id }, data: {
                allocation: 'bound', resource, recovery: { reference: 'paid-after-review', reason: 'manual_recovery' },
            } });
        });
        const result = await deleteAccountForErasure({ accountId, managedResourceDispositions: [{
            managedId: managed.id, expectedIntentRevision: 0, responsibility: 'manual',
            expectedAllocation: 'may-exist', expectedRecovery: recovery,
        }] });
        expect(result).toEqual({ status: 'disabled_pending_completion' });
        expect(await db.account.findUniqueOrThrow({ where: { id: accountId } })).toMatchObject({ status: 'disabled' });
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } })).toMatchObject({ allocation: 'bound', resource });

        expect(await db.machineRepairCredential.findUnique({ where: { machineId } })).toBeNull();
        expect(await db.simpleCache.findUnique({ where: { key: enrollmentKey } })).toBeNull();

        // The self credential is intentionally retired. Existing independent Home
        // administration owns retry; no erasure token or revived self grant exists.
        const administratorId = 'late-native-erasure-administrator';
        await createPlainAccount(administratorId);
        await db.account.update({ where: { id: administratorId }, data: { homeRole: 'owner' } });
        await expect(deleteAccountForErasure({
            accountId, actor: { kind: 'home_administration', actorAccountId: administratorId },
            managedResourceDispositions: [{ managedId: managed.id, expectedIntentRevision: 0, responsibility: 'manual',
                expectedAllocation: 'may-exist', expectedRecovery: recovery }],
        })).resolves.toMatchObject({ status: 'failed', code: 'account_erasure_managed_resources_review_required',
            resources: [{ managedId: managed.id, allocation: 'bound', resource, recovery: { reference: 'paid-after-review' } }] });
        vi.mocked(blobFiles.deletePublicFile).mockResolvedValueOnce(undefined);
        await expect(deleteAccountForErasure({
            accountId, actor: { kind: 'home_administration', actorAccountId: administratorId },
            managedResourceDispositions: [{ managedId: managed.id, expectedIntentRevision: 0, responsibility: 'manual',
                expectedAllocation: 'bound', expectedResource: resource,
                expectedRecovery: { reference: 'paid-after-review', reason: 'manual_recovery' } }],
        })).resolves.toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(await db.account.findUnique({ where: { id: accountId } })).toBeNull();
        expect(await db.account.findUniqueOrThrow({ where: { id: administratorId } })).toMatchObject({ status: 'active', homeRole: 'owner' });
    });

    it("tombstones only the selected Account's durable plugin data, retires its derived records, and is retry-idempotent", async () => {
        const { erasePluginAccountData, erasePluginAccountDataInTx } = await import("./accountDataErase");
        const erasedAccountId = "account-erased";
        const retainedAccountId = "account-retained";
        await createPlainAccount(erasedAccountId);
        await createPlainAccount(retainedAccountId);
        const contract = await materializeFixtureContract();
        const erased = await seedAccountCollectionData({ accountId: erasedAccountId, contract });
        const retained = await seedAccountCollectionData({ accountId: retainedAccountId, contract });
        await db.pluginCollectionGrant.create({ data: { principalKind: 'account', rowDbId: erased.first.id, accountId: retainedAccountId,
            accessLevel: 'view', createdByAccountId: erasedAccountId } });
        for (const accountId of [erasedAccountId, retainedAccountId]) {
            await inTx(tx => backfillPluginCollectionUsageTotalsInTx({ tx, accountId }));
        }
        await db.pluginCollectionCandidatePreparationStage.createMany({
            data: [
                { accountId: erasedAccountId, row: erased.first, candidateIdentity: "a".repeat(43) },
                { accountId: retainedAccountId, row: retained.first, candidateIdentity: "b".repeat(43) },
            ].map(({ accountId, row, candidateIdentity }) => ({
                accountId,
                pluginId: PLUGIN_ID,
                collectionId: COLLECTION_ID,
                rowId: row.rowId,
                candidateIdentity,
                sourceRowDbId: row.id,
                sourceContractId: contract.id,
                sourceSchemaVersion: contract.schemaVersion,
                sourceContractDigest: contract.contractDigest,
                sourceRevision: 1,
                targetContractId: contract.id,
                targetSchemaVersion: contract.schemaVersion,
                targetContractDigest: contract.contractDigest,
                candidateReleaseVersion: "2.0.0",
                candidateArtifactDigest: `sha256:${"a".repeat(64)}`,
                targetContentEnvelope: toPrismaJson({ t: "plain", v: {} }),
                targetProjection: toPrismaJson({ status: "open" }),
            })),
        });
        const historicalDeletedAt = new Date("2026-08-11T11:00:00.000Z");
        const historicalTombstone = await db.pluginCollectionRow.create({
            data: {
                accountId: erasedAccountId,
                pluginId: PLUGIN_ID,
                collectionId: COLLECTION_ID,
                rowId: "task-historical",
                schemaVersion: contract.schemaVersion,
                revision: 17,
                contractId: contract.id,
                contractDigest: contract.contractDigest,
                contentEnvelope: toPrismaJson({
                    t: "plain",
                    v: { privateNote: "historic-content-must-be-scrubbed" },
                }),
                deletedAt: historicalDeletedAt,
            },
        });
        const cleanTombstone = await db.pluginCollectionRow.create({
            data: {
                accountId: erasedAccountId, pluginId: PLUGIN_ID, collectionId: COLLECTION_ID,
                rowId: "task-clean", schemaVersion: contract.schemaVersion, revision: 23,
                contractId: contract.id, contractDigest: contract.contractDigest,
                contentEnvelope: getActivePrismaRuntime().JsonNull, deletedAt: historicalDeletedAt,
            },
        });

        const scalarTombstone = await db.pluginCollectionRow.create({
            data: {
                accountId: erasedAccountId, pluginId: PLUGIN_ID, collectionId: COLLECTION_ID,
                rowId: "task-scalar", schemaVersion: contract.schemaVersion, revision: 29,
                contractId: contract.id, contractDigest: contract.contractDigest,
                contentEnvelope: "null", deletedAt: historicalDeletedAt,
            },
        });

        const storageKey = buildPluginAccountStoragePhysicalKey(PLUGIN_ID);
        const settingsKey = buildPluginDeclarativeSettingsPhysicalKey(PLUGIN_ID);
        await db.userKVStore.createMany({
            data: [
                {
                    accountId: erasedAccountId,
                    key: storageKey,
                    value: new TextEncoder().encode("opaque-account-kv"),
                    version: 4,
                },
                {
                    accountId: erasedAccountId,
                    key: settingsKey,
                    value: new TextEncoder().encode("opaque-declarative-settings"),
                    version: 7,
                },
                {
                    accountId: retainedAccountId,
                    key: storageKey,
                    value: new TextEncoder().encode("retained-account-kv"),
                    version: 2,
                },
                {
                    accountId: retainedAccountId,
                    key: settingsKey,
                    value: new TextEncoder().encode("retained-declarative-settings"),
                    version: 3,
                },
            ],
        });

        await expect(erasePluginAccountData({
            accountId: erasedAccountId,
            pluginId: PLUGIN_ID,
        })).resolves.toMatchObject({
            status: "erased",
            accountStorage: { status: "tombstoned", revision: 5 },
            declarativeSettings: { status: "tombstoned", revision: 8 },
            collections: {
                tombstonedRowCount: 2,
                scrubbedHistoricalTombstoneContentCount: 2,
                deletedProjectionCount: 2,
                deletedIndexEntryCount: 2,
                resetIndexStateCount: 1,
                retiredRelationCount: 1,
            },
        });
        await assertPluginCollectionUsageTotalsMatchRows(erasedAccountId);
        await assertPluginCollectionUsageTotalsMatchRows(retainedAccountId);

        expect(await db.pluginCollectionGrant.count({ where: { principalKind: 'account', rowDbId: erased.first.id } })).toBe(0);
        expect(await db.pluginCollectionKeyEnvelope.count({ where: { rowDbId: erased.first.id } })).toBe(0);
        expect(await db.accountChange.findMany({ where: { accountId: retainedAccountId, kind: 'pluginDomain' } })).toEqual(expect.arrayContaining([
            expect.objectContaining({ hint: expect.objectContaining({ pluginDomain: 'dataCollection', rowIds: ['task-1'] }) }),
        ]));

        await expect(db.userKVStore.findMany({
            where: { accountId: erasedAccountId },
            orderBy: { key: "asc" },
            select: { key: true, value: true, version: true },
        })).resolves.toEqual([
            { key: storageKey, value: null, version: 5 },
            { key: settingsKey, value: null, version: 8 },
        ].sort((left, right) => left.key.localeCompare(right.key)));
        await expect(db.pluginCollectionRow.findMany({
            where: { accountId: erasedAccountId },
            orderBy: { rowId: "asc" },
            select: { id: true, rowId: true, revision: true, deletedAt: true, contentEnvelope: true },
        })).resolves.toEqual([
            expect.objectContaining({ id: erased.first.id, rowId: "task-1", revision: 2, deletedAt: expect.any(Date), contentEnvelope: null }),
            expect.objectContaining({ id: erased.second.id, rowId: "task-2", revision: 2, deletedAt: expect.any(Date), contentEnvelope: null }),
            { id: cleanTombstone.id, rowId: "task-clean", revision: 23, deletedAt: historicalDeletedAt, contentEnvelope: null },
            {
                id: historicalTombstone.id,
                rowId: "task-historical",
                revision: 17,
                deletedAt: historicalDeletedAt,
                contentEnvelope: null,
            },
            { id: scalarTombstone.id, rowId: "task-scalar", revision: 29, deletedAt: historicalDeletedAt, contentEnvelope: null },
        ]);
        await expect(db.pluginCollectionProjection.count({ where: { accountId: erasedAccountId } })).resolves.toBe(0);
        await expect(db.pluginCollectionIndexEntry.count({ where: { indexStateId: erased.state.id } })).resolves.toBe(0);
        await expect(db.pluginCollectionIndexState.findUniqueOrThrow({
            where: { id: erased.state.id },
            select: { buildState: true, indexedThroughRevision: true },
        })).resolves.toEqual({ buildState: "ready", indexedThroughRevision: 0 });
        await expect(db.pluginCollectionRelation.findFirstOrThrow({
            where: { sourceRowDbId: erased.first.id },
            select: { deletedAt: true },
        })).resolves.toEqual({ deletedAt: expect.any(Date) });
        await expect(db.pluginCollectionCandidatePreparationStage.count({
            where: { accountId: erasedAccountId },
        })).resolves.toBe(0);
        await expect(db.pluginCollectionCandidatePreparationStage.count({
            where: { accountId: retainedAccountId },
        })).resolves.toBe(1);

        await expect(db.pluginCollectionContract.count()).resolves.toBe(1);
        await expect(db.userKVStore.findMany({
            where: { accountId: retainedAccountId },
            orderBy: { key: "asc" },
            select: { key: true, value: true, version: true },
        })).resolves.toEqual([
            { key: storageKey, version: 2 },
            { key: settingsKey, version: 3 },
        ].sort((left, right) => left.key.localeCompare(right.key)).map((expected) => (
            expect.objectContaining({ ...expected, value: expect.any(Uint8Array) })
        )));
        await expect(db.pluginCollectionRow.findMany({
            where: { accountId: retainedAccountId },
            orderBy: { rowId: "asc" },
            select: { id: true, rowId: true, revision: true, deletedAt: true },
        })).resolves.toEqual([
            { id: retained.first.id, rowId: "task-1", revision: 1, deletedAt: null },
            { id: retained.second.id, rowId: "task-2", revision: 1, deletedAt: null },
        ]);
        await expect(db.pluginCollectionIndexEntry.count({ where: { indexStateId: retained.state.id } })).resolves.toBe(2);

        const retry = await inTx(async (tx) => {
            const observed = observePrismaReads(tx, ["pluginCollectionRow"]);
            const result = await erasePluginAccountDataInTx({ tx: observed.tx, accountId: erasedAccountId, pluginId: PLUGIN_ID });
            return { result, rowsRead: observed.rows.reduce((total, read) => total + read.count, 0) };
        });
        expect(retry.result).toMatchObject({
            status: "erased",
            accountStorage: { status: "already-tombstoned", revision: 5 },
            declarativeSettings: { status: "already-tombstoned", revision: 8 },
            collections: {
                tombstonedRowCount: 0,
                scrubbedHistoricalTombstoneContentCount: 0,
                deletedProjectionCount: 0,
                deletedIndexEntryCount: 0,
                resetIndexStateCount: 0,
                retiredRelationCount: 0,
            },
        });
        expect(retry.rowsRead).toBe(0);
        await assertPluginCollectionUsageTotalsMatchRows(erasedAccountId);
        await assertPluginCollectionUsageTotalsMatchRows(retainedAccountId);
        await expect(db.account.findUniqueOrThrow({
            where: { id: erasedAccountId },
            select: { seq: true },
        })).resolves.toEqual({ seq: 3 });
    });

    it("does not rewrite settled Collection prefix usage when plugin erasure is retried", async () => {
        const { erasePluginAccountDataInTx } = await import("./accountDataErase");
        const accountId = "account-erased-prefix-retry";
        await createPlainAccount(accountId);
        const contract = await materializeFixtureContract();
        await seedAccountCollectionData({ accountId, contract });
        await inTx(tx => backfillPluginCollectionUsageTotalsInTx({ tx, accountId }));
        const erase = () => inTx(async tx => {
            const observed = observePrismaReads(tx, ["pluginCollectionIndexState", "pluginCollectionIndexEntry"]);
            const result = await erasePluginAccountDataInTx({ tx: observed.tx, accountId, pluginId: PLUGIN_ID });
            expect(result.status).toBe("erased");
            return {
                updatedStateRows: observed.updates.filter(update => update.model === "pluginCollectionIndexState")
                    .reduce((count, update) => count + update.rows, 0),
                entryReads: observed.reads.filter(read => read === "pluginCollectionIndexEntry.findMany"),
            };
        });
        const first = await erase();
        expect(first.updatedStateRows).toBeGreaterThan(0);
        await assertPluginCollectionUsageTotalsMatchRows(accountId);
        expect(first.entryReads).toEqual([]);
        expect(await erase()).toEqual({ updatedStateRows: 0, entryReads: [] });
        await assertPluginCollectionUsageTotalsMatchRows(accountId);
    });

    it("reports changed when erasure only scrubs historical tombstone content and resets derived index state", async () => {
        const accountId = "account-historical-tombstone-scrub";
        const historicalDeletedAt = new Date("2026-08-13T10:00:00.000Z");
        await createPlainAccount(accountId);
        const contract = await materializeFixtureContract();
        await db.userKVStore.createMany({
            data: [
                {
                    accountId,
                    key: buildPluginAccountStoragePhysicalKey(PLUGIN_ID),
                    value: null,
                    version: 4,
                },
                {
                    accountId,
                    key: buildPluginDeclarativeSettingsPhysicalKey(PLUGIN_ID),
                    value: null,
                    version: 7,
                },
            ],
        });
        const tombstone = await db.pluginCollectionRow.create({
            data: {
                accountId,
                pluginId: PLUGIN_ID,
                collectionId: COLLECTION_ID,
                rowId: "historical-only",
                schemaVersion: contract.schemaVersion,
                revision: 17,
                contractId: contract.id,
                contractDigest: contract.contractDigest,
                contentEnvelope: toPrismaJson({
                    t: "plain",
                    v: { privateNote: "must-not-remain-after-erasure" },
                }),
                deletedAt: historicalDeletedAt,
            },
        });
        const indexState = await db.pluginCollectionIndexState.create({
            data: {
                accountId,
                pluginId: PLUGIN_ID,
                collectionId: COLLECTION_ID,
                indexId: "by-status",
                contractId: contract.id,
                contractDigest: contract.contractDigest,
                buildState: "ready",
                indexedThroughRevision: 17,
            },
        });
        await expect(db.userKVStore.findMany({
            where: { accountId },
            orderBy: { key: "asc" },
            select: { key: true, value: true, version: true },
        })).resolves.toEqual([
            {
                key: buildPluginDeclarativeSettingsPhysicalKey(PLUGIN_ID),
                value: null,
                version: 7,
            },
            {
                key: buildPluginAccountStoragePhysicalKey(PLUGIN_ID),
                value: null,
                version: 4,
            },
        ].sort((left, right) => left.key.localeCompare(right.key)));

        await withAuthenticatedTestApp((app) => pluginDataRoutes(app), async (app) => {
            const erased = await app.inject({
                method: "POST",
                url: "/v1/plugins/data/account-erase",
                headers: {
                    "content-type": "application/json",
                    "x-test-user-id": accountId,
                    "x-happier-account-stored-content-protocol": String(
                        ACCOUNT_STORED_CONTENT_PLUGIN_DATA_PROTOCOL_VERSION,
                    ),
                },
                payload: { pluginId: PLUGIN_ID },
            });

            expect(erased.statusCode).toBe(200);
            expect(PluginAccountDataEraseServerOutputV1Schema.parse(erased.json())).toEqual({
                status: "erased",
                changed: true,
            });
        });

        await expect(db.pluginCollectionRow.findUniqueOrThrow({
            where: { id: tombstone.id },
            select: { revision: true, deletedAt: true, contentEnvelope: true },
        })).resolves.toEqual({
            revision: 17,
            deletedAt: historicalDeletedAt,
            contentEnvelope: null,
        });
        await expect(db.pluginCollectionIndexState.findUniqueOrThrow({
            where: { id: indexState.id },
            select: { indexedThroughRevision: true },
        })).resolves.toEqual({ indexedThroughRevision: 0 });
    });

    it("stamps the authenticated Account at the Data route and rejects a caller-supplied cross-Account target", async () => {
        const authenticatedAccountId = "account-route-authenticated";
        const otherAccountId = "account-route-other";
        await createPlainAccount(authenticatedAccountId);
        await createPlainAccount(otherAccountId);
        const contract = await materializeFixtureContract();
        const authenticated = await seedAccountCollectionData({ accountId: authenticatedAccountId, contract });
        const other = await seedAccountCollectionData({ accountId: otherAccountId, contract });
        const storageKey = buildPluginAccountStoragePhysicalKey(PLUGIN_ID);
        const settingsKey = buildPluginDeclarativeSettingsPhysicalKey(PLUGIN_ID);
        await db.userKVStore.createMany({
            data: [
                {
                    accountId: authenticatedAccountId,
                    key: storageKey,
                    value: new TextEncoder().encode("authenticated-account-kv"),
                    version: 1,
                },
                {
                    accountId: authenticatedAccountId,
                    key: settingsKey,
                    value: new TextEncoder().encode("authenticated-settings"),
                    version: 1,
                },
                {
                    accountId: otherAccountId,
                    key: storageKey,
                    value: new TextEncoder().encode("other-account-kv"),
                    version: 1,
                },
                {
                    accountId: otherAccountId,
                    key: settingsKey,
                    value: new TextEncoder().encode("other-settings"),
                    version: 1,
                },
            ],
        });

        await withAuthenticatedTestApp((app) => pluginDataRoutes(app), async (app) => {
            const headers = {
                "content-type": "application/json",
                "x-test-user-id": authenticatedAccountId,
                "x-happier-account-stored-content-protocol": String(
                    ACCOUNT_STORED_CONTENT_PLUGIN_DATA_PROTOCOL_VERSION,
                ),
            };
            const rejectedCrossAccountTarget = await app.inject({
                method: "POST",
                url: "/v1/plugins/data/account-erase",
                headers,
                payload: { pluginId: PLUGIN_ID, accountId: otherAccountId },
            });
            expect(rejectedCrossAccountTarget.statusCode).toBe(400);
            expect(rejectedCrossAccountTarget.json()).toEqual({
                error: "plugin_account_data_erase_invalid",
            });

            const erased = await app.inject({
                method: "POST",
                url: "/v1/plugins/data/account-erase",
                headers,
                payload: { pluginId: PLUGIN_ID },
            });
            expect(erased.statusCode).toBe(200);
            expect(PluginAccountDataEraseServerOutputV1Schema.parse(erased.json())).toEqual({
                status: "erased",
                changed: true,
            });

            const retried = await app.inject({
                method: "POST",
                url: "/v1/plugins/data/account-erase",
                headers,
                payload: { pluginId: PLUGIN_ID },
            });
            expect(retried.statusCode).toBe(200);
            expect(PluginAccountDataEraseServerOutputV1Schema.parse(retried.json())).toEqual({
                status: "erased",
                changed: false,
            });
        });

        await expect(db.userKVStore.findMany({
            where: { accountId: authenticatedAccountId },
            orderBy: { key: "asc" },
            select: { key: true, value: true },
        })).resolves.toEqual([
            { key: storageKey, value: null },
            { key: settingsKey, value: null },
        ].sort((left, right) => left.key.localeCompare(right.key)));
        await expect(db.pluginCollectionRow.findMany({
            where: { accountId: authenticatedAccountId },
            orderBy: { rowId: "asc" },
            select: { id: true, deletedAt: true },
        })).resolves.toEqual([
            { id: authenticated.first.id, deletedAt: expect.any(Date) },
            { id: authenticated.second.id, deletedAt: expect.any(Date) },
        ]);
        await expect(db.userKVStore.findMany({
            where: { accountId: otherAccountId },
            orderBy: { key: "asc" },
            select: { key: true, value: true },
        })).resolves.toEqual([
            { key: storageKey },
            { key: settingsKey },
        ].sort((left, right) => left.key.localeCompare(right.key)).map(({ key }) => (
            expect.objectContaining({ key, value: expect.any(Uint8Array) })
        )));
        await expect(db.pluginCollectionRow.findMany({
            where: { accountId: otherAccountId },
            orderBy: { rowId: "asc" },
            select: { id: true, deletedAt: true },
        })).resolves.toEqual([
            { id: other.first.id, deletedAt: null },
            { id: other.second.id, deletedAt: null },
        ]);
    });

    it("rejects a terminal credential before it can erase the authenticated Account's plugin data", async () => {
        const accountId = "account-route-terminal-credential";
        await createPlainAccount(accountId);
        const storageKey = buildPluginAccountStoragePhysicalKey(PLUGIN_ID);
        await db.userKVStore.create({
            data: {
                accountId,
                key: storageKey,
                value: new TextEncoder().encode("must-remain-after-terminal-rejection"),
                version: 1,
            },
        });

        await withAuthenticatedTestApp((app) => pluginDataRoutes(app), async (app) => {
            const rejected = await app.inject({
                method: "POST",
                url: "/v1/plugins/data/account-erase",
                headers: {
                    "content-type": "application/json",
                    "x-test-user-id": accountId,
                    "x-test-auth-token-kind": "terminal",
                    "x-happier-account-stored-content-protocol": String(
                        ACCOUNT_STORED_CONTENT_PLUGIN_DATA_PROTOCOL_VERSION,
                    ),
                },
                payload: { pluginId: PLUGIN_ID },
            });

            expect(rejected.statusCode).toBe(403);
            expect(rejected.json()).toEqual({
                error: "plugin_account_data_erase_present_user_required",
            });
        });

        await expect(db.userKVStore.findUniqueOrThrow({
            where: { accountId_key: { accountId, key: storageKey } },
            select: { value: true },
        })).resolves.toEqual({ value: expect.any(Uint8Array) });
    });

    it.each(["terminal", "account"] as const)("rejects a computer's own %s sign-in through the production auth decorator before mutating plugin data", async (kind) => {
        const accountId = `account-route-production-${kind}-credential`;
        await createPlainAccount(accountId);
        const storageKey = buildPluginAccountStoragePhysicalKey(PLUGIN_ID);
        await db.userKVStore.create({
            data: {
                accountId,
                key: storageKey,
                value: new TextEncoder().encode("must-remain-after-production-terminal-rejection"),
                version: 1,
            },
        });
        // A recovery-key or password login ties an Account sign-in to its Machine.
        const signIn = kind === "account" ? await db.accountSignIn.create({ data: { accountId, kind } }) : null;
        if (signIn) await db.machine.create({ data: { id: `${accountId}-machine`, accountId, metadata: "{}", signInId: signIn.id } });
        const machineToken = signIn
            ? await auth.createToken(accountId, undefined, { signIn: { existing: signIn.id }, kind: "account", authority: "present_user" })
            : await auth.createToken(accountId, { session: "terminal-auth-request" },
                { signIn: { none: "readiness" }, kind: "terminal", authority: "account_automation" });

        await withProductionAuthenticatedPluginDataApp(async (app) => {
            const rejected = await app.inject({
                method: "POST",
                url: "/v1/plugins/data/account-erase",
                headers: {
                    authorization: `Bearer ${machineToken}`,
                    "content-type": "application/json",
                    "x-happier-account-stored-content-protocol": String(
                        ACCOUNT_STORED_CONTENT_PLUGIN_DATA_PROTOCOL_VERSION,
                    ),
                },
                payload: { pluginId: PLUGIN_ID },
            });

            expect(rejected.statusCode).toBe(403);
            expect(rejected.json()).toEqual({
                error: "plugin_account_data_erase_present_user_required",
            });
        });

        await expect(db.userKVStore.findUniqueOrThrow({
            where: { accountId_key: { accountId, key: storageKey } },
            select: { value: true },
        })).resolves.toEqual({ value: expect.any(Uint8Array) });
    });
});
