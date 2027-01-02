import { deriveWorkflowReplacementId } from '@happier-dev/protocol/workflows/workflowInvocationIdentityV1';
import { WORKFLOW_PRESET_MANAGED_BY_OTHER_MEMBER } from '@happier-dev/protocol/workflows/workflowOperationErrorCodeV1';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { installationRecipientAnswerFixture, installationXWingPublicKeyFixture, installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { ReusableRetentionV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { resolveMachineRetentionPolicyV1 } from '@happier-dev/protocol/machines/managed/resolveMachineRetentionPolicyV1';
import { ManagedAcquireInputV1Schema, ManagedListOutputV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyRequest } from 'fastify';
import tweetnacl from 'tweetnacl';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { prepareManagedOpaquePresetReportV1 } from '@happier-dev/cli-common/machines/managed/presetAcquire';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { PluginManifestV2Schema } from "@happier-dev/protocol";
import { MACHINE_PRESET_OWED_RECIPIENT_CENSUS_PATH_V1, ManagedMachinePresetOwedRecipientCensusesV1Schema,
    ManagedMachinePresetRecipientCensusResultV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { MachineSetupSourcesApplyInputV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { createManagedMachinePresetAcquireOverrideV1, createManagedMachinePresetResizeOverrideV1, createManagedMachinePresetSetupOverrideV1,
    openManagedMachinePresetRecipientProjectionWithDataKeyV1, projectManagedMachinePresetForRecipientV1, rewrapManagedMachinePresetRecipientsV1,
    replaceManagedMachinePresetLaunchNameV1, sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';

import { storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';
import { db, getActivePrismaRuntime } from "@/storage/db";
import { AccountStatus } from '@/storage/enums.generated';
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { captureSqliteTransactionModes, observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { machinesRoutes } from "@/app/api/routes/machines/machinesRoutes";
import { registerMachinePoolRoutes } from '@/app/api/routes/machines/pools/registerMachinePoolRoutes';
import { registerSessionCreateOrLoadRoute } from '@/app/api/routes/session/registerSessionCreateOrLoadRoute';
import { registerSessionDeleteRoute } from '@/app/api/routes/session/registerSessionDeleteRoute';
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { inTx, type Tx } from "@/storage/inTx";
import { createQualifiedConnectedAccountIdentityDigest } from '@/app/api/routes/connect/qualifiedConnectedAccounts/identity';
import { migrateAccountManagedMachinePresetsForModeInTx, readAccountManagedMachinePresetEncryptionMigrationInventoryInTx, resolveMachinePresetForAcquireInTx } from "./machinePresetService";
import { readStoredOpaquePresetLaunch } from './managedRows';
import { authorizeMachinePresetCreationSaveInTx } from './machinePresetSave';
import { resolveMachineSetup } from './machineSetup';
import { getManagedMachine, listManagedMachines, readManagedResourceDependenciesInTx } from './managedRead';
import { archiveTeamInTx, restoreTeamInTx } from '@/app/teams/lifecycle';
import { setMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { createEmptyMachineSetupDesiredV1 } from '@happier-dev/protocol/machines/setup/machineSetupSourcesV1';
import { createReleaseLessDeclarationV1, mergeReleaseLessDeclarationV2 } from "@/app/plugins/availability/currentDeclaration";
import { admitManagedAcquire } from "./managedAcquire";
import { validateManagedCreationBirthInTx } from './managedCreationBirth';
import { transitionSessionArchiveStateInTx } from '@/app/session/archive/transitionSessionArchiveStateInTx';
import { deleteOwnedSession } from '@/app/session/delete/deleteOwnedSession';
import { skipManagedMachineSetup } from './machineSetup';
import { admitManagedControl, reportManagedAcquire, reportManagedIntent, reportManagedResize, submitManagedAcquire } from './managedMutations';
import { buildManagedConfigurationFactsV1, ManagedConfigurationFactsV1Schema } from '@happier-dev/protocol/machines/managed/managedConfigurationV1';
import { createPluginJsonSchemaZodValueAdapter } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import { CRABBOX_PLUGIN } from '@happier-dev/plugins-machine-crabbox/manifest';
import { mutateQualifiedConnectedServiceCredential, deleteQualifiedConnectedServiceCredential, listQualifiedConnectedAccounts } from "@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository";
import { defineProtocolObject, defineProtocolString } from "@happier-dev/protocol/plugins/actions/protocol-composable-schema";
import { defineMachineProvisionerSchemas, MachineProvisionerCheckResultProtocolV1Schema, MachineProvisionerBootstrapCarrierV1Schema,
    MachineProvisionerObservationV1Schema, MachineProvisionerPowerResultV1Schema } from "@happier-dev/protocol/plugins/contributions/machineProvisioners";

const launch = { provider: { pluginId: "happier.machine.lima", localId: "lima" }, schemaVersion: 1, name: "Launch guest", choices: { image: "linux" } };

async function seedCurrentProvisioner(accountId: string, homeId: string, credentialPurpose?: string | readonly string[], includePrerequisite = false) {
    const credentialPurposes = typeof credentialPurpose === 'string' ? [credentialPurpose] : credentialPurpose ?? [];
    const controller = { machineId: `${accountId}-controller`, installationId: `${accountId}-installation` };
    await db.machine.create({ data: { id: controller.machineId, accountId, metadata: "{}", installationId: controller.installationId, pluginMaterializationRevision: BigInt(1) } });
    const launchSchema = defineProtocolObject({ image: defineProtocolString({ minLength: 1 }) }, { policy: "closed" });
    const native = defineProtocolObject({ id: defineProtocolString({ minLength: 1 }) }, { policy: "closed" });
    const roles = defineMachineProvisionerSchemas({ launch: launchSchema, resource: native });
    const actions = [
        { id: "check", inputSchema: roles.checkInput.jsonSchema, resultSchema: MachineProvisionerCheckResultProtocolV1Schema.jsonSchema },
        { id: "acquire", inputSchema: roles.acquireInput.jsonSchema, resultSchema: roles.acquireResult.jsonSchema },
        { id: "bootstrap", inputSchema: roles.bootstrapInput.jsonSchema, resultSchema: MachineProvisionerBootstrapCarrierV1Schema.jsonSchema },
        { id: "inspect", inputSchema: roles.resourceInput.jsonSchema, resultSchema: MachineProvisionerObservationV1Schema.jsonSchema },
        { id: "destroy", inputSchema: roles.resourceInput.jsonSchema, resultSchema: MachineProvisionerPowerResultV1Schema.jsonSchema },
        { id: "power", inputSchema: roles.powerInput.jsonSchema, resultSchema: MachineProvisionerPowerResultV1Schema.jsonSchema },
    ];
    const manifest = PluginManifestV2Schema.parse({ schemaVersion: 2, id: launch.provider.pluginId, version: "1.0.0", displayName: "Preset integration fixture",
        engines: { happier: "^1.0.0" }, runtime: { apiVersion: 1 },
        ...(credentialPurposes.length ? { hostAccess: { required: credentialPurposes.map(id => ({ id, capability: "connectedAccounts", reason: "Acquire native resource",
            scope: { serviceRefs: ["native-account"], operations: ["use"] } })), optional: [] } } : {}), contributes: {
            machineProvisioners: [{ id: launch.provider.localId, title: "Guest", icon: "machine", resourceKind: "vm", schemaVersion: 1,
                launchSchema: launchSchema.jsonSchema, resourceSchema: native.jsonSchema,
                platforms: ["linux"], prerequisites: includePrerequisite ? [{ kind: 'systemTool', id: 'shell' }] : [], billing: { location: "local", stoppedBilling: "not-billed" }, retention: { supportedIntents: ["start", "stop", "delete"] },
                actions: { check: "check", acquire: "acquire", bootstrap: "bootstrap", inspect: "inspect", power: "power", destroy: "destroy" } }],
            actions: actions.map(action => ({ ...action, title: action.id, execution: { target: "daemon" },
                surfaces: ["plugin"], scopes: ["global"], dangerLevel: "safe", ...(action.id === "acquire" && credentialPurposes.length ? { hostAccess: credentialPurposes } : {}) })),
        } });
    const declaration = createReleaseLessDeclarationV1(manifest);
    await db.accountPluginIntent.create({ data: { accountId, pluginId: manifest.id, enabled: true, writableCollections: [], releaseLessDeclaration: declaration } });
    await db.pluginMachineMaterialization.create({ data: { accountId, serverIdentityId: homeId, machineId: controller.machineId, materializationId: controller.installationId,
        pluginId: manifest.id, version: manifest.version, sourceClass: "bundledFirstParty", portableRelease: false, archiveDigestSha256: declaration.manifestDigestSha256,
        uiArtifacts: [], enabled: true, trustState: "trusted", observedAt: new Date() } });
    return controller;
}

async function requestPreset(accountId: string, operation: string, payload: object) {
    const app = createAuthenticatedTestApp();
    machinesRoutes(app);
    await app.ready();
    try {
        return await app.inject({ method: "POST", url: `/v1/machines/presets/${operation}`, headers: { "x-test-user-id": accountId }, payload });
    } finally { await app.close(); }
}

async function readReadyPresetRecipientCensus(accountId: string, input: object) {
    const response = await requestPreset(accountId, 'recipient-census', input);
    expect(response.statusCode, response.body).toBe(200);
    const result = ManagedMachinePresetRecipientCensusResultV1Schema.parse(response.json());
    if (result.kind !== 'ready') throw new Error(`Expected ready recipient census, received ${result.code}`);
    return result;
}

async function enrollPresetAccounts(...accountIds: string[]) {
    const accounts = new Map(await Promise.all(accountIds.map(async accountId =>
        [accountId, await createRotatedE2eeAccount({ existingAccountId: accountId })] as const)));
    return {
        publicKey(accountId: string) {
            const account = accounts.get(accountId);
            if (!account) throw new Error('Expected an enrolled preset recipient');
            return account.currentRecipient.publicKey;
        },
        async dataKey(accountId: string, encryptedDataKey: string) {
            const account = accounts.get(accountId);
            if (!account) throw new Error('Expected an enrolled preset recipient');
            const dataKey = await openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(encryptedDataKey),
                purpose: 'machine-preset', recipient: account.currentRecipient, kem: await loadXWingDraft11() });
            if (!dataKey) throw new Error('Expected a decryptable preset recipient envelope');
            return dataKey;
        },
    };
}

describe("Machine preset relational owner", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-machine-presets-",
            initAuth: false,
            initEncrypt: true,
            env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional" },
        });
    }, 120_000);

    afterAll(async () => { if (harness) await harness.close(); });

    it.each([
        {
            label: 'required sign-in',
            policy: { v: 1, mode: 'restricted', accepted: [{ kind: 'home_method', methodId: 'key_challenge' }] },
            status: 403,
            code: 'team_authentication_required',
        },
        {
            label: 'unreadable sign-in policy',
            policy: { v: 99, mode: 'restricted', accepted: [] },
            status: 503,
            code: 'team_authentication_unavailable',
        },
    ])('reports $label on an exact Team list only to a current member', async ({ policy, status, code }) => {
        const homeId = await getOrCreateServerIdentityId();
        const member = await db.account.create({ data: { encryptionMode: 'plain' } });
        const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Private Team Presets', authenticationPolicy: policy } });
        const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: member.id, role: 'member' } });
        const body = { homeId, sharedWithTeamId: team.id };

        const scopes = [
            { input: { ...body, limit: 50 }, opaque: { kind: 'listed', presets: [] } },
            { input: { ...body, projection: 'count' }, opaque: { kind: 'count', count: 0 } },
        ];
        for (const { input, opaque } of scopes) {
            const refusal = await requestPreset(member.id, 'list', input);
            expect(refusal.statusCode, refusal.body).toBe(status);
            expect(refusal.json()).toEqual({ kind: 'refused', code });

            const noMembership = await requestPreset(stranger.id, 'list', input);
            expect(noMembership.statusCode, noMembership.body).toBe(200);
            expect(noMembership.json()).toEqual(opaque);
        }

        await db.teamMembership.update({ where: { id: membership.id }, data: { status: 'suspended' } });
        for (const { input, opaque } of scopes) {
            const inactiveMembership = await requestPreset(member.id, 'list', input);
            expect(inactiveMembership.statusCode, inactiveMembership.body).toBe(200);
            expect(inactiveMembership.json()).toEqual(opaque);
        }
    });

    it('round-trips tagged preset content without projecting private fields into structural columns', async () => {
        const accountId = 'preset-opaque-content-owner';
        const homeId = await getOrCreateServerIdentityId();
        await db.account.create({ data: { id: accountId, publicKey: null, encryptionMode: 'plain' } });
        const content = { t: 'plain' as const, v: { v: 1 as const, name: 'Private preset', launch } };
        const recipients = [] as const;
        const id = 'preset-opaque-content';

        const saved = await requestPreset(accountId, 'create', {
            homeId, id, owner: { kind: 'account', accountId }, contentEncryptionMode: 'plain', content, recipients,
        });

        expect(saved.statusCode, saved.body).toBe(200);
        expect(saved.json()).toMatchObject({ kind: 'saved', preset: {
            id, homeId, owner: { kind: 'account', accountId }, contentEncryptionMode: 'plain', content, recipients,
        } });
        expect(saved.json().preset).not.toHaveProperty('name');
        expect(saved.json().preset).not.toHaveProperty('launch');
        expect(saved.json().preset).not.toHaveProperty('setup');

        const row = await db.managedMachinePreset.findUniqueOrThrow({ where: { id } });
        expect(row.launch).toEqual({ contentEncryptionMode: 'plain', content, recipients });
        expect(row.setup).toBeNull();
        expect(row.name).toBe('');
        const { result: got, ...transactions } = await captureSqliteTransactionModes('ManagedMachinePreset', () =>
            requestPreset(accountId, 'get', { homeId, id }));
        expect(got.statusCode, got.body).toBe(200);
        expect(got.json()).toEqual({ kind: 'found', preset: saved.json().preset });
        console.info('machine-preset-read-modes', transactions);
        expect(transactions).toEqual({ readSnapshots: 1, writeTransactions: 0 });
    });

    it('persists quiet-stop and Workflow end-effect choices across preset edits and clears the override on request', async () => {
        const accountId = 'preset-quiet-stop-owner';
        const homeId = await getOrCreateServerIdentityId();
        await db.account.create({ data: { id: accountId, encryptionMode: 'plain' } });
        const id = 'preset-quiet-stop';
        const owner = { kind: 'account' as const, accountId };
        const seal = (name: string) => sealManagedMachinePresetContentV1({
            presetId: id, mode: 'plain', content: { v: 1, name, launch },
        });
        const create = { homeId, id, owner, contentEncryptionMode: 'plain', ...seal('Quiet guest'), stopWhenQuiet: true, workflowRunEndEffect: 'delete' };
        const created = await requestPreset(accountId, 'create', create);
        expect(created.statusCode, created.body).toBe(200);
        expect(created.json()).toMatchObject({ kind: 'saved', preset: { stopWhenQuiet: true, workflowRunEndEffect: 'delete', revision: 0 } });
        const replay = await requestPreset(accountId, 'create', create);
        expect(replay.json()).toEqual(created.json());
        const update = (expectedRevision: number, patch: object) =>
            requestPreset(accountId, 'update', { homeId, id, expectedRevision, patch });
        const disabled = await update(0, { stopWhenQuiet: false, workflowRunEndEffect: 'stop' });
        expect(disabled.statusCode, disabled.body).toBe(200);
        expect(disabled.json()).toMatchObject({ kind: 'saved', preset: { stopWhenQuiet: false, workflowRunEndEffect: 'stop', revision: 1 } });
        const renamed = await update(1, seal('Renamed guest'));
        expect(renamed.statusCode, renamed.body).toBe(200);
        expect(renamed.json()).toMatchObject({ kind: 'saved', preset: { stopWhenQuiet: false, workflowRunEndEffect: 'stop', revision: 2 } });
        const read = await requestPreset(accountId, 'get', { homeId, id });
        expect(read.json()).toEqual({ kind: 'found', preset: renamed.json().preset });
        const kept = await update(2, { workflowRunEndEffect: 'keep' });
        expect(kept.json()).toMatchObject({ kind: 'saved', preset: { workflowRunEndEffect: 'keep', revision: 3 } });
        const cleared = await update(3, { stopWhenQuiet: null, workflowRunEndEffect: null });
        expect(cleared.statusCode, cleared.body).toBe(200);
        expect(cleared.json().preset).not.toHaveProperty('stopWhenQuiet');
        expect(cleared.json().preset).not.toHaveProperty('workflowRunEndEffect');
    });

    it.each(['plain', 'e2ee'] as const)('persists successive %s configuration counters independently of row revisions', async mode => {
        const accountId = `preset-configuration-counter-${mode}-owner`;
        const homeId = await getOrCreateServerIdentityId();
        const keys = tweetnacl.box.keyPair();
        await db.account.create({ data: { id: accountId, encryptionMode: mode,
            ...createSignedAccountContentBinding(keys.publicKey) } });
        const id = `preset-configuration-counter-${mode}`;
        const owner = { kind: 'account' as const, accountId };
        if (mode === 'e2ee') await enrollPresetAccounts(accountId);
        const census = await readReadyPresetRecipientCensus(accountId, { homeId, owner });
        const seal = (presetId: string, image: string, name = 'Counter preset') => sealManagedMachinePresetContentV1({
            presetId, mode, homeId, actor: null, content: { v: 1, name, launch: { ...launch, choices: { image } } },
            recipientCensus: census.recipients, randomBytes: tweetnacl.randomBytes,
        });
        // Legacy clients omit the additive counter; the persisted initial value is zero.
        const definition = { homeId, id, owner, contentEncryptionMode: mode, ...await seal(id, 'image-a') };
        const created = await requestPreset(accountId, 'create', definition);
        expect(created.statusCode, created.body).toBe(200);
        expect(created.json()).toMatchObject({ kind: 'saved', preset: { configurationRevision: 0, revision: 0 } });
        expect((await requestPreset(accountId, 'create', definition)).json()).toMatchObject({
            kind: 'saved', preset: { configurationRevision: 0, revision: 0 },
        });

        for (const [image, expectedCounter] of [['image-b', 1], ['image-c', 2]] as const) {
            const current = (await requestPreset(accountId, 'get', { homeId, id })).json().preset;
            const updated = await requestPreset(accountId, 'update', { homeId, id, expectedRevision: current.revision,
                patch: { ...await seal(id, image), configurationRevision: (current.configurationRevision ?? 0) + 1 } });
            expect(updated.statusCode, updated.body).toBe(200);
            expect(updated.json()).toMatchObject({ kind: 'saved', preset: { configurationRevision: expectedCounter } });
        }
        const beforeOperationalWrite = (await requestPreset(accountId, 'get', { homeId, id })).json().preset;
        const metadataSave = await requestPreset(accountId, 'update', { homeId, id,
            expectedRevision: beforeOperationalWrite.revision, patch: { wakeOnAcceptedMessage: true } });
        expect(metadataSave.json()).toMatchObject({ kind: 'saved', preset: { configurationRevision: 2, revision: 3 } });
        // Rename/reseal content writes omit the authored counter.
        const resealed = await requestPreset(accountId, 'update', { homeId, id, expectedRevision: 3,
            patch: await seal(id, 'image-c', 'Renamed counter preset') });
        expect(resealed.statusCode, resealed.body).toBe(200);
        expect(resealed.json()).toMatchObject({ kind: 'saved', preset: { configurationRevision: 2, revision: 4 } });
        expect((await requestPreset(accountId, 'list', { homeId })).json().presets).toContainEqual(resealed.json().preset);
        expect(await db.managedMachinePreset.findUniqueOrThrow({ where: { id } })).toMatchObject({ configurationRevision: 2 });

        const copiedId = `${id}-copy`;
        const copied = await requestPreset(accountId, 'create', { homeId, id: copiedId, owner, contentEncryptionMode: mode,
            ...await seal(copiedId, 'image-c'), configurationRevision: 2 });
        expect(copied.statusCode, copied.body).toBe(200);
        expect(copied.json()).toMatchObject({ kind: 'saved', preset: { configurationRevision: 2, revision: 0 } });
        expect(await db.managedMachinePreset.findUniqueOrThrow({ where: { id: copiedId } })).toMatchObject({ configurationRevision: 2 });
    });

    it.each(['plain', 'e2ee'] as const)('persists setup-only %s counters and returns bodyless revision headers', async mode => {
        const accountId = `preset-setup-counter-${mode}-owner`;
        const homeId = await getOrCreateServerIdentityId();
        const keys = tweetnacl.box.keyPair();
        await db.account.create({ data: { id: accountId, encryptionMode: mode,
            ...createSignedAccountContentBinding(keys.publicKey) } });
        const id = `preset-setup-counter-${mode}`;
        const owner = { kind: 'account' as const, accountId };
        if (mode === 'e2ee') await enrollPresetAccounts(accountId);
        const census = await readReadyPresetRecipientCensus(accountId, { homeId, owner });
        const seal = (name: string, setup = {}) => sealManagedMachinePresetContentV1({ presetId: id, mode, homeId, actor: null,
            content: { v: 1, name, launch, setup }, recipientCensus: census.recipients, randomBytes: tweetnacl.randomBytes });
        const created = await requestPreset(accountId, 'create', { homeId, id, owner, contentEncryptionMode: mode,
            ...await seal('Initial'), setupRevision: 1 });
        expect(created.statusCode, created.body).toBe(200);
        expect(created.json()).toMatchObject({ kind: 'saved', preset: { id, setupRevision: 1, revision: 0 } });
        const updated = await requestPreset(accountId, 'update', { homeId, id, expectedRevision: 0,
            patch: { ...await seal('Changed', { scripts: [{ body: 'echo changed', affects: 'none' }] }), setupRevision: 3 } });
        expect(updated.statusCode, updated.body).toBe(200);
        expect(updated.json()).toMatchObject({ kind: 'saved', preset: { id, setupRevision: 3, revision: 1 } });
        expect((await requestPreset(accountId, 'get', { homeId, id })).json())
            .toMatchObject({ kind: 'found', preset: { setupRevision: 3 } });
        const renamed = await requestPreset(accountId, 'update', { homeId, id, expectedRevision: 1,
            patch: await seal('Renamed', { scripts: [{ body: 'echo changed', affects: 'none' }] }) });
        expect(renamed.json()).toMatchObject({ kind: 'saved', preset: { setupRevision: 3, revision: 2 } });
        const headers = await requestPreset(accountId, 'list', { homeId, projection: 'revisions', includeArchived: true });
        expect(headers.statusCode, headers.body).toBe(200);
        expect(headers.json()).toEqual({ kind: 'revisions', presets: [{ id, homeId, revision: 2, setupRevision: 3 }] });
        const count = await requestPreset(accountId, 'list', { homeId, projection: 'count' });
        expect(count.statusCode, count.body).toBe(200);
        expect(count.json()).toEqual({ kind: 'count', count: 1 });
        const archived = await requestPreset(accountId, 'archive', { homeId, id, expectedRevision: 2 });
        expect(archived.json()).toMatchObject({ kind: 'saved' });
        expect((await requestPreset(accountId, 'list', { homeId, projection: 'count' })).json()).toEqual({ kind: 'count', count: 0 });
    });

    it('normalizes settled resize replay content during encryption migration and preserves an unincorporated override', async () => {
        const accountId = 'preset-migration-resize-owner';
        const homeId = await getOrCreateServerIdentityId();
        const keys = tweetnacl.box.keyPair();
        const binding = createSignedAccountContentBinding(keys.publicKey);
        await db.account.create({ data: { id: accountId, encryptionMode: 'e2ee', ...binding } });
        const presetId = 'preset-migration-resize';
        const sourceBody = { v: 1 as const, name: 'Private source', launch };
        const snapshotBody = { v: 1 as const, name: 'Incorporated private resize', launch };
        const sourceContent = { t: 'plain' as const, v: sourceBody };
        const snapshotContent = { t: 'plain' as const, v: snapshotBody };
        await db.managedMachinePreset.create({ data: { id: presetId, homeId, custodianAccountId: accountId,
            name: '', launch: { contentEncryptionMode: 'plain', content: sourceContent, recipients: [] } } });
        await enrollPresetAccounts(accountId);
        const currentRecipient = await inTx(async tx =>
            (await readCurrentAccountResourceRecipientsInTx(tx, [accountId])).get(accountId));
        if (!currentRecipient) throw new Error('Expected enrolled migration recipient');
        const census = await readReadyPresetRecipientCensus(accountId, { homeId, owner: { kind: 'account', accountId } });
        const seal = async (content: typeof sourceBody) => sealManagedMachinePresetContentV1({ presetId, mode: 'e2ee', homeId, actor: null, content,
            recipientCensus: census.recipients, randomBytes: tweetnacl.randomBytes });
        const sealedSource = await seal(sourceBody);
        const sealedSnapshot = await seal(snapshotBody);
        const managedId = 'preset-migration-resize-managed';
        const request = { action: 'machines.managed.resize' as const, requestId: 'preset-migration-resize-request', input: {
            homeId, managedId, size: { cpuCores: 8 }, reviewedFacts: { name: 'Old private review facts' },
            presetContentOverride: { content: { t: 'plain' as const, v: {
                ...snapshotBody, name: 'Old private resize delta', resize: { cpuCores: 8 },
            } } },
        } };
        const pendingAdmission = { enrollmentAccountId: accountId, presetContentOverride: request.input.presetContentOverride,
            currentAdmission: { kind: 'control', request } };
        const row = await db.managedMachine.create({ data: { id: managedId, homeId, custodianAccountId: accountId,
            presetId, presetRevision: 0, launch: { contentEncryptionMode: 'plain', content: snapshotContent, recipients: [] },
            admittedActionRequestId: 'preset-migration-resize-create', admittedInput: pendingAdmission,
            allocation: 'bound', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
        } });
        const input = { accountId, targetRecipient: currentRecipient.recipient, fromMode: 'plain' as const, toMode: 'e2ee' as const,
            ownerContentPublicKeyFingerprint: sealedSource.recipients[0]!.envelope.recipientContentPublicKeyFingerprint,
            directive: {
                presets: [{ presetId, expectedRevision: 0, replacement: { ...sealedSource, recipients: [...sealedSource.recipients] } }],
                snapshots: [{ managedId, presetId, expectedContentEncryptionMode: 'plain' as const,
                    expectedContent: snapshotContent, expectedRecipientEnvelope: null,
                    replacement: { ...sealedSnapshot, recipients: [...sealedSnapshot.recipients] } }],
            },
        };
        expect(await inTx(tx => migrateAccountManagedMachinePresetsForModeInTx(tx, input))).toEqual({ status: 'invalid_content' });
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } })).toEqual(row);
        expect((await db.managedMachinePreset.findUniqueOrThrow({ where: { id: presetId } })).revision).toBe(0);
        await db.managedMachine.update({ where: { id: managedId }, data: { admittedInput: {
            enrollmentAccountId: accountId, currentAdmission: { kind: 'control', request, resizeSettled: true },
        } } });
        // The Home still has to turn off and delete a computer it provides, so that one is deleted first.
        const provided = { v: 1 as const, name: 'Provided', launch, funding: { kind: 'home' as const, size: 'small' as const } };
        const home = await db.managedMachine.create({ data: { ...row, id: 'preset-migration-home-computer', admittedActionRequestId: 'preset-migration-home',
            admittedInput: { enrollmentAccountId: accountId }, retention: { kind: 'until-delete' }, desiredWhen: 'now',
            launch: { contentEncryptionMode: 'plain', content: { t: 'plain', v: provided }, recipients: [] } } as never });
        expect(await inTx(tx => migrateAccountManagedMachinePresetsForModeInTx(tx, input))).toEqual({ status: 'home_computers_present' });
        await db.managedMachine.delete({ where: { id: home.id } });
        let plainSourceAccountReads = 0;
        const stopObserving = observeSqliteRequests({ before: ({ model, action }) => {
            if (model === 'Account' && action === 'findMany') plainSourceAccountReads++;
        } });
        try {
            expect(await inTx(tx => migrateAccountManagedMachinePresetsForModeInTx(tx, input))).toEqual({ status: 'applied' });
        } finally {
            stopObserving();
        }
        const migrated = await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } });
        expect(migrated.admittedInput).toMatchObject({ enrollmentAccountId: accountId, currentAdmission: {
            kind: 'control', resizeSettled: true, request: { action: request.action, requestId: request.requestId,
                input: { homeId, managedId, presetContentOverride: { content: sealedSnapshot.content } } },
        } });
        expect(JSON.stringify(migrated)).not.toContain('Old private resize delta');
        expect(JSON.stringify(migrated)).not.toContain('Old private review facts');
        expect(migrated.admittedInput).not.toHaveProperty('currentAdmission.request.input.size');
        expect(JSON.stringify(migrated)).not.toContain('Incorporated private resize');
        await expect(admitManagedControl({ actorAccountId: accountId, custodianAccountId: accountId, input: {
            action: request.action, requestId: request.requestId,
            input: { homeId, managedId, presetContentOverride: request.input.presetContentOverride },
        } }))
            .rejects.toMatchObject({ code: 'account_mode_mismatch' });
        expect(plainSourceAccountReads, 'Plain preset sources have no recipient keys to load').toBe(0);
    });

    it('retires the setup of a retained one-off when Account encryption turns on', async () => {
        const accountId = 'preset-migration-one-off-redaction';
        const homeId = await getOrCreateServerIdentityId();
        await db.account.create({ data: { id: accountId, encryptionMode: 'plain', publicKey: null } });
        const retention = { kind: 'until-delete' as const };
        const selection = { kind: 'one-off', homeId, launch, retention, wakeOnAcceptedMessage: false };
        const setup = { scripts: [{ body: 'echo private one-off setup' }] };
        const reviewedFacts = ManagedConfigurationFactsV1Schema.parse({ launch, optionStatus: 'current',
            prerequisites: [], billing: { location: 'cloud', stoppedBilling: 'billed' },
            retentionCapabilities: { supportedIntents: ['delete'] }, retention, wakeOnAcceptedMessage: false });
        const enrolled = await db.machine.create({ data: { id: 'one-off-setup-machine', accountId, metadata: '{}' } });
        const machine = await db.managedMachine.create({ data: {
            homeId, custodianAccountId: accountId, admittedActionRequestId: 'one-off-setup', enrolledMachineId: enrolled.id,
            admittedInput: { enrollmentAccountId: accountId, computeInput: { selection, reviewedFacts: { ...reviewedFacts, setup } } },
            launch, reviewedFacts: { ...reviewedFacts, setup },
            machineSetup: { setup: {}, state: 'running', operation: { operationId: 'setup-operation' } },
            allocation: 'bound', resource: { contributionRef: launch.provider, schemaVersion: 1, value: { id: 'one-off-native-resource' } }, retention, wakeOnAcceptedMessage: false,
        } });
        expect(await inTx(tx => migrateAccountManagedMachinePresetsForModeInTx(tx, {
            accountId, fromMode: 'plain', toMode: 'e2ee', ownerContentPublicKeyFingerprint: null,
            directive: { presets: [], snapshots: [] },
        }))).toEqual({ status: 'applied' });
        const migrated = await db.managedMachine.findUniqueOrThrow({ where: { id: machine.id } });
        expect(migrated.reviewedFacts).toEqual(reviewedFacts);
        expect(migrated.admittedInput).toEqual({ enrollmentAccountId: accountId, computeInput: { selection, reviewedFacts } });
        expect(migrated.machineSetup).toEqual({ setup: {}, state: 'failed', errorCode: 'account_encryption_changed',
            operation: { operationId: 'setup-operation' }, settledAtMs: expect.any(Number) });
        await expect(skipManagedMachineSetup({ actorAccountId: accountId, input: {
            homeId, managedId: machine.id, expectedIntentRevision: machine.intentRevision,
        } })).resolves.toMatchObject({ machineSetup: { state: 'skipped' } });
    });

    it('refuses a tagged preset whose content mode disagrees with the author Account mode', async () => {
        const accountId = 'preset-mode-mismatch-owner';
        const homeId = await getOrCreateServerIdentityId();
        await db.account.create({ data: { id: accountId, publicKey: null, encryptionMode: 'plain' } });

        const response = await requestPreset(accountId, 'create', {
            homeId, id: 'preset-mode-mismatch', owner: { kind: 'account', accountId },
            contentEncryptionMode: 'e2ee', content: { t: 'encrypted', c: encodeBase64(new Uint8Array(40)) }, recipients: [],
        });

        expect(response.statusCode, response.body).toBe(400);
        expect(response.json()).toEqual({ kind: 'refused', code: 'account_mode_mismatch' });
        expect(await db.managedMachinePreset.findUnique({ where: { id: 'preset-mode-mismatch' } })).toBeNull();
    });

    it('keeps opaque preset save authority unavailable to an inactive account', async () => {
        const accountId = 'preset-save-inactive-account';
        const homeId = await getOrCreateServerIdentityId();
        await db.account.create({ data: { id: accountId, status: AccountStatus.disabled, encryptionMode: 'plain' } });

        await expect(inTx(tx => authorizeMachinePresetCreationSaveInTx(tx, { accountId }, {
            homeId,
            owner: { kind: 'account', accountId },
        }))).rejects.toMatchObject({ code: 'permission_denied' });
    });

    it('refuses an E2EE Team preset census when the selected controller custodian is outside the Team audience', async () => {
        const homeId = await getOrCreateServerIdentityId();
        const owner = 'preset-census-team-owner';
        const member = 'preset-census-team-member';
        const outsider = 'preset-census-controller-outsider';
        for (const id of [owner, member, outsider]) {
            const keys = tweetnacl.box.keyPair();
            await db.account.create({ data: { id, encryptionMode: 'e2ee', ...createSignedAccountContentBinding(keys.publicKey) } });
        }
        const team = await db.team.create({ data: { name: 'Preset census Team' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner, role: 'admin' },
            { teamId: team.id, accountId: member, role: 'member' },
        ] });
        const controller = await seedCurrentProvisioner(outsider, homeId);
        await db.machineGrant.create({ data: { principalKind: 'account',
            machineId: controller.machineId, accountId: owner, accessLevel: 'admin', createdByAccountId: outsider,
        } });

        const response = await requestPreset(owner, 'recipient-census', {
            homeId, owner: { kind: 'team', teamId: team.id }, controller,
        });

        expect(response.statusCode, response.body).toBe(200);
        expect(response.json()).toEqual({ kind: 'refused', code: 'credential_unavailable' });
    });

    it('keeps E2EE Team recipient census and save structural when its controller is retired', async () => {
        const homeId = await getOrCreateServerIdentityId();
        const manager = 'preset-census-retired-manager';
        const custodian = 'preset-census-retired-custodian';
        const managerKeys = tweetnacl.box.keyPair();
        const custodianKeys = tweetnacl.box.keyPair();
        await db.account.createMany({ data: [
            { id: manager, encryptionMode: 'e2ee', ...createSignedAccountContentBinding(managerKeys.publicKey) },
            { id: custodian, encryptionMode: 'e2ee', ...createSignedAccountContentBinding(custodianKeys.publicKey) },
        ] });
        const team = await db.team.create({ data: { name: 'Retired controller recipient census' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: manager, role: 'admin' },
            { teamId: team.id, accountId: custodian, role: 'member' },
        ] });
        const controller = await seedCurrentProvisioner(custodian, homeId);
        await db.machineGrant.create({ data: { principalKind: 'account',
            machineId: controller.machineId, accountId: manager, accessLevel: 'admin', createdByAccountId: custodian,
        } });
        await db.machine.update({ where: { id: controller.machineId }, data: { revokedAt: new Date() } });

        const id = 'preset-census-retired-controller';
        const target = { homeId, owner: { kind: 'team' as const, teamId: team.id }, controller };
        await enrollPresetAccounts(manager, custodian);
        const census = await readReadyPresetRecipientCensus(manager, target);
        expect(census.recipients.map((recipient) => recipient.account.accountId)).toEqual([custodian, manager]);
        const sealed = await sealManagedMachinePresetContentV1({
            presetId: id, mode: 'e2ee', homeId, actor: null, content: { v: 1, name: 'Retired controller structural save', launch },
            recipientCensus: census.recipients, randomBytes: tweetnacl.randomBytes,
        });
        const saved = await requestPreset(manager, 'create', {
            ...target, id, contentEncryptionMode: 'e2ee', content: sealed.content, recipients: sealed.recipients,
        });

        expect(saved.statusCode, saved.body).toBe(200);
        expect(saved.json()).toMatchObject({ kind: 'saved', preset: {
            id, contentEncryptionMode: 'e2ee', recipients: [{ accountId: custodian }, { accountId: manager }],
        } });
    });

    it('saves an encrypted Team preset when a plain member joins before Create', async () => {
        const homeId = await getOrCreateServerIdentityId();
        const author = 'preset-mixed-mode-author';
        const peer = 'preset-mixed-mode-peer';
        const plainMember = 'preset-mixed-mode-plain';
        const team = await db.team.create({ data: { name: 'Mixed Account modes' } });
        await db.account.createMany({ data: [author, peer].map(id => ({
            id, encryptionMode: 'e2ee',
            ...createSignedAccountContentBinding(tweetnacl.box.keyPair().publicKey),
        })) });
        await db.account.create({ data: { id: plainMember, encryptionMode: 'plain' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: author, role: 'owner' },
            { teamId: team.id, accountId: peer, role: 'member' },
        ] });
        const keys = await enrollPresetAccounts(author, peer);
        const id = 'preset-mixed-account-modes';
        const controller = await seedCurrentProvisioner(author, homeId);
        const target = { homeId, owner: { kind: 'team' as const, teamId: team.id }, controller };
        const census = await readReadyPresetRecipientCensus(author, target);
        const sealed = await sealManagedMachinePresetContentV1({
            presetId: id, mode: 'e2ee', homeId, teamId: team.id,
            actor: { accountId: author, readXWingPublicKey: async () => keys.publicKey(author) },
            content: { v: 1, name: 'Mixed modes preset', launch },
            recipientCensus: census.recipients, randomBytes: tweetnacl.randomBytes,
        });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: plainMember, role: 'member' } });

        const saved = await requestPreset(author, 'create', { ...target, id, contentEncryptionMode: 'e2ee', ...sealed });
        expect(saved.statusCode, saved.body).toBe(200);
        expect(saved.json()).toMatchObject({ kind: 'saved', preset: { revision: 0 } });
        const row = await db.managedMachinePreset.findUniqueOrThrow({ where: { id } });
        expect(row.launch).toMatchObject({ recipients: sealed.recipients });
    });

    it('admits a mixed Team preset, refuses missing ready peers, and repairs after enrollment', async () => {
        const homeId = await getOrCreateServerIdentityId();
        const author = 'preset-partial-author';
        const ready = 'preset-partial-ready';
        const pending = 'preset-partial-pending';
        const team = await db.team.create({ data: { name: 'Mixed enrollment' } });
        await db.account.createMany({ data: [author, ready, pending].map(id => ({
            id, encryptionMode: 'e2ee',
            ...createSignedAccountContentBinding(tweetnacl.box.keyPair().publicKey),
        })) });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: author, role: 'owner' },
            ...[ready, pending].map(accountId => ({ teamId: team.id, accountId, role: 'member' as const })),
        ] });
        const keys = await enrollPresetAccounts(author, ready);
        const id = 'preset-mixed-enrollment';
        const controller = await seedCurrentProvisioner(author, homeId);
        const target = { homeId, owner: { kind: 'team' as const, teamId: team.id }, controller };
        const before = await readReadyPresetRecipientCensus(author, target);
        expect(before.recipients.map(row => row.account.accountId)).toEqual([author, pending, ready]);
        // Submit only the available recipients to exercise Home admission independently of the client policy.
        const content = { v: 1 as const, name: 'Mixed Team preset', launch };
        const sealed = await sealManagedMachinePresetContentV1({
            presetId: id, mode: 'e2ee', homeId, actor: null, teamId: team.id, content,
            recipientCensus: before.recipients.filter(row => row.account.accountId !== pending), randomBytes: tweetnacl.randomBytes,
        });
        const create = { ...target, id, contentEncryptionMode: 'e2ee', content: sealed.content };
        expect((await requestPreset(author, 'create', { ...create,
            recipients: sealed.recipients.filter(row => row.accountId !== ready) })).json()).toMatchObject({
            kind: 'refused', code: 'credential_unavailable',
        });
        const saved = await requestPreset(author, 'create', { ...create, recipients: sealed.recipients });
        expect(saved.statusCode, saved.body).toBe(200);
        expect.soft(saved.json()).toMatchObject({ kind: 'saved', skippedRecipientAccountIds: [pending],
            preset: { revision: 0 } });
        const replay = await requestPreset(author, 'create', { ...create, recipients: sealed.recipients });
        expect(replay.statusCode, replay.body).toBe(200);
        expect(replay.json()).toEqual({ kind: 'saved', preset: saved.json().preset });
        const unchanged = await requestPreset(author, 'update', { homeId, id, expectedRevision: 0, patch: {} });
        expect(unchanged.statusCode, unchanged.body).toBe(200);
        expect.soft(unchanged.json()).toMatchObject({ kind: 'saved', skippedRecipientAccountIds: [pending],
            preset: { revision: 0 } });
        const peerKeys = await enrollPresetAccounts(pending);
        const after = await readReadyPresetRecipientCensus(author, { ...target, presetId: id });
        const repaired = await rewrapManagedMachinePresetRecipientsV1({
            presetId: id, content: sealed.content,
            accountId: author, homeId, recipients: sealed.recipients, recipientCensus: after.recipients,
            openDataKey: bytes => keys.dataKey(author, bytes), readXWingPublicKey: async () => keys.publicKey(author),
            randomBytes: tweetnacl.randomBytes,
        });
        expect(repaired?.map(row => row.accountId)).toEqual([author, pending, ready]);
        const delivered = await requestPreset(author, 'update', { homeId, id, expectedRevision: 0,
            patch: { recipients: repaired } });
        expect(delivered.json()).toMatchObject({ kind: 'saved', preset: { revision: 1 } });
        expect(delivered.json()).not.toHaveProperty('skippedRecipientAccountIds');
        const reopened = await requestPreset(pending, 'get', { homeId, id });
        expect(reopened.statusCode, reopened.body).toBe(200);
        const { preset } = reopened.json();
        await expect(openManagedMachinePresetRecipientProjectionWithDataKeyV1({
            presetId: id, projection: projectManagedMachinePresetForRecipientV1({
                content: preset.content, recipients: preset.recipients, recipientAccountId: pending,
            }),
            openDataKey: bytes => peerKeys.dataKey(pending, bytes),
        })).resolves.toMatchObject(content);
    });

    describe('owed Team preset recipient repair', () => {
        async function createPresetWithOwedMember() {
            const homeId = await getOrCreateServerIdentityId();
            const id = randomUUID();
            const manager = `${id}-manager`;
            const custodian = `${id}-custodian`;
            const peer = `${id}-peer`;
            const newcomer = `${id}-newcomer`;
            await db.account.createMany({ data: [manager, custodian, peer, newcomer].map(id => ({ id })) });
            const keys = await enrollPresetAccounts(manager, custodian, peer, newcomer);
            const { id: teamId } = await db.team.create({ data: { name: 'Owed preset repair' } });
            await db.teamMembership.createMany({ data: [
                { teamId, accountId: manager, role: 'owner' },
                ...[custodian, peer].map(accountId => ({ teamId, accountId, role: 'member' as const })),
            ] });
            async function addController(machineId: string) {
                const installationId = `${machineId}-installation`;
                const installation = installationKeyPairFixture();
                await db.machine.create({ data: { id: machineId, accountId: custodian, metadata: '{}', installationId,
                    installationMlDsa65PublicKey: new Uint8Array(installation.publicKey),
                    installationXWingPublicKey: installationXWingPublicKeyFixture(installation.publicKey) } });
                await db.machineGrant.create({ data: { principalKind: 'account', machineId, accountId: manager,
                    accessLevel: 'admin', createdByAccountId: custodian } });
                return { machineId, installationId };
            }
            const controller = await addController(`${id}-controller`);
            const target = { homeId, owner: { kind: 'team' as const, teamId }, controller };
            const content = { v: 1 as const, name: 'Owed preset', launch };
            async function seal(body: typeof content) {
                const census = await readReadyPresetRecipientCensus(manager, target);
                return await sealManagedMachinePresetContentV1({
                    presetId: id, mode: 'e2ee', homeId, teamId, content: body, recipientCensus: census.recipients,
                    actor: null, randomBytes: tweetnacl.randomBytes,
                });
            }
            const sealed = await seal(content);
            const created = await requestPreset(manager, 'create', { ...target, id, contentEncryptionMode: 'e2ee', ...sealed });
            expect(created.statusCode, created.body).toBe(200);
            await db.teamMembership.create({ data: { teamId, accountId: newcomer, role: 'member' } });

            async function owedItems() {
                const app = createAuthenticatedTestApp();
                machinesRoutes(app);
                try {
                    const response = await app.inject({ method: 'GET', url: MACHINE_PRESET_OWED_RECIPIENT_CENSUS_PATH_V1,
                        headers: { 'x-test-user-id': manager } });
                    expect(response.statusCode).toBe(200);
                    return ManagedMachinePresetOwedRecipientCensusesV1Schema.parse(response.json()).items;
                } finally { await app.close(); }
            }
            async function readRepair() {
                const items = await owedItems();
                expect(items.map(item => item.id)).toEqual([id]);
                const item = items[0]!;
                const recipients = await rewrapManagedMachinePresetRecipientsV1({
                    presetId: item.id, homeId: item.homeId, content: item.content,
                    accountId: manager, recipients: item.recipients, recipientCensus: item.census.recipients,
                    openDataKey: bytes => keys.dataKey(manager, bytes),
                    readXWingPublicKey: async () => keys.publicKey(manager), randomBytes: tweetnacl.randomBytes,
                });
                if (!recipients) throw new Error('Expected the owed census to produce a recipient repair');
                return { item, recipients };
            }
            async function update(item: Awaited<ReturnType<typeof readRepair>>['item'], patch: object) {
                return await requestPreset(manager, 'update', { homeId: item.homeId, id: item.id,
                    expectedRevision: item.expectedRevision, patch });
            }
            async function readStored() {
                const row = await db.managedMachinePreset.findUniqueOrThrow({ where: { id } });
                return { ...readStoredOpaquePresetLaunch(row.launch), revision: row.revision };
            }
            return { homeId, id, manager, custodian, peer, newcomer, teamId, controller, keys, content,
                addController, seal, owedItems, readRepair, update, readStored };
        }

        // Recreate the persisted recipient readiness of an E2EE Account awaiting enrollment.
        async function clearRecipientEnrollment(accountId: string) {
            const dbNull = getActivePrismaRuntime().DbNull;
            await db.account.update({ where: { id: accountId }, data: {
                pqSigningPublicKey: null, xWingContentPublicKey: null, pqEnrollmentIncumbentSignature: null,
                pqEnrollmentPossessionSignature: null, pqEnrollmentPredecessorInstallations: dbNull,
                pqRecoveryHistoryCapsule: null, pqRecoveryRotationProofV1: dbNull,
            } });
        }

        it.each(['custodian without enrollment', 'peer without enrollment', 'custodian turned encryption off'] as const)(
            'delivers the owed key and keeps stored copies with a %s',
            async (scenario) => {
                const fixture = await createPresetWithOwedMember();
                const { homeId, id, custodian, peer, newcomer, controller, keys, content } = fixture;
                const withoutKey = scenario === 'peer without enrollment' ? [peer]
                    : scenario === 'custodian without enrollment' ? [custodian, peer] : [custodian];
                for (const accountId of withoutKey) {
                    if (scenario === 'custodian turned encryption off') {
                        await db.account.update({ where: { id: accountId }, data: { encryptionMode: 'plain' } });
                    } else {
                        await clearRecipientEnrollment(accountId);
                    }
                }
                const before = await fixture.readStored();
                const resolveStart = (revision: number) => requestPreset(custodian, 'resolve-acquire', { homeId, id, revision, controller });
                expect((await resolveStart(before.revision)).json()).toMatchObject({ kind: 'resolved', controller });

                const repair = await fixture.readRepair();
                for (const accountId of withoutKey) {
                    expect(repair.item.census.recipients.find(row => row.account.accountId === accountId)).toMatchObject({
                        envelopeStatus: 'stale',
                        readiness: { status: 'unavailable', reason: scenario === 'custodian turned encryption off'
                            ? 'plain_account' : 'encryption_setup_required' },
                    });
                    expect(repair.recipients.some(recipient => recipient.accountId === accountId)).toBe(false);
                }
                expect(repair.recipients.some(recipient => recipient.accountId === newcomer)).toBe(true);
                // Even the original stored bytes may only be retained by Home.
                const retained = before.recipients.filter(recipient => withoutKey.includes(recipient.accountId));
                expect(retained.map(recipient => recipient.accountId).sort()).toEqual([...withoutKey].sort());
                const injected = await fixture.update(repair.item, { recipients: [...repair.recipients, ...retained] });
                expect(injected.json()).toEqual({ kind: 'refused', code: 'credential_unavailable' });
                const saved = await fixture.update(repair.item, { recipients: repair.recipients });
                expect(saved.statusCode, saved.statusCode === 200 ? undefined : saved.body).toBe(200);
                const after = await fixture.readStored();
                expect(after.revision).toBe(before.revision + 1);
                expect(isDeepStrictEqual(after.content, before.content), 'Stored content is unchanged').toBe(true);
                const storedKeyless = after.recipients.filter(recipient => withoutKey.includes(recipient.accountId));
                expect(isDeepStrictEqual(storedKeyless, retained), 'Stored envelopes for keyless members are unchanged').toBe(true);
                const response = saved.json();
                expect(response.kind).toBe('saved');
                expect(isDeepStrictEqual(response.preset.recipients, after.recipients), 'Response matches stored recipients').toBe(true);
                const open = (accountId: string, stored: typeof after, recipientKeys = keys) =>
                    openManagedMachinePresetRecipientProjectionWithDataKeyV1({
                        presetId: id, projection: projectManagedMachinePresetForRecipientV1({ ...stored, recipientAccountId: accountId }),
                        openDataKey: bytes => recipientKeys.dataKey(accountId, bytes),
                    });
                await expect(open(newcomer, after)).resolves.toMatchObject(content);
                for (const accountId of withoutKey) await expect(open(accountId, after)).resolves.toMatchObject(content);
                expect((await resolveStart(after.revision)).json()).toMatchObject({ kind: 'resolved', controller });
                expect(await fixture.owedItems()).toEqual([]);

                if (scenario === 'custodian without enrollment') {
                    const currentKeys = await enrollPresetAccounts(custodian);
                    const nextRepair = await fixture.readRepair();
                    expect(nextRepair.item.census.recipients.find(row => row.account.accountId === custodian)).toMatchObject({
                        readiness: { status: 'available' }, envelopeStatus: 'stale',
                    });
                    const delivered = await fixture.update(nextRepair.item, { recipients: nextRepair.recipients });
                    expect(delivered.statusCode, delivered.statusCode === 200 ? undefined : delivered.body).toBe(200);
                    const reenrolled = await fixture.readStored();
                    await expect(open(custodian, reenrolled, currentKeys)).resolves.toMatchObject(content);
                    expect(isDeepStrictEqual(
                        reenrolled.recipients.find(recipient => recipient.accountId === peer),
                        retained.find(recipient => recipient.accountId === peer),
                    ), 'The still-keyless peer retains its stored envelope').toBe(true);
                    expect(await fixture.owedItems()).toEqual([]);
                }
            },
        );

        it('removes a departed member from the stored preset during owed repair', async () => {
            const fixture = await createPresetWithOwedMember();
            const { teamId, peer, newcomer } = fixture;
            expect((await fixture.readStored()).recipients.some(recipient => recipient.accountId === peer)).toBe(true);
            await db.teamMembership.deleteMany({ where: { teamId, accountId: peer } });
            const { item, recipients } = await fixture.readRepair();
            const saved = await fixture.update(item, { recipients });
            expect(saved.statusCode, saved.statusCode === 200 ? undefined : saved.body).toBe(200);
            const storedIds = (await fixture.readStored()).recipients.map(recipient => recipient.accountId);
            expect(storedIds).toContain(newcomer);
            expect(storedIds).not.toContain(peer);
        });

        it('refuses owed repair that leaves out a current member with a key', async () => {
            const fixture = await createPresetWithOwedMember();
            const { item, recipients } = await fixture.readRepair();
            const before = await fixture.readStored();
            expect(recipients.some(recipient => recipient.accountId === fixture.peer)).toBe(true);
            const omitted = await fixture.update(item, { recipients: recipients.filter(recipient => recipient.accountId !== fixture.peer) });
            expect(omitted.json()).toEqual({ kind: 'refused', code: 'credential_unavailable' });
            expect(isDeepStrictEqual(await fixture.readStored(), before), 'The refused update preserves the stored preset').toBe(true);
        });

        it('still requires the custodian envelope with new content or a different controller', async () => {
            const fixture = await createPresetWithOwedMember();
            await db.account.update({ where: { id: fixture.custodian }, data: { encryptionMode: 'plain' } });
            const { item, recipients } = await fixture.readRepair();
            const before = await fixture.readStored();
            const replacement = await fixture.seal({ ...fixture.content, name: 'Replacement' });
            const controller = await fixture.addController(`${fixture.id}-other-controller`);
            for (const patch of [replacement, { controller, recipients }]) {
                expect((await fixture.update(item, patch)).json()).toEqual({ kind: 'refused', code: 'credential_unavailable' });
            }
            expect(isDeepStrictEqual(await fixture.readStored(), before), 'The refused update preserves the stored preset').toBe(true);
        });
    });

    it('seals a new Team preset revision to current principals after its author leaves', async () => {
        const homeId = await getOrCreateServerIdentityId();
        const author = 'preset-team-former-author';
        const manager = 'preset-team-current-manager';
        const authorKeys = tweetnacl.box.keyPair();
        const managerKeys = tweetnacl.box.keyPair();
        await db.account.createMany({ data: [
            { id: author, encryptionMode: 'e2ee', ...createSignedAccountContentBinding(authorKeys.publicKey) },
            { id: manager, encryptionMode: 'e2ee', ...createSignedAccountContentBinding(managerKeys.publicKey) },
        ] });
        const team = await db.team.create({ data: { name: 'Current Team preset recipients' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: author, role: 'owner' },
            { teamId: team.id, accountId: manager, role: 'admin' },
        ] });
        const controller = await seedCurrentProvisioner(manager, homeId);
        await db.machineGrant.create({ data: { principalKind: 'account',
            machineId: controller.machineId, accountId: author, accessLevel: 'admin', createdByAccountId: manager,
        } });
        const id = 'preset-team-current-principals';
        const createTarget = { homeId, owner: { kind: 'team' as const, teamId: team.id }, controller };
        const target = { ...createTarget, presetId: id };
        await enrollPresetAccounts(author, manager);
        const initialCensus = await readReadyPresetRecipientCensus(author, createTarget);
        const initial = await sealManagedMachinePresetContentV1({
            presetId: id, mode: 'e2ee', homeId, actor: null, content: { v: 1, name: 'Former author revision', launch },
            recipientCensus: initialCensus.recipients, randomBytes: tweetnacl.randomBytes,
        });
        expect((await requestPreset(author, 'create', {
            homeId, id, owner: target.owner, controller, contentEncryptionMode: 'e2ee',
            content: initial.content, recipients: initial.recipients,
        })).statusCode).toBe(200);

        await db.teamMembership.update({ where: { teamId_accountId: { teamId: team.id, accountId: author } },
            data: { status: 'suspended' } });

        // A content revision has a fresh DEK, so it asks the structural census
        // rather than the persisted-row repair census that reports prepared envelopes.
        const managerCensus = await readReadyPresetRecipientCensus(manager, createTarget);
        expect(managerCensus.recipients.map((recipient) => recipient.account.accountId)).toEqual([manager]);
        const revised = await sealManagedMachinePresetContentV1({
            presetId: id, mode: 'e2ee', homeId, actor: null, content: { v: 1, name: 'Current manager revision', launch },
            recipientCensus: managerCensus.recipients, randomBytes: tweetnacl.randomBytes,
        });
        expect((await requestPreset(manager, 'update', { homeId, id, expectedRevision: 0,
            patch: { content: revised.content, recipients: revised.recipients } })).json()).toMatchObject({
            kind: 'saved', preset: { revision: 1, recipients: [{ accountId: manager }] },
        });
        expect((await db.managedMachinePreset.findUniqueOrThrow({ where: { id } })).launch).toMatchObject({
            recipients: [{ accountId: manager }],
        });
    });

    it('settles a fresh Account-sealed copy through the existing opaque acquisition report', async () => {
        const accountId = 'preset-scoped-copy-owner';
        const homeId = await getOrCreateServerIdentityId();
        const accountKeys = tweetnacl.box.keyPair();
        await db.account.create({ data: { id: accountId, encryptionMode: 'e2ee',
            ...createSignedAccountContentBinding(accountKeys.publicKey) } });
        const id = 'preset-scoped-copy';
        const owner = { kind: 'account' as const, accountId };
        const recipientKeys = await enrollPresetAccounts(accountId);
        const census = await readReadyPresetRecipientCensus(accountId, { homeId, owner });
        const opened = { v: 1 as const, name: 'Private preset', launch };
        const seal = { presetId: id, mode: 'e2ee' as const, homeId, actor: null, content: opened, randomBytes: tweetnacl.randomBytes };
        const original = await sealManagedMachinePresetContentV1({ ...seal, recipientCensus: census.recipients });
        const saved = await requestPreset(accountId, 'create', { homeId, id, owner, contentEncryptionMode: 'e2ee', ...original });
        expect(saved.statusCode, saved.body).toBe(200);
        const currentCensus = await readReadyPresetRecipientCensus(accountId, { homeId, owner, presetId: id });
        const copyDataKey = tweetnacl.randomBytes(32);
        const copy = await sealManagedMachinePresetContentV1({ ...seal, copyDataKey, recipientCensus: currentCensus.recipients });
        const requestId = 'preset-scoped-copy-request';
        const managed = await admitManagedAcquire({ requesterAccountId: accountId, custodianAccountId: accountId,
            requestEnvelopeDigest: 'preset-scoped-copy-digest', input: { requestId, continuationPresent: false,
                input: { selection: { kind: 'preset', homeId, id, revision: 0 }, retention: { kind: 'until-delete' },
                    wakeOnAcceptedMessage: false, presetContentOverride: { content: copy.content } } } });
        if (!('presetContent' in managed) || 'launch' in managed.machine) throw new Error('Expected opaque acquisition');
        expect(managed.presetContentOverride).toEqual({ content: copy.content });
        const correlation = { homeId, requestId, managedId: managed.machine.id,
            expectedIntentRevision: managed.machine.intentRevision };
        await submitManagedAcquire(correlation);
        const nativeResult = { kind: 'bound' as const, resource: {
            contributionRef: launch.provider, schemaVersion: 1, value: { id: 'private-scoped-copy-native-resource' },
        } };
        const report = prepareManagedOpaquePresetReportV1({
            machine: managed.machine, content: copy.content, recipients: copy.recipients,
            opened, accountId, dataKey: copyDataKey, randomBytes: tweetnacl.randomBytes, nativeResult,
        });
        if (!report) throw new Error('Expected scoped acquisition report');
        await reportManagedAcquire({ ...correlation, result: { kind: 'bound' }, presetContent: report.content,
            presetRecipients: [...copy.recipients] });
        const snapshot = await db.managedMachine.findUniqueOrThrow({ where: { id: managed.machine.id } });
        expect(snapshot.admittedInput).not.toHaveProperty('presetContentOverride');
        expect(snapshot.resource).toBeNull();
        expect(JSON.stringify(snapshot)).not.toContain('private-scoped-copy-native-resource');
        const projection = { content: report.content, recipientEnvelope: copy.recipients[0]!.envelope };
        await expect(openManagedMachinePresetRecipientProjectionWithDataKeyV1({ presetId: id, projection,
            openDataKey: async () => copyDataKey.slice() })).resolves.toMatchObject({ nativeResult });
        const read = await getManagedMachine({ actorAccountId: accountId, input: { homeId, managedId: managed.machine.id } });
        expect(read).toMatchObject({ presetContent: projection });
        expect(await openManagedMachinePresetRecipientProjectionWithDataKeyV1({ presetId: id, projection,
            openDataKey: encrypted => recipientKeys.dataKey(accountId, encrypted) })).toMatchObject({ nativeResult });
        expect(await openManagedMachinePresetRecipientProjectionWithDataKeyV1({ presetId: id, openDataKey: encrypted => recipientKeys.dataKey(accountId, encrypted),
            projection: { ...projection, recipientEnvelope: original.recipients[0]!.envelope } })).toBeNull();
    });

    it('admits encrypted preset content as an opaque structural row and replays the same envelope', async () => {
        const accountId = 'preset-opaque-admission-owner';
        const homeId = await getOrCreateServerIdentityId();
        const accountKeys = tweetnacl.box.keyPair();
        await db.account.create({ data: { id: accountId, encryptionMode: 'e2ee', ...createSignedAccountContentBinding(accountKeys.publicKey) } });
        const id = 'preset-opaque-admission';
        const recipientKeys = await enrollPresetAccounts(accountId);
        const census = await readReadyPresetRecipientCensus(accountId, {
            homeId, owner: { kind: 'account', accountId },
        });
        expect(census.contentEncryptionMode).toBe('e2ee');
        const sealed = await sealManagedMachinePresetContentV1({
            presetId: id,
            mode: 'e2ee', homeId, actor: null,
            content: { v: 1, name: 'Private E2EE preset', launch },
            recipientCensus: census.recipients,
            randomBytes: tweetnacl.randomBytes,
        });
        const saved = await requestPreset(accountId, 'create', {
            homeId, id, owner: { kind: 'account', accountId }, contentEncryptionMode: 'e2ee',
            content: sealed.content, recipients: sealed.recipients,
        });
        expect(saved.statusCode, saved.body).toBe(200);
        const enrollmentIdentity = {
            kind: 'dedicatedDaemonUser' as const, username: 'happier' as const, serviceMode: 'user' as const,
            role: 'server' as const, adminAccessAtCreation: 'ask' as const,
            administrator: { username: 'private-preset-administrator' },
        };
        const presetContentOverride = createManagedMachinePresetAcquireOverrideV1({
            presetId: id,
            mode: 'e2ee',
            projection: { content: sealed.content, recipientEnvelope: sealed.recipients[0]!.envelope },
            accountId,
            dataKey: await recipientKeys.dataKey(accountId, sealed.recipients[0]!.envelope.encryptedDataKey),
            launchName: 'Private allocation name',
            enrollmentIdentity,
            randomBytes: tweetnacl.randomBytes,
        });
        if (!presetContentOverride) throw new Error('Expected opaque acquire override');

        const request = {
            custodianAccountId: accountId, requesterAccountId: accountId,
            requestEnvelopeDigest: 'opaque-admission-envelope',
            input: { requestId: 'opaque-admission-request', continuationPresent: false, input: {
                selection: { kind: 'preset' as const, homeId, id, revision: 0 },
                retention: { kind: 'until-delete' as const }, wakeOnAcceptedMessage: false,
                presetContentOverride,
            } },
        };
        const admitted = await admitManagedAcquire(request);
        expect(admitted).toMatchObject({ presetContent: { content: sealed.content, recipients: sealed.recipients }, presetContentOverride, replayed: false,
            machine: { id: expect.any(String), preset: { id, revision: 0 }, retention: { kind: 'until-delete' } } });
        expect(admitted.machine).not.toHaveProperty('launch');
        expect(admitted.machine).not.toHaveProperty('machineSetup');
        expect(admitted.machine).not.toHaveProperty('reviewedFacts');
        expect(admitted.machine).not.toHaveProperty('enrollmentIdentity');

        const row = await db.managedMachine.findUniqueOrThrow({ where: { id: admitted.machine.id } });
        expect(row.launch).toEqual({ contentEncryptionMode: 'e2ee', content: sealed.content, recipients: sealed.recipients });
        expect(JSON.stringify(row)).not.toContain('Private E2EE preset');
        expect(JSON.stringify(row)).not.toContain('Launch guest');
        expect(JSON.stringify(row)).not.toContain('Private allocation name');
        expect(JSON.stringify(row)).not.toContain('private-preset-administrator');
        expect(row.reviewedFacts).toBeNull();
        expect(row.machineSetup).toBeNull();
        expect(row.admittedInput).not.toHaveProperty('presetContent');

        const replayOverride = createManagedMachinePresetAcquireOverrideV1({
            presetId: id,
            mode: 'e2ee',
            projection: { content: sealed.content, recipientEnvelope: sealed.recipients[0]!.envelope },
            accountId,
            dataKey: await recipientKeys.dataKey(accountId, sealed.recipients[0]!.envelope.encryptedDataKey),
            launchName: 'Conflicting retry name',
            enrollmentIdentity: { kind: 'existingUser', role: 'adopted' },
            randomBytes: tweetnacl.randomBytes,
        });
        if (!replayOverride) throw new Error('Expected opaque retry override');
        const replay = await admitManagedAcquire({ ...request, input: { ...request.input, input: {
            ...request.input.input, presetContentOverride: replayOverride,
        } } });
        expect(replay).toMatchObject({ replayed: true, machine: { id: admitted.machine.id },
            presetContent: { content: sealed.content, recipients: sealed.recipients }, presetContentOverride });
        expect(replay.machine).not.toHaveProperty('launch');

        const { result: read, ...transactions } = await captureSqliteTransactionModes('ManagedMachine', () =>
            getManagedMachine({ actorAccountId: accountId, input: { homeId, managedId: admitted.machine.id } }));
        expect(read).toMatchObject({ machine: { id: admitted.machine.id, preset: { id, revision: 0 } },
            presetContent: { content: sealed.content, recipientEnvelope: sealed.recipients[0]!.envelope } });
        expect(read).not.toHaveProperty('recipients');
        expect(read).not.toHaveProperty('machine.launch');
        console.info('managed-machine-read-modes', transactions);
        expect(transactions).toEqual({ readSnapshots: 1, writeTransactions: 0 });

        const listed = await listManagedMachines({ actorAccountId: accountId, input: { homeId } });
        expect(listed.machines).toEqual(expect.arrayContaining([expect.objectContaining({
            machine: expect.objectContaining({ id: admitted.machine.id }),
            presetContent: expect.objectContaining({ content: sealed.content, recipientEnvelope: sealed.recipients[0]!.envelope }),
        })]));
        const listedOpaque = listed.machines.find((machine) => 'machine' in machine && machine.machine.id === admitted.machine.id);
        expect(listedOpaque).toBeDefined();
        expect(listedOpaque).not.toHaveProperty('recipients');

        const correlation = { homeId, managedId: admitted.machine.id, expectedIntentRevision: admitted.machine.intentRevision,
            requestId: request.input.requestId };
        await submitManagedAcquire(correlation);
        // Account retirement still needs the retained allocation/custody fact,
        // but the Home must not open this preset's provider or setup to find it.
        const dependencies = await inTx(tx => readManagedResourceDependenciesInTx(tx, { kind: 'account', accountId }));
        expect(dependencies).toEqual(expect.arrayContaining([expect.objectContaining({
            managedId: admitted.machine.id,
            homeId,
            custodianAccountId: accountId,
            opaquePreset: true,
        })]));
        const dependency = dependencies.find(candidate => candidate.managedId === admitted.machine.id);
        expect(dependency).not.toHaveProperty('provider');
        const nativeResult = { kind: 'bound' as const, resource: {
            contributionRef: launch.provider, schemaVersion: 1,
            value: { namespace: 'private-team-namespace', transport: 'private-transport', backendId: 'private-backend-id' },
        } };
        const observation = {
            observedAt: 123, availability: 'present' as const, power: 'running' as const, storage: 'retained' as const,
            size: { cpuCores: 8, memoryBytes: 34_359_738_368 },
            prices: [{ amount: '12.34', currency: 'USD', unit: 'month', source: 'private-plan', observedAt: 123 }],
            nativeCause: { localCause: 'native_command_failed' as const, command: 'create' as const,
                exitCode: 1, stderr: '/private/namespace/backend' },
        };
        const snapshotContent = replaceManagedMachinePresetLaunchNameV1({
            presetId: id,
            mode: 'e2ee',
            content: presetContentOverride.content,
            recipients: sealed.recipients,
            accountId,
            dataKey: await recipientKeys.dataKey(accountId, sealed.recipients[0]!.envelope.encryptedDataKey),
            launchName: 'Daemon final private name',
            reviewedFacts: {
                launch: { ...launch, name: 'Daemon final private name' }, optionStatus: 'current', prerequisites: [],
                billing: { location: 'local', stoppedBilling: 'not-billed' }, retentionCapabilities: { supportedIntents: ['delete'] },
                retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            },
            nativeResult,
            observation,
            randomBytes: tweetnacl.randomBytes,
        });
        if (!snapshotContent) throw new Error('Expected resealed controller snapshot');
        const report = { ...correlation, result: { kind: 'bound' as const } };
        // The outer report is structural only. Provider-native values must be
        // sealed in presetContent, not accepted because a daemon chose not to send them.
        await expect(reportManagedAcquire({ ...correlation, result: nativeResult, presetContent: snapshotContent, observation }))
            .rejects.toThrow();
        await expect(reportManagedAcquire({ ...report, presetContent: { t: 'plain', v: {} } }))
            .rejects.toMatchObject({ code: 'account_mode_mismatch' });
        await reportManagedAcquire({ ...report, presetContent: snapshotContent,
            observation: { observedAt: observation.observedAt, availability: observation.availability,
                power: observation.power, storage: observation.storage } });
        const snapshotted = await db.managedMachine.findUniqueOrThrow({ where: { id: admitted.machine.id } });
        expect(snapshotted.launch).toEqual({ contentEncryptionMode: 'e2ee', content: snapshotContent, recipients: sealed.recipients });
        expect(snapshotted.admittedInput).not.toHaveProperty('presetContentOverride');
        expect(snapshotted.resource).toBeNull();
        expect(snapshotted.nativeOperationRef).toBeNull();
        expect(snapshotted.recovery).toBeNull();
        expect(snapshotted.observation).toEqual({ observedAt: observation.observedAt, availability: observation.availability,
            power: observation.power, storage: observation.storage });
        expect(JSON.stringify(snapshotted)).not.toContain('private-team-namespace');
        expect(JSON.stringify(snapshotted)).not.toContain('private-transport');
        expect(JSON.stringify(snapshotted)).not.toContain('private-backend-id');
        expect(JSON.stringify(snapshotted)).not.toContain('/private/namespace/backend');
        const afterSnapshot = await getManagedMachine({ actorAccountId: accountId,
            input: { homeId, managedId: admitted.machine.id } });
        expect(afterSnapshot).toMatchObject({ presetContent: { content: snapshotContent,
            recipientEnvelope: sealed.recipients[0]!.envelope } });
        if (!('machine' in afterSnapshot)) throw new Error('Expected opaque snapshot');
        expect(afterSnapshot.machine).not.toHaveProperty('resource');
        expect(afterSnapshot.machine).not.toHaveProperty('nativeOperationRef');
        expect(afterSnapshot.machine).not.toHaveProperty('recovery');
        expect(afterSnapshot.machine.observation).toEqual({ observedAt: observation.observedAt, availability: observation.availability,
            power: observation.power, storage: observation.storage });
        const postReportDependency = (await inTx(tx => readManagedResourceDependenciesInTx(tx, { kind: 'account', accountId })))
            .find(candidate => candidate.managedId === admitted.machine.id);
        expect(postReportDependency).toBeDefined();
        expect(postReportDependency).not.toHaveProperty('resource');
        expect(postReportDependency).not.toHaveProperty('nativeOperationRef');
        expect(postReportDependency).not.toHaveProperty('recovery');

        // A preset resize never sends the private requested size through Home.
        // The same server control owner still rejects the one-off wire arm when
        // its persisted row is opaque.
        await expect(admitManagedControl({ actorAccountId: accountId, custodianAccountId: accountId, input: {
            action: 'machines.managed.resize', requestId: 'opaque-raw-resize',
            input: { homeId, managedId: admitted.machine.id, size: { cpuCores: 16, memoryBytes: 68_719_476_736 } },
        } })).rejects.toMatchObject({ code: 'invalid_request' });

        const resizeOverride = createManagedMachinePresetResizeOverrideV1({
            presetId: id,
            mode: 'e2ee',
            projection: { content: snapshotContent, recipientEnvelope: sealed.recipients[0]!.envelope },
            accountId,
            dataKey: await recipientKeys.dataKey(accountId, sealed.recipients[0]!.envelope.encryptedDataKey),
            size: { cpuCores: 16, memoryBytes: 68_719_476_736 },
            randomBytes: tweetnacl.randomBytes,
        });
        if (!resizeOverride) throw new Error('Expected opaque resize override');
        const resizeAdmission = await admitManagedControl({ actorAccountId: accountId, custodianAccountId: accountId, input: {
            action: 'machines.managed.resize', requestId: 'opaque-sealed-resize',
            input: { homeId, managedId: admitted.machine.id, presetContentOverride: resizeOverride },
        } });
        expect(resizeAdmission).toMatchObject({ replayed: false, presetContentOverride: resizeOverride });
        expect(JSON.stringify(await db.managedMachine.findUniqueOrThrow({ where: { id: admitted.machine.id } })))
            .not.toContain('68719476736');

        const resizeSnapshot = replaceManagedMachinePresetLaunchNameV1({
            presetId: id,
            mode: 'e2ee',
            content: resizeOverride.content,
            recipients: sealed.recipients,
            accountId,
            dataKey: await recipientKeys.dataKey(accountId, sealed.recipients[0]!.envelope.encryptedDataKey),
            launchName: 'Daemon final private name',
            nativeControlResult: {
                kind: 'resize',
                result: { kind: 'unknown', code: 'private_resize_unknown', nativeCause: {
                    localCause: 'native_command_failed', command: 'update', exitCode: 1, stderr: '/private/resize/diagnostic',
                } },
            },
            randomBytes: tweetnacl.randomBytes,
        });
        if (!resizeSnapshot) throw new Error('Expected opaque resize snapshot');
        const resizeReport = {
            homeId,
            managedId: admitted.machine.id,
            requestId: 'opaque-sealed-resize',
        };
        const where = { id: admitted.machine.id };
        const beforeResizeReport = await db.managedMachine.findUniqueOrThrow({ where });
        const app = createAuthenticatedTestApp();
        machinesRoutes(app);
        try {
            const invalidResize = await app.inject({ method: 'POST', url: '/v1/machines/managed/controller/report-resize',
                headers: { 'x-test-user-id': accountId }, payload: { ...resizeReport,
                    result: { kind: 'unknown', code: 'private_resize_unknown', nativeCause: {
                        localCause: 'native_command_failed', command: 'update', exitCode: 1, stderr: '/private/resize/diagnostic',
                    } },
                    presetContent: resizeSnapshot,
                } });
            expect(invalidResize.statusCode).toBe(400);
            expect(await db.managedMachine.findUniqueOrThrow({ where })).toEqual(beforeResizeReport);
        } finally { await app.close(); }
        await reportManagedResize({ ...resizeReport, result: { kind: 'unknown' }, presetContent: resizeSnapshot,
            observation: { observedAt: 124, availability: 'present', power: 'running', storage: 'retained' } });
        const resized = await db.managedMachine.findUniqueOrThrow({ where });
        expect(resized.launch).toEqual({ contentEncryptionMode: 'e2ee', content: resizeSnapshot, recipients: sealed.recipients });
        expect(resized.resource).toBeNull();
        expect(resized.nativeOperationRef).toBeNull();
        expect(resized.recovery).toBeNull();
        expect(JSON.stringify(resized)).not.toContain('private_resize_unknown');
        expect(JSON.stringify(resized)).not.toContain('/private/resize/diagnostic');

        // The control admission remains durable for replay but not visible to
        // a later context once the controller has incorporated it in content.
        const settledReplay = await admitManagedControl({ actorAccountId: accountId, custodianAccountId: accountId, input: {
            action: 'machines.managed.resize', requestId: 'opaque-sealed-resize',
            input: { homeId, managedId: admitted.machine.id, presetContentOverride: resizeOverride },
        } });
        expect(settledReplay).toMatchObject({ replayed: true });
        expect(settledReplay).not.toHaveProperty('presetContentOverride');
    });

    it('accepts a late opaque Delete report after custody settled without restoring its old private snapshot', async () => {
        const accountId = 'preset-late-delete-owner';
        const homeId = await getOrCreateServerIdentityId();
        await db.account.create({ data: { id: accountId, encryptionMode: 'plain', publicKey: null } });
        const presetId = 'preset-late-delete';
        const content = { t: 'plain' as const, v: { v: 1 as const, name: 'Settled private snapshot', launch } };
        const lateContent = { t: 'plain' as const, v: { v: 1 as const, name: 'Old accepted private snapshot', launch } };
        const envelope = { contentEncryptionMode: 'plain', content, recipients: [] };
        await db.managedMachinePreset.create({ data: { id: presetId, homeId, custodianAccountId: accountId,
            name: '', launch: envelope } });
        const managedId = 'preset-late-delete-resource';
        const requestId = 'preset-late-delete-request';
        const request = { action: 'machines.managed.delete', requestId,
            input: { homeId, managedId, intent: 'delete', when: 'now', expectedRevision: 0, reviewedDependencies: true } };
        const observation = { observedAt: 2, availability: 'absent' as const, power: 'unknown' as const, storage: 'unknown' as const };
        const row = await db.managedMachine.create({ data: { id: managedId, homeId, custodianAccountId: accountId,
            presetId, presetRevision: 0, launch: envelope, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            allocation: 'confirmed-absent', desired: 'delete', desiredWhen: 'now', intentRevision: 1,
            admittedActionRequestId: 'preset-late-delete-create', admittedInput: { currentAdmission: { kind: 'control', request } },
            observation } });
        const report = { homeId, managedId, requestId, expectedIntentRevision: 1,
            result: { kind: 'accepted' as const }, presetContent: lateContent,
            observation: { ...observation, observedAt: 1, availability: 'present' as const } };
        await reportManagedIntent(report);
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } })).toEqual(row);
        await reportManagedIntent({ ...report, observation: { ...observation, observedAt: 3 } });
        const updated = await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } });
        expect(updated).toMatchObject({ launch: envelope, allocation: 'confirmed-absent', nativeOperationRef: null,
            cleanup: null, observation: { ...observation, observedAt: 3 }, admittedInput: row.admittedInput });
    });

    it('replays an opaque admission from its retained row after the controller is no longer available', async () => {
        const accountId = 'preset-opaque-replay-owner';
        const homeId = await getOrCreateServerIdentityId();
        await db.account.create({ data: { id: accountId, publicKey: null, encryptionMode: 'plain' } });
        const controller = await seedCurrentProvisioner(accountId, homeId);
        const presetId = 'preset-opaque-replay';
        const content = { t: 'plain' as const, v: { v: 1 as const, name: 'Replay-safe private preset', launch } };
        const saved = await requestPreset(accountId, 'create', {
            homeId,
            id: presetId,
            owner: { kind: 'account', accountId },
            controller,
            contentEncryptionMode: 'plain',
            content,
            recipients: [],
        });
        expect(saved.statusCode, saved.body).toBe(200);
        const presetContentOverride = createManagedMachinePresetAcquireOverrideV1({
            presetId, mode: 'plain', projection: { content, recipientEnvelope: null },
            enrollmentIdentity: { kind: 'guestProcess', role: 'sandbox' },
        });
        if (!presetContentOverride) throw new Error('Expected opaque replay override');

        const request = {
            custodianAccountId: accountId,
            requesterAccountId: accountId,
            requestEnvelopeDigest: 'opaque-replay-controller-digest',
            input: {
                requestId: 'opaque-replay-controller-request',
                continuationPresent: false,
                input: {
                    selection: { kind: 'preset' as const, homeId, id: presetId, revision: 0 },
                    controller,
                    retention: { kind: 'until-delete' as const },
                    wakeOnAcceptedMessage: false,
                    presetContentOverride,
                },
            },
        };
        const admitted = await admitManagedAcquire(request);
        await db.machine.update({ where: { id: controller.machineId }, data: { installationId: 'controller-replaced-after-admission' } });

        await expect(admitManagedAcquire(request)).resolves.toMatchObject({
            replayed: true,
            machine: { id: admitted.machine.id },
            presetContent: { content, recipients: [] },
        });
    });

    it('resolves an encrypted setup preset for an ordinary Machine without carrying setup through Home', async () => {
        const accountId = 'preset-opaque-setup-owner';
        const homeId = await getOrCreateServerIdentityId();
        const accountKeys = tweetnacl.box.keyPair();
        await db.account.create({ data: { id: accountId, encryptionMode: 'e2ee', ...createSignedAccountContentBinding(accountKeys.publicKey) } });
        const target = await seedCurrentProvisioner(accountId, homeId);
        const presetId = 'preset-opaque-setup';
        const recipientKeys = await enrollPresetAccounts(accountId);
        const census = await readReadyPresetRecipientCensus(accountId, {
            homeId, owner: { kind: 'account', accountId },
        });
        const setup = { scripts: [{ body: 'echo private setup' }] };
        const sealed = await sealManagedMachinePresetContentV1({
            presetId,
            mode: 'e2ee', homeId, actor: null,
            content: { v: 1, name: 'Private setup preset', setup },
            recipientCensus: census.recipients,
            randomBytes: tweetnacl.randomBytes,
        });
        const saved = await requestPreset(accountId, 'create', {
            homeId, id: presetId, owner: { kind: 'account', accountId }, contentEncryptionMode: 'e2ee',
            content: sealed.content, recipients: sealed.recipients,
        });
        expect(saved.statusCode, saved.body).toBe(200);

        const resolved = await resolveMachineSetup({ actorAccountId: accountId, custodianAccountId: accountId,
            input: { homeId, machineId: target.machineId, sources: [
                { kind: 'accountPresetOpaque' as const, presetId, presetRevision: 0, contentEncryptionMode: 'e2ee' },
                { kind: 'direct' as const, setup: {} },
            ] } });

        expect(resolved).toEqual({ sources: [
            { kind: 'accountPresetOpaque', presetId, presetRevision: 0, setupRevision: 0, contentEncryptionMode: 'e2ee',
                presetContent: { content: sealed.content, recipientEnvelope: sealed.recipients[0]!.envelope } },
            { kind: 'direct', setup: {} },
        ] });
        expect(JSON.stringify(resolved)).not.toContain('echo private setup');
        const setupOverride = createManagedMachinePresetSetupOverrideV1({
            presetId,
            mode: 'e2ee',
            projection: { content: sealed.content, recipientEnvelope: sealed.recipients[0]!.envelope },
            accountId,
            dataKey: await recipientKeys.dataKey(accountId, sealed.recipients[0]!.envelope.encryptedDataKey),
            setup: { scripts: [{ body: 'echo edited private setup' }] },
            randomBytes: tweetnacl.randomBytes,
        });
        if (!setupOverride) throw new Error('Expected opaque setup override');
        const resolvedOverride = await resolveMachineSetup({ actorAccountId: accountId, custodianAccountId: accountId,
            input: { homeId, machineId: target.machineId, sources: [
                { kind: 'accountPresetOpaque' as const, presetId, presetRevision: 0, contentEncryptionMode: 'e2ee',
                    presetContentOverride: setupOverride },
                { kind: 'direct' as const, setup: {} },
            ] } });
        expect(resolvedOverride).toEqual({ sources: [
            { kind: 'accountPresetOpaque', presetId, presetRevision: 0, setupRevision: 0, contentEncryptionMode: 'e2ee',
                presetContent: { content: sealed.content, recipientEnvelope: sealed.recipients[0]!.envelope },
                presetContentOverride: setupOverride },
            { kind: 'direct', setup: {} },
        ] });
        expect(JSON.stringify(resolvedOverride)).not.toContain('echo edited private setup');
        await expect(resolveMachineSetup({ actorAccountId: accountId, custodianAccountId: accountId,
            input: { homeId, machineId: target.machineId, sources: [
                { kind: 'accountPresetOpaque' as const, presetId, presetRevision: 0, contentEncryptionMode: 'plain' },
                { kind: 'direct' as const, setup: {} },
            ] } })).rejects.toMatchObject({ code: 'account_mode_mismatch' });
        await expect(resolveMachineSetup({ actorAccountId: accountId, custodianAccountId: accountId,
            input: { homeId, machineId: target.machineId, sources: [
                { kind: 'accountPresetOpaque' as const, presetId, presetRevision: 0, contentEncryptionMode: 'e2ee',
                    presetContentOverride: { content: { t: 'plain' as const, v: { opaque: 'wrong mode' } } } },
                { kind: 'direct' as const, setup: {} },
            ] } })).rejects.toMatchObject({ code: 'account_mode_mismatch' });
    });

    it('resolves a new setup copy on a managed Machine while retaining its original creation snapshot', async () => {
        const accountId = 'preset-managed-setup-candidate-owner';
        const homeId = await getOrCreateServerIdentityId();
        await db.account.create({ data: { id: accountId, publicKey: null, encryptionMode: 'plain' } });
        const target = await seedCurrentProvisioner(accountId, homeId);
        const presetId = 'preset-managed-setup-candidate';
        const definition = taggedPlainPreset({ id: presetId, homeId, owner: { kind: 'account', accountId },
            name: 'Original creation', privateFields: { launch, setup: { scripts: [{ body: 'echo original' }] } }, controller: target });
        expect((await requestPreset(accountId, 'create', definition)).json()).toMatchObject({ kind: 'saved' });
        const next = taggedPlainPresetContent('Updated setup', { launch, setup: { scripts: [{ body: 'echo updated' }] } });
        expect((await requestPreset(accountId, 'update', { homeId, id: presetId, expectedRevision: 0,
            patch: { content: next } })).json()).toMatchObject({ kind: 'saved', preset: { revision: 1 } });
        const input = { homeId, machineId: target.machineId, sources: [
            { kind: 'accountPresetOpaque' as const, presetId, presetRevision: 1, contentEncryptionMode: 'plain' as const },
            { kind: 'direct' as const, setup: {} },
        ] };
        // The same admitted target and current preset resolve before it owns a managed creation row.
        expect(await resolveMachineSetup({ actorAccountId: accountId, custodianAccountId: accountId, input }))
            .toMatchObject({ sources: [{ presetRevision: 1, presetContent: { content: next } }, { kind: 'direct' }] });
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: accountId,
            enrolledMachineId: target.machineId, presetId, presetRevision: 0, allocation: 'bound', creationState: 'active',
            admittedActionRequestId: 'preset-managed-setup-candidate-create',
            launch: { contentEncryptionMode: 'plain', content: definition.content, recipients: [] },
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            admittedInput: { enrollmentAccountId: accountId } } });
        const candidateInput = { homeId, machineId: target.machineId,
            candidatePreset: { presetId, presetRevision: 1 } };
        expect(await resolveMachineSetup({ actorAccountId: accountId, custodianAccountId: accountId, input: candidateInput }))
            .toMatchObject({ sources: [{ presetRevision: 1, presetContent: { content: next } }, { kind: 'direct' }] });
        await expect(resolveMachineSetup({ actorAccountId: accountId, custodianAccountId: accountId, input }))
            .rejects.toMatchObject({ code: 'invalid_request' });
        const creation = await resolveMachineSetup({ actorAccountId: accountId, custodianAccountId: accountId,
            creationManagedId: row.id, input: { ...input, sources: [{ kind: 'accountPresetOpaque', presetId,
                presetRevision: 0, contentEncryptionMode: 'plain' },
                { kind: 'direct', setup: {} }] } });
        expect(creation).toMatchObject({ creation: { managedId: row.id },
            sources: [{ presetRevision: 0, presetContent: { content: definition.content } }, { kind: 'direct' }] });
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } })).toEqual(row);
    });

    it('publishes the shared preset collection discriminator only for real content mutations', async () => {
        const accountId = 'preset-collection-publication-owner';
        const homeId = await getOrCreateServerIdentityId();
        await db.account.create({ data: { id: accountId, publicKey: null, encryptionMode: 'plain' } });
        const id = 'preset-collection-publication';
        const changes = () => db.accountChange.findMany({ where: { accountId }, select: { kind: true, entityId: true, cursor: true } });
        const before = { t: 'plain' as const, v: { v: 1 as const, name: 'Before', setup: { scripts: [{ body: 'echo ready' }] } } };
        const after = { t: 'plain' as const, v: { v: 1 as const, name: 'After', setup: { scripts: [{ body: 'echo ready' }] } } };
        let cursor = -1;
        const mutations = [
            { operation: 'create', input: { homeId, id, owner: { kind: 'account', accountId }, contentEncryptionMode: 'plain', content: before, recipients: [] } },
            { operation: 'update', input: { homeId, id, expectedRevision: 0, patch: { content: after } } },
            { operation: 'archive', input: { homeId, id, expectedRevision: 1 } },
            { operation: 'restore', input: { homeId, id, expectedRevision: 2 } },
        ];
        for (const mutation of mutations) {
            const response = await requestPreset(accountId, mutation.operation, mutation.input);
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json().kind).toBe('saved');
            const rows = await changes();
            expect(rows).toEqual([{ kind: 'account', entityId: 'machine-presets', cursor: expect.any(Number) }]);
            expect(rows[0]!.cursor).toBeGreaterThan(cursor);
            cursor = rows[0]!.cursor;
            if (mutation.operation === 'create') {
                const repeated = await requestPreset(accountId, 'create', mutation.input);
                expect(repeated.json()).toMatchObject({ kind: 'saved', preset: { revision: 0 } });
                expect((await changes())[0]!.cursor).toBe(cursor);
            }
        }
        const unchanged = await requestPreset(accountId, 'update', { homeId, id, expectedRevision: 3, patch: { content: after } });
        expect(unchanged.json()).toMatchObject({ kind: 'saved', preset: { revision: 3 } });
        expect((await changes())[0]!.cursor).toBe(cursor);
        const conflict = await requestPreset(accountId, 'update', { homeId, id, expectedRevision: 0,
            patch: { content: { t: 'plain', v: { v: 1, name: 'Rejected' } } } });
        expect(conflict.statusCode).toBe(409);
        expect((await changes())[0]!.cursor).toBe(cursor);
    });

    it('reveals only the exact current enrollment installation to its creation controller', async () => {
        const homeId = await getOrCreateServerIdentityId();
        const owner = 'preset-child-codec-owner';
        const member = 'preset-child-codec-requester';
        await db.account.createMany({ data: [owner, member].map(id => ({ id, publicKey: null, encryptionMode: 'plain' })) });
        const controller = await seedCurrentProvisioner(owner, homeId);
        const keys = installationKeyPairFixture(new Uint8Array(32).fill(11));
        const recipient = installationRecipientAnswerFixture(keys, 'preset-child-codec-installation');
        const guest = await db.machine.create({ data: { id: 'preset-child-codec-guest', accountId: member,
            metadata: '{}', installationId: 'preset-child-codec-installation', installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
            installationXWingPublicKey: installationXWingPublicKeyFixture(keys.publicKey) } });
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: owner,
            controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId,
            admittedActionRequestId: 'preset-child-codec-request', admittedInput: { enrollmentAccountId: member },
            enrolledMachineId: guest.id, launch, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } });
        const app = createAuthenticatedTestApp();
        // HTTP authentication/execution proof is the external boundary; all row/currentness logic is real.
        app.addHook('preHandler', async (request: FastifyRequest) => {
            request.externalActionExecutionAuthorized = true;
            request.externalActionExecutionMachineId = controller.machineId;
            request.externalActionExecutionCustodianAccountId = owner;
            request.externalActionExecutionRequestId = row.admittedActionRequestId;
            request.externalActionEffectActionId = request.headers['x-test-effect'] === 'inspect'
                ? 'machines.managed.inspect' : 'machines.managed.acquire';
        });
        machinesRoutes(app);
        await app.ready();
        const input = { homeId, managedId: row.id, expectedIntentRevision: 0, controller };
        const read = (includeEnrollmentInstallation = true, inspect = false) => app.inject({ method: 'POST',
            url: '/v1/machines/managed/controller/context', headers: { 'x-test-user-id': member,
                ...(inspect ? { 'x-test-effect': 'inspect' } : {}) },
            payload: { ...input, ...(includeEnrollmentInstallation ? { includeEnrollmentInstallation: true } : {}) } });
        try {
            const visible = await read();
            expect(visible.statusCode, visible.body).toBe(200);
            expect(visible.json().enrollmentInstallation).toEqual({ machineId: guest.id, ...recipient });
            const withoutEnrollment = await read(false);
            expect(withoutEnrollment.json()).not.toHaveProperty('enrollmentInstallation');
            const inspected = await read(true, true);
            expect(inspected.statusCode, inspected.body).toBe(200);
            expect(inspected.json()).toMatchObject({ requestId: row.admittedActionRequestId,
                enrollmentInstallation: visible.json().enrollmentInstallation });
            for (const data of [{ accountId: owner }, { revokedAt: new Date() }, { installationMlDsa65PublicKey: null }]) {
                await db.machine.update({ where: { id: guest.id }, data });
                for (const inspect of [false, true]) {
                    const denied = await read(true, inspect);
                    expect(denied.statusCode, denied.body).toBe(403);
                    expect(denied.json()).not.toHaveProperty('enrollmentInstallation');
                }
                await db.machine.update({ where: { id: guest.id }, data: { accountId: member, revokedAt: null,
                    installationMlDsa65PublicKey: new Uint8Array(keys.publicKey) } });
            }
            await db.managedMachine.update({ where: { id: row.id }, data: { intentRevision: 1 } });
            expect((await read()).statusCode).toBe(409);
            expect((await read(true, true)).statusCode).toBe(409);
            await db.managedMachine.update({ where: { id: row.id }, data: { intentRevision: 0, creationState: 'canceled' } });
            expect((await read(true, true)).statusCode).toBe(409);
        } finally { await app.close(); }
    });

    type PlainPresetOwner = { kind: 'account'; accountId: string } | { kind: 'team'; teamId: string };
    type PresetController = { machineId: string; installationId: string };

    function taggedPlainPresetContent(name: string, privateFields: Readonly<Record<string, unknown>>) {
        return { t: 'plain' as const, v: { v: 1 as const, name, ...privateFields } };
    }

    function taggedPlainPreset(params: Readonly<{
        id: string;
        homeId: string;
        owner: PlainPresetOwner;
        name: string;
        privateFields: Readonly<Record<string, unknown>>;
        controller?: PresetController;
        controllerPoolId?: string;
        retention?: ReturnType<typeof ReusableRetentionV1Schema.parse>;
        wakeOnAcceptedMessage?: boolean;
        teamAcquireDelegated?: boolean;
        simultaneousLimit?: { maximum: number };
    }>) {
        return {
            id: params.id,
            homeId: params.homeId,
            owner: params.owner,
            contentEncryptionMode: 'plain' as const,
            content: taggedPlainPresetContent(params.name, params.privateFields),
            recipients: [] as const,
            ...(params.controller === undefined ? {} : { controller: params.controller }),
            ...(params.controllerPoolId === undefined ? {} : { controllerPoolId: params.controllerPoolId }),
            ...(params.retention === undefined ? {} : { retention: params.retention }),
            ...(params.wakeOnAcceptedMessage === undefined ? {} : { wakeOnAcceptedMessage: params.wakeOnAcceptedMessage }),
            ...(params.teamAcquireDelegated === undefined ? {} : { teamAcquireDelegated: params.teamAcquireDelegated }),
            ...(params.simultaneousLimit === undefined ? {} : { simultaneousLimit: params.simultaneousLimit }),
        };
    }

    it.each(['exact', 'pool'] as const)('does not claim current native options for an unchecked opaque %s preset', async placement => {
        const homeId = await getOrCreateServerIdentityId();
        const owner = `unchecked-preset-owner-${placement}`;
        const member = `unchecked-preset-member-${placement}`;
        await db.account.createMany({ data: [owner, member].map(id => ({ id, publicKey: null, encryptionMode: 'plain' })) });
        const team = await db.team.create({ data: { name: 'Saved choices' } });
        await db.teamMembership.createMany({ data: [{ teamId: team.id, accountId: owner, role: 'admin' },
            { teamId: team.id, accountId: member, role: 'member' }] });
        const controller = await seedCurrentProvisioner(owner, homeId, undefined, true);
        await db.machine.update({ where: { id: controller.machineId }, data: {
            installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey) } });
        const poolId = '6b6489de-7a75-4f80-9f04-9d8b3678e139';
        if (placement === 'pool') await db.machinePool.create({ data: { id: poolId, accountId: owner, teamId: team.id,
            name: 'Saved choices pool', members: { create: [{ machineId: controller.machineId, priorityTier: 0, enabled: true }] } } });
        const savedLaunch = { ...launch, choices: { image: 'template:fixture-missing-g1-options-1111' } };
        const definition = taggedPlainPreset({ id: `unchecked-preset-${placement}`, homeId, name: 'Unchecked choice',
            owner: { kind: 'team', teamId: team.id }, privateFields: { launch: savedLaunch },
            ...(placement === 'pool' ? { controllerPoolId: poolId } : { controller }), teamAcquireDelegated: true });
        const created = await requestPreset(owner, 'create', definition);
        expect(created.statusCode, created.body).toBe(200);
        const read = await requestPreset(member, 'get', { homeId, id: definition.id });
        expect(read.statusCode, read.body).toBe(200);
        const preset = read.json().preset;
        expect(preset.content).toEqual(definition.content);
        expect(preset).not.toHaveProperty('delegatedAcquire');
        expect(preset).not.toHaveProperty('reviewedFacts');
        expect(preset).not.toHaveProperty('nativeFacts');
        const listed = await requestPreset(member, 'list', { homeId });
        expect(listed.statusCode, listed.body).toBe(200);
        expect(listed.json().presets).toContainEqual(preset);
        expect(await db.machineGrant.count({ where: { principalKind: 'account', machineId: controller.machineId, accountId: member } })).toBe(0);
    });

    it.each(['stays', 'starts a standalone Pool computer', 'stays while the Preset is archived', 'stays behind a required sign-in',
        'leaves', 'becomes a Guest without a seat', 'stays but the computer’s owner leaves', 'stays but members may no longer start with it'] as const)(
        'creates a machine from an admitted Session Preset only for its current people: the requester %s', async change => {
        const homeId = await getOrCreateServerIdentityId();
        const key = change.replaceAll(' ', '-');
        const owner = `approved-preset-owner-${key}`, member = `approved-preset-member-${key}`;
        await db.account.createMany({ data: [owner, member].map(id => ({ id, publicKey: null, encryptionMode: 'plain' })) });
        const team = await db.team.create({ data: { name: 'Approved start' } });
        await db.teamMembership.createMany({ data: [{ teamId: team.id, accountId: owner, role: 'admin' },
            { teamId: team.id, accountId: member, role: 'member' }] });
        const controller = await seedCurrentProvisioner(owner, homeId);
        const definition = taggedPlainPreset({ id: `approved-preset-${key}`, homeId, name: 'Approved Preset',
            owner: { kind: 'team', teamId: team.id }, privateFields: { launch }, controller, teamAcquireDelegated: true,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false });
        const created = await requestPreset(owner, 'create', definition);
        expect(created.statusCode, created.body).toBe(200);
        const selection = { kind: 'preset' as const, homeId, id: definition.id, revision: 0 };
        // What Home captured when the member asked, before the approver answered.
        const asked = await inTx(tx => resolveMachinePresetForAcquireInTx(tx, { accountId: member, ...selection }));
        if (asked.kind !== 'ready') throw new Error('Expected the member to ask with a readable Preset');
        const { content: _content, recipients: _recipients, ...preset } = asked.preset;
        const request = { custodianAccountId: owner, requesterAccountId: member, managedAcquireDelegation: true as const,
            requestEnvelopeDigest: `approved-start-${key}`,
            sessionPresetAcquisition: { selection, controller,
                admission: { preset, presetContent: asked.presetContent, delegated: asked.delegated } },
            input: { requestId: `approved-start-${key}`, continuationPresent: false,
                input: { selection, controller, retention: { kind: 'until-delete' as const }, wakeOnAcceptedMessage: false } } };
        if (change === 'leaves') await db.teamMembership.delete({ where: { teamId_accountId: { teamId: team.id, accountId: member } } });
        if (change === 'stays while the Preset is archived') {
            await db.managedMachinePreset.update({ where: { id: definition.id }, data: { archivedAt: new Date() } });
        }
        // The approver's computer makes this request, so the requester's own sign-in was settled when they asked.
        if (change === 'stays behind a required sign-in') await db.team.update({ where: { id: team.id }, data: {
            authenticationPolicy: { v: 1, mode: 'restricted', accepted: [{ kind: 'home_method', methodId: 'key_challenge' }] } } });

        if (change === 'becomes a Guest without a seat') {
            await db.team.update({ where: { id: team.id }, data: { paidSeats: 5 } });
            await db.teamMembership.update({ where: { teamId_accountId: { teamId: team.id, accountId: member } }, data: { role: 'guest' } });
        }

        const withdrawn = change.startsWith('stays but');
        if (change === 'stays but the computer’s owner leaves') {
            await db.teamMembership.delete({ where: { teamId_accountId: { teamId: team.id, accountId: owner } } });
        }
        if (change === 'stays but members may no longer start with it') {
            await db.managedMachinePreset.update({ where: { id: definition.id }, data: { teamAcquireDelegated: false } });
        }

        if (change === 'starts a standalone Pool computer') {
            const poolId = 'plain-team-preset-pool';
            await db.machinePool.create({ data: { id: poolId, accountId: member, name: storedPlainPrivateLabel('Team computers'),
                presetMembers: { create: { presetId: definition.id, priorityTier: 0, sessionsPerMachine: 1, maximumMachines: 1 } },
            } });
            const standalone = { custodianAccountId: owner, requesterAccountId: member, managedAcquireDelegation: true as const,
                requestEnvelopeDigest: 'standalone-plain-team-pool',
                input: { requestId: 'standalone-plain-team-pool', continuationPresent: false,
                    input: { ...request.input.input, selection: { ...selection, poolId } } } };
            const created = await admitManagedAcquire(standalone);
            expect(await db.managedMachine.findUniqueOrThrow({ where: { id: created.machine.id } })).toMatchObject({
                machinePoolId: poolId, custodianAccountId: owner, admittedInput: { enrollmentAccountId: member },
                admittedActionRequestId: standalone.input.requestId,
            });
            expect(await admitManagedAcquire(standalone)).toMatchObject({ replayed: true, machine: { id: created.machine.id } });
            return;
        }
        if (change.startsWith('stays') && !withdrawn) {
            const admitted = await admitManagedAcquire(request);
            await db.teamMembership.delete({ where: { teamId_accountId: { teamId: team.id, accountId: member } } });
            expect(await admitManagedAcquire(request)).toMatchObject({ replayed: true, machine: { id: admitted.machine.id } });
            return;
        }
        await expect(admitManagedAcquire(request)).rejects.toMatchObject({ code: withdrawn ? 'permission_denied' : 'preset_not_found' });
        expect(await db.managedMachine.count({ where: { presetId: definition.id } })).toBe(0);
    });

    it.each(['e2ee', 'plain'] as const)('restores a Team preset with the correct delegation setting for a %s owner', async mode => {
        const homeId = await getOrCreateServerIdentityId();
        const accountId = `preset-archive-owner-${mode}`;
        const keyPair = tweetnacl.box.keyPair();
        await db.account.create({ data: { id: accountId, encryptionMode: mode,
            ...(mode === 'e2ee' ? createSignedAccountContentBinding(keyPair.publicKey) : {}) } });
        const team = await db.team.create({ data: { name: 'Archived Team preset' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId, role: 'admin' } });
        const controller = await seedCurrentProvisioner(accountId, homeId);
        const id = `preset-archive-${mode}`;
        const target = { homeId, owner: { kind: 'team' as const, teamId: team.id }, controller };
        const content = { v: 1 as const, name: 'Archive this preset', launch };
        const sealed = mode === 'e2ee' ? await (async () => {
            await enrollPresetAccounts(accountId);
            const census = await readReadyPresetRecipientCensus(accountId, target);
            return await sealManagedMachinePresetContentV1({ presetId: id, mode, homeId, actor: null, teamId: team.id,
                content, recipientCensus: census.recipients, randomBytes: tweetnacl.randomBytes });
        })() : sealManagedMachinePresetContentV1({ presetId: id, mode, content });
        const created = await requestPreset(accountId, 'create', { ...target, id, teamAcquireDelegated: true,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false, contentEncryptionMode: mode, ...sealed });
        expect(created.json()).toMatchObject({ kind: 'saved', preset: { revision: 0, teamAcquireDelegated: true } });

        const archived = await requestPreset(accountId, 'archive', { homeId, id, expectedRevision: 0 });
        const restored = await requestPreset(accountId, 'restore', { homeId, id, expectedRevision: 1 });
        expect(archived.json()).toMatchObject({ kind: 'saved', preset: { revision: 1, archivedAt: expect.any(Number) } });
        expect(restored.json()).toMatchObject({ kind: 'saved', preset: { revision: 2 } });
        expect(Boolean(archived.json().preset.teamAcquireDelegated)).toBe(mode === 'plain');
        expect(Boolean(restored.json().preset.teamAcquireDelegated)).toBe(mode === 'plain');
    });

    it('repairs a late Team member on the retained snapshot key after the source key has changed', async () => {
        const homeId = await getOrCreateServerIdentityId();
        const owner = 'preset-late-snapshot-owner';
        const member = 'preset-late-snapshot-member';
        const outsider = 'preset-late-snapshot-outsider';
        const former = 'preset-late-snapshot-former';
        const ownerKeys = tweetnacl.box.keyPair();
        const memberKeys = tweetnacl.box.keyPair();
        const outsiderKeys = tweetnacl.box.keyPair();
        const formerKeys = tweetnacl.box.keyPair();
        await db.account.createMany({ data: [
            { id: owner, encryptionMode: 'e2ee', ...createSignedAccountContentBinding(ownerKeys.publicKey) },
            { id: member, encryptionMode: 'e2ee', ...createSignedAccountContentBinding(memberKeys.publicKey) },
            { id: outsider, encryptionMode: 'e2ee', ...createSignedAccountContentBinding(outsiderKeys.publicKey) },
            { id: former, encryptionMode: 'e2ee', ...createSignedAccountContentBinding(formerKeys.publicKey) },
        ] });
        const team = await db.team.create({ data: { name: 'Late snapshot recipient Team' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner, role: 'admin' },
            { teamId: team.id, accountId: former, role: 'member' },
        ] });
        const controller = await seedCurrentProvisioner(owner, homeId);
        const id = 'preset-late-snapshot';
        const target = { homeId, owner: { kind: 'team' as const, teamId: team.id }, controller };
        const recipientKeys = await enrollPresetAccounts(owner, member, outsider, former);
        const census = await readReadyPresetRecipientCensus(owner, target);
        const original = await sealManagedMachinePresetContentV1({ presetId: id, mode: 'e2ee', homeId, actor: null, teamId: team.id,
            content: { v: 1, name: 'Original retained private setup', launch },
            recipientCensus: census.recipients, randomBytes: tweetnacl.randomBytes });
        expect((await requestPreset(owner, 'create', { ...target, id, teamAcquireDelegated: true,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            contentEncryptionMode: 'e2ee', ...original })).statusCode).toBe(200);
        await db.teamMembership.create({ data: { teamId: team.id, accountId: member, role: 'member' } });
        const admission = await admitManagedAcquire({ custodianAccountId: owner, requesterAccountId: member,
            managedAcquireDelegation: true, requestEnvelopeDigest: 'late-snapshot-create', input: {
                requestId: 'late-snapshot-create', continuationPresent: false, input: {
                    selection: { kind: 'preset', homeId, id, revision: 0 }, controller,
                    retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
                },
            } });
        const correlation = { homeId, managedId: admission.machine.id, controller,
            expectedIntentRevision: admission.machine.intentRevision, requestId: 'late-snapshot-create' };
        await submitManagedAcquire(correlation);
        await reportManagedAcquire({ ...correlation, result: { kind: 'bound' }, presetContent: original.content });
        const unreadable = await getManagedMachine({ actorAccountId: member, input: { homeId, managedId: admission.machine.id } });
        expect(unreadable).toMatchObject({ presetContent: { recipientEnvelope: null } });

        await db.teamMembership.update({ where: { teamId_accountId: { teamId: team.id, accountId: former } },
            data: { status: 'suspended' } });
        const current = await readReadyPresetRecipientCensus(owner, target);
        const revised = await sealManagedMachinePresetContentV1({ presetId: id, mode: 'e2ee', homeId, actor: null,
            content: { v: 1, name: 'Later authored private setup', launch },
            recipientCensus: current.recipients, randomBytes: tweetnacl.randomBytes });
        expect((await requestPreset(owner, 'update', { homeId, id, expectedRevision: 0,
            patch: revised })).statusCode).toBe(200);

        const snapshotCensus = await readReadyPresetRecipientCensus(owner, { homeId, managedId: admission.machine.id });
        expect(snapshotCensus.recipients.map(recipient => recipient.account.accountId)).toEqual([member, owner].sort());
        expect((await requestPreset(member, 'recipient-census', { homeId, managedId: admission.machine.id })).json())
            .toMatchObject({ kind: 'refused', code: 'permission_denied' });
        expect((await requestPreset(outsider, 'recipient-census', { homeId, managedId: admission.machine.id })).json())
            .toMatchObject({ kind: 'refused', code: 'permission_denied' });
        const recipients = await rewrapManagedMachinePresetRecipientsV1({ presetId: id,
            content: original.content, recipients: original.recipients,
            accountId: owner, homeId, openDataKey: encrypted => recipientKeys.dataKey(owner, encrypted),
            readXWingPublicKey: async () => recipientKeys.publicKey(owner), recipientCensus: snapshotCensus.recipients,
            randomBytes: tweetnacl.randomBytes });
        if (!recipients) throw new Error('Expected retained snapshot recipient envelopes');
        await expect(reportManagedAcquire({ ...correlation, result: { kind: 'bound' },
            presetContent: original.content, presetRecipients: [...original.recipients] })).rejects.toMatchObject({ code: 'credential_unavailable' });
        const formerRecipient = original.recipients.find(recipient => recipient.accountId === former);
        if (!formerRecipient) throw new Error('Expected former recipient fixture');
        await expect(reportManagedAcquire({ ...correlation, result: { kind: 'bound' },
            presetContent: original.content, presetRecipients: [...recipients, formerRecipient] })).rejects.toMatchObject({ code: 'credential_unavailable' });
        await reportManagedAcquire({ ...correlation, result: { kind: 'bound' },
            presetContent: original.content, presetRecipients: [...recipients] });
        // An older controller can still report without replacing the repaired audience.
        await reportManagedAcquire({ ...correlation, result: { kind: 'bound' }, presetContent: original.content });
        const repaired = await getManagedMachine({ actorAccountId: member, input: { homeId, managedId: admission.machine.id } });
        if (!('presetContent' in repaired)) throw new Error('Expected opaque snapshot');
        expect(await openManagedMachinePresetRecipientProjectionWithDataKeyV1({ presetId: id, projection: repaired.presetContent,
            openDataKey: encrypted => recipientKeys.dataKey(member, encrypted) })).toMatchObject({ name: 'Original retained private setup' });
        const retained = await db.managedMachine.findUniqueOrThrow({ where: { id: admission.machine.id } });
        expect(retained.launch).toMatchObject({ content: original.content, recipients });
        expect((await db.managedMachinePreset.findUniqueOrThrow({ where: { id } })).launch).toMatchObject({ content: revised.content });
        expect(recipients.map(recipient => recipient.accountId)).not.toContain(former);
        expect(recipients.map(recipient => recipient.accountId)).not.toContain(outsider);
    });

    it('projects an E2EE Team allocation to its recipient and refuses a marked Run before spending', async () => {
        const homeId = await getOrCreateServerIdentityId();
        const owner = 'preset-managed-read-owner';
        const member = 'preset-managed-read-member';
        const ownerKeys = tweetnacl.box.keyPair();
        const memberKeys = tweetnacl.box.keyPair();
        await db.account.createMany({ data: [
            { id: owner, encryptionMode: 'e2ee', ...createSignedAccountContentBinding(ownerKeys.publicKey) },
            { id: member, encryptionMode: 'e2ee', ...createSignedAccountContentBinding(memberKeys.publicKey) },
        ] });
        const team = await db.team.create({ data: { name: 'Managed read recipients' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner, role: 'admin' },
            { teamId: team.id, accountId: member, role: 'member' },
        ] });
        const controller = await seedCurrentProvisioner(owner, homeId);
        const id = 'preset-managed-read-projection';
        const recipientKeys = await enrollPresetAccounts(owner, member);
        const census = await readReadyPresetRecipientCensus(owner, {
            homeId, owner: { kind: 'team', teamId: team.id }, controller,
        });
        const sealed = await sealManagedMachinePresetContentV1({
            presetId: id,
            mode: 'e2ee', homeId, actor: null,
            content: { v: 1, name: 'Private Team machine', launch },
            recipientCensus: census.recipients,
            randomBytes: tweetnacl.randomBytes,
        });
        const created = await requestPreset(owner, 'create', {
            id, homeId, owner: { kind: 'team', teamId: team.id }, controller,
            teamAcquireDelegated: true, workflowRunEndEffect: 'delete', contentEncryptionMode: 'e2ee',
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            content: sealed.content, recipients: sealed.recipients,
        });
        expect(created.statusCode, created.body).toBe(200);
        const expectedEnvelope = sealed.recipients.find(recipient => recipient.accountId === member)?.envelope;
        if (!expectedEnvelope) throw new Error('Expected member recipient envelope');
        const presetContentOverride = createManagedMachinePresetAcquireOverrideV1({
            presetId: id, mode: 'e2ee', projection: { content: sealed.content, recipientEnvelope: expectedEnvelope },
            accountId: member, dataKey: await recipientKeys.dataKey(member, expectedEnvelope.encryptedDataKey),
            enrollmentIdentity: { kind: 'guestProcess', role: 'sandbox' }, randomBytes: tweetnacl.randomBytes,
        });
        if (!presetContentOverride) throw new Error('Expected managed read override');

        const request = {
            custodianAccountId: owner, requesterAccountId: member, requestEnvelopeDigest: 'managed-read-projection',
            managedAcquireDelegation: true as const,
            input: { requestId: 'managed-read-projection', continuationPresent: false, input: {
                selection: { kind: 'preset' as const, homeId, id, revision: 0 },
                controller, retention: { kind: 'until-delete' as const }, wakeOnAcceptedMessage: false,
                presetContentOverride,
            } },
        };
        const runId = randomUUID();
        const runRequestId = deriveWorkflowReplacementId(['workflow.run.computer', runId, JSON.stringify(['preset', homeId, id])]);
        await expect(admitManagedAcquire({ ...request, requestEnvelopeDigest: runRequestId, input: {
            ...request.input, requestId: runRequestId, input: { ...request.input.input, workflowRunId: runId },
        } })).rejects.toMatchObject({ code: WORKFLOW_PRESET_MANAGED_BY_OTHER_MEMBER });
        expect(await db.managedMachine.count({ where: { presetId: id } })).toBe(0);
        expect(await db.hostedSandboxLease.count({ where: { accountId: { in: [member, owner] } } })).toBe(0);

        const poolId = 'preset-managed-read-pool';
        await db.machinePool.create({ data: { id: poolId, accountId: member, name: storedPlainPrivateLabel('Team computers'),
            presetMembers: { create: { presetId: id, priorityTier: 0, sessionsPerMachine: 1, maximumMachines: 1 } },
        } });
        await expect(admitManagedAcquire({ ...request, input: { ...request.input, input: {
            ...request.input.input, selection: { ...request.input.input.selection, poolId },
        } } })).rejects.toMatchObject({ code: 'full_access_required' });
        expect(await db.managedMachine.count({ where: { machinePoolId: poolId } })).toBe(0);
        const admitted = await admitManagedAcquire(request);

        const app = createAuthenticatedTestApp();
        machinesRoutes(app);
        await app.ready();
        try {
            const get = await app.inject({ method: 'POST', url: '/v1/machines/managed/actions/get',
                headers: { 'x-test-user-id': member }, payload: { homeId, managedId: admitted.machine.id } });
            expect(get.statusCode, get.body).toBe(200);
            expect(get.json()).toMatchObject({
                machine: { id: admitted.machine.id, preset: { id, revision: 0 } },
                presetContent: { content: sealed.content, recipientEnvelope: expectedEnvelope },
            });
            expect(get.json().presetContent).not.toHaveProperty('recipients');
            expect(get.json().machine).not.toHaveProperty('launch');
            expect(get.json().machine).not.toHaveProperty('reviewedFacts');

            const listed = await app.inject({ method: 'POST', url: '/v1/machines/managed/actions/list',
                headers: { 'x-test-user-id': member }, payload: { homeId } });
            expect(listed.statusCode, listed.body).toBe(200);
            expect(listed.json().machines).toMatchObject([{
                machine: { id: admitted.machine.id },
                presetContent: { content: sealed.content, recipientEnvelope: expectedEnvelope },
            }]);
            expect(listed.json().machines[0].presetContent).not.toHaveProperty('recipients');

            const ownerEnvelope = sealed.recipients.find(recipient => recipient.accountId === owner)?.envelope;
            expect(ownerEnvelope).toBeDefined();
            const ownedList = await app.inject({ method: 'POST', url: '/v1/machines/managed/actions/list',
                headers: { 'x-test-user-id': owner }, payload: { homeId, presetId: id } });
            expect(ownedList.statusCode, ownedList.body).toBe(200);
            expect(ManagedListOutputV1Schema.parse(ownedList.json()).machines).toEqual([expect.objectContaining({
                machine: expect.objectContaining({ id: admitted.machine.id }),
                presetContent: { content: sealed.content, recipientEnvelope: ownerEnvelope },
            })]);
        } finally {
            await app.close();
        }

        const catalog = await requestPreset(member, 'get', { homeId, id });
        expect(catalog.statusCode, catalog.body).toBe(200);
        expect(catalog.json()).toMatchObject({ kind: 'found', preset: {
            content: sealed.content, recipients: sealed.recipients,
        } });
    });

    it('keeps direct Crabbox one-off admission while opaque preset availability stays daemon-owned', async () => {
        const accountId = 'preset-crabbox-direct-owner';
        const homeId = await getOrCreateServerIdentityId();
        await db.account.create({ data: { id: accountId, publicKey: null, encryptionMode: 'plain' } });
        const controller = { machineId: `${accountId}-controller`, installationId: `${accountId}-installation` };
        await db.machine.create({ data: { id: controller.machineId, accountId, metadata: '{}', installationId: controller.installationId, pluginMaterializationRevision: BigInt(1) } });
        const manifest = PluginManifestV2Schema.parse(CRABBOX_PLUGIN.manifest);
        const declaration = createReleaseLessDeclarationV1(manifest);
        await db.accountPluginIntent.create({ data: { accountId, pluginId: manifest.id, enabled: true, writableCollections: [], releaseLessDeclaration: declaration } });
        await db.pluginMachineMaterialization.create({ data: { accountId, serverIdentityId: homeId, machineId: controller.machineId, materializationId: controller.installationId,
            pluginId: manifest.id, version: manifest.version, sourceClass: 'bundledFirstParty', portableRelease: false, archiveDigestSha256: declaration.manifestDigestSha256,
            uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: new Date() } });
        const localLaunch = { provider: { pluginId: manifest.id, localId: 'crabbox' }, schemaVersion: 1, name: 'Local container',
            choices: { backendId: 'local-container', transport: 'direct', namespace: 'local', target: 'linux', nativeImageId: 'ubuntu:24.04', ttlSeconds: 5400, idleTimeoutSeconds: 1800 } };
        const input = taggedPlainPreset({ id: 'preset-crabbox-direct', homeId, owner: { kind: 'account', accountId }, name: 'Local container', privateFields: { launch: localLaunch }, controller });
        expect((await requestPreset(accountId, 'create', input)).json()).toMatchObject({ kind: 'saved', preset: { content: input.content } });
        const memberId = 'crabbox-team-member';
        await db.account.create({ data: { id: memberId, publicKey: null, encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Crabbox team' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId, role: 'admin' }, { teamId: team.id, accountId: memberId, role: 'member' },
        ] });
        await db.machine.update({ where: { id: controller.machineId }, data: { active: true,
            installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey) } });
        const teamPreset = { ...input, id: 'crabbox-team-preset', owner: { kind: 'team', teamId: team.id }, teamAcquireDelegated: true };
        expect((await requestPreset(accountId, 'create', teamPreset)).json()).toMatchObject({ kind: 'saved' });
        const memberRead = (await requestPreset(memberId, 'get', { homeId, id: teamPreset.id })).json();
        expect(memberRead).toMatchObject({ kind: 'found', preset: { content: input.content } });
        expect(memberRead.preset).not.toHaveProperty('delegatedAcquire');
        const memberList = (await requestPreset(memberId, 'list', { homeId })).json();
        expect(memberList.presets).toContainEqual(memberRead.preset);
        const acquired = await admitManagedAcquire({ custodianAccountId: accountId, requesterAccountId: accountId, requestEnvelopeDigest: 'crabbox-direct-reviewed',
            input: { requestId: 'crabbox-direct-create', continuationPresent: false, input: { enrollmentIdentity: { kind: 'guestProcess', role: 'sandbox' }, selection: { kind: 'one-off', homeId, controller,
                launch: localLaunch, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } } } });
        expect(acquired).toMatchObject({ machine: { launch: localLaunch } });
        const coordinatorLaunch = { ...localLaunch, choices: { backendId: 'aws', transport: 'coordinator', namespace: 'remote', target: 'linux',
            nativeImageId: 'ami-selected', nativeSizeId: 'm7i.large', ttlSeconds: 5400, idleTimeoutSeconds: 1800 } };
        expect((await requestPreset(accountId, 'create', { ...input, id: 'preset-crabbox-coordinator', content: taggedPlainPresetContent('Coordinator preset', { launch: coordinatorLaunch }) })).json())
            .toMatchObject({ kind: 'saved', preset: { id: 'preset-crabbox-coordinator' } });
        await expect(inTx(tx => resolveMachinePresetForAcquireInTx(tx, { accountId, homeId,
            id: 'preset-crabbox-coordinator', revision: 0 }))).resolves.toMatchObject({ kind: 'ready', presetContent: { content: taggedPlainPresetContent('Coordinator preset', { launch: coordinatorLaunch }) } });
    });

    it('saves and applies an opaque Team setup-only preset without a controller route', async () => {
        const homeId = await getOrCreateServerIdentityId();
        const owner = 'preset-team-setup-owner';
        const member = 'preset-team-setup-member';
        await db.account.createMany({ data: [owner, member].map(id => ({ id, encryptionMode: 'plain', publicKey: null })) });
        const team = await db.team.create({ data: { name: 'Shared setup' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner, role: 'admin' },
            { teamId: team.id, accountId: member, role: 'member' },
        ] });
        const target = await seedCurrentProvisioner(member, homeId);
        const presetId = 'preset-team-setup';
        const definition = taggedPlainPreset({ id: presetId, homeId, owner: { kind: 'team', teamId: team.id },
            name: 'Shared private setup', privateFields: { setup: { scripts: [{ body: 'echo shared setup' }] } } });
        const saved = await requestPreset(owner, 'create', definition);
        expect(saved.statusCode, saved.body).toBe(200);
        const resolved = await resolveMachineSetup({ actorAccountId: member, custodianAccountId: member,
            input: { homeId, machineId: target.machineId, sources: [
                { kind: 'accountPresetOpaque', presetId, presetRevision: 0, contentEncryptionMode: 'plain' },
                { kind: 'direct', setup: {} },
            ] } });
        expect(resolved).toMatchObject({ sources: [{ kind: 'accountPresetOpaque',
            presetContent: { content: definition.content, recipientEnvelope: null } }, { kind: 'direct', setup: {} }] });
        expect(await inTx(tx => resolveMachinePresetForAcquireInTx(tx, { accountId: member,
            homeId, id: presetId, revision: 0 }))).toMatchObject({ kind: 'refused', code: 'invalid_request' });

        const setup = () => resolveMachineSetup({ actorAccountId: member, custodianAccountId: member,
            input: { homeId, machineId: target.machineId, candidatePreset: { presetId, presetRevision: 0 } } });
        const get = async () => (await requestPreset(member, 'get', { homeId, id: presetId })).json();
        const listed = async () => (await requestPreset(member, 'list', { homeId })).json().presets.map((preset: { id: string }) => preset.id);
        await db.teamMembership.updateMany({ where: { teamId: team.id, accountId: member }, data: { role: 'guest' } });
        expect(await get()).toMatchObject({ kind: 'found' });
        expect(await listed()).toEqual([presetId]);
        await expect(setup()).resolves.toMatchObject({ sources: [{ presetId }, { kind: 'direct' }] });

        await db.team.update({ where: { id: team.id }, data: { paidSeats: 1 } });
        expect.soft(await get()).toEqual({ kind: 'refused', code: 'team_seat_required' });
        expect.soft(await listed()).toEqual([]);
        await expect.soft(setup()).rejects.toMatchObject({ code: 'preset_not_found' });

        await db.teamMembership.updateMany({ where: { teamId: team.id, accountId: member }, data: { role: 'member' } });
        expect(await get()).toMatchObject({ kind: 'found' });
        expect(await listed()).toEqual([presetId]);
        await expect(setup()).resolves.toMatchObject({ sources: [{ presetId }, { kind: 'direct' }] });
    });

    it('stores tagged Plain setup-only content opaquely and keeps Account ownership fencing', async () => {
        const homeId = await getOrCreateServerIdentityId();
        const owner = 'preset-setup-only-owner';
        const outsider = 'preset-setup-only-outsider';
        await db.account.createMany({ data: [owner, outsider].map(id => ({ id, encryptionMode: 'plain', publicKey: null })) });
        const setup = { scripts: [{ body: 'echo saved setup' }] };
        const definition = taggedPlainPreset({
            id: 'preset-setup-only', homeId, owner: { kind: 'account', accountId: owner },
            name: 'Private setup', privateFields: { setup },
        });

        const created = await requestPreset(owner, 'create', definition);
        expect(created.statusCode, created.body).toBe(200);
        expect(created.json()).toMatchObject({ kind: 'saved', preset: {
            id: definition.id, revision: 0, content: definition.content, recipients: [],
        } });
        expect(created.json().preset).not.toHaveProperty('name');
        expect(created.json().preset).not.toHaveProperty('setup');
        const stored = await db.managedMachinePreset.findUniqueOrThrow({ where: { id: definition.id } });
        expect(stored).toMatchObject({ name: '', launch: { content: definition.content, recipients: [] }, setup: null });

        const revisedSetup = { scripts: [{ body: 'echo revised setup' }] };
        const revisedContent = taggedPlainPresetContent('Private setup revised', { setup: revisedSetup });
        const updated = await requestPreset(owner, 'update', { homeId, id: definition.id, expectedRevision: 0,
            patch: { content: revisedContent, recipients: [] } });
        expect(updated.statusCode, updated.body).toBe(200);
        expect(updated.json()).toMatchObject({ kind: 'saved', preset: {
            revision: 1, content: revisedContent, recipients: [],
        } });
        expect((await db.managedMachinePreset.findUniqueOrThrow({ where: { id: definition.id } })))
            .toMatchObject({ name: '', launch: { content: revisedContent, recipients: [] }, setup: null });
        expect((await requestPreset(owner, 'update', { homeId, id: definition.id, expectedRevision: 1,
            patch: { content: null } })).statusCode).toBe(400);
        expect((await requestPreset(outsider, 'get', { homeId, id: definition.id })).statusCode).toBe(404);
        await expect(inTx(tx => resolveMachinePresetForAcquireInTx(tx, {
            accountId: owner, homeId, id: definition.id, revision: 1,
        }))).resolves.toMatchObject({ kind: 'ready', custodianAccountId: owner,
            presetContent: { content: revisedContent, recipients: [] } });
    });

    it('retains the exact opaque snapshot across content change, archive, and replay', async () => {
        const homeId = await getOrCreateServerIdentityId();
        const owner = 'preset-opaque-snapshot-owner';
        await db.account.create({ data: { id: owner, encryptionMode: 'plain', publicKey: null } });
        const id = 'preset-opaque-snapshot';
        const definition = taggedPlainPreset({
            id, homeId, owner: { kind: 'account', accountId: owner }, name: 'Initial private snapshot',
            privateFields: { launch, setup: { scripts: [{ body: 'echo initial' }] } },
        });
        expect((await requestPreset(owner, 'create', definition)).statusCode).toBe(200);
        const presetContentOverride = createManagedMachinePresetAcquireOverrideV1({
            presetId: id, mode: 'plain', projection: { content: definition.content, recipientEnvelope: null },
            enrollmentIdentity: { kind: 'guestProcess', role: 'sandbox' },
        });
        if (!presetContentOverride) throw new Error('Expected snapshot override');

        const request = {
            custodianAccountId: owner, requesterAccountId: owner, requestEnvelopeDigest: 'opaque-snapshot-request',
            input: { requestId: 'opaque-snapshot-request', continuationPresent: false, input: {
                selection: { kind: 'preset' as const, homeId, id, revision: 0 },
                retention: { kind: 'until-delete' as const }, wakeOnAcceptedMessage: false,
                presetContentOverride,
            } },
        };
        const admitted = await admitManagedAcquire(request);
        expect(admitted).toMatchObject({ replayed: false,
            presetContent: { content: definition.content, recipients: [] },
            machine: { preset: { id, revision: 0 } },
        });
        expect(admitted.machine).not.toHaveProperty('launch');
        expect(admitted.machine).not.toHaveProperty('reviewedFacts');
        const admittedRow = await db.managedMachine.findUniqueOrThrow({ where: { id: admitted.machine.id } });
        expect(admittedRow.launch).toEqual({ contentEncryptionMode: 'plain', content: definition.content, recipients: [] });
        expect(admittedRow.reviewedFacts).toBeNull();
        expect(admittedRow.machineSetup).toBeNull();

        const revisedContent = taggedPlainPresetContent('Changed private snapshot', {
            launch: { ...launch, choices: { image: 'changed' } },
            setup: { scripts: [{ body: 'echo changed' }] },
        });
        expect((await requestPreset(owner, 'update', { homeId, id, expectedRevision: 0,
            patch: { content: revisedContent, recipients: [] } })).json()).toMatchObject({ kind: 'saved',
                preset: { revision: 1, content: revisedContent } });
        expect((await requestPreset(owner, 'archive', { homeId, id, expectedRevision: 1 })).json())
            .toMatchObject({ kind: 'saved', preset: { revision: 2, archivedAt: expect.any(Number) } });

        const replay = await admitManagedAcquire(request);
        expect(replay).toMatchObject({ replayed: true, machine: { id: admitted.machine.id },
            presetContent: { content: definition.content, recipients: [] } });
        await expect(admitManagedAcquire({
            ...request, requestEnvelopeDigest: 'opaque-snapshot-after-archive',
            input: { ...request.input, requestId: 'opaque-snapshot-after-archive',
                input: { ...request.input.input, selection: { kind: 'preset', homeId, id, revision: 2 } } },
        })).rejects.toMatchObject({ code: 'preset_archived' });
    });

    it.each(['archive', 'delete'] as const)('requires fresh acquisition after Session %s to birth again on a kept guest', async end => {
        const homeId = await getOrCreateServerIdentityId();
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const member = await db.account.create({ data: { encryptionMode: 'plain' } });
        const otherMember = await db.account.create({ data: { encryptionMode: 'plain' } });
        const controller = await seedCurrentProvisioner(owner.id, homeId);
        const id = `preset-member-local-reuse-${end}`;
        expect((await requestPreset(owner.id, 'create', taggedPlainPreset({ id, homeId,
            owner: { kind: 'account', accountId: owner.id }, name: 'Kept member guest', privateFields: { launch },
            controller, retention: { kind: 'unused', afterMs: 3_600_000, effect: 'stop' }, wakeOnAcceptedMessage: false }))).statusCode).toBe(200);
        // The Home's signed Session child supplies the installed controller's Machine policy admission.
        const request = (requestId: string) => ({ custodianAccountId: owner.id, requesterAccountId: member.id,
            machinePolicySandbox: true as const, requestEnvelopeDigest: requestId, input: { requestId, continuationPresent: false,
                acquisitionMode: 'resource-bound' as const, reuseIdle: true as const,
                input: { selection: { kind: 'preset' as const, homeId, id, revision: 0 }, controller,
                    retention: { kind: 'until-delete' as const } } } });
        const firstRequest = request(`member-local-first-${end}`);
        const first = await admitManagedAcquire(firstRequest);
        expect(first.machine.retention).toEqual({ kind: 'until-delete' });
        await db.managedMachine.update({ where: { id: first.machine.id }, data: { allocation: 'bound' } });
        const birth = { homeId, managedId: first.machine.id, controller };
        const admitBirth = () => inTx(tx => validateManagedCreationBirthInTx(tx, { accountId: member.id, birth }));
        expect(await admitBirth()).not.toBe(false);
        const session = await db.session.create({ data: { accountId: member.id, tag: 'member-local-session', metadata: '{}',
            encryptionMode: 'plain', managedCreationId: first.machine.id } });
        if (end === 'archive') {
            await inTx(tx => transitionSessionArchiveStateInTx({ tx, sessionId: session.id, wasArchived: false, archivedAt: new Date() }));
        } else {
            expect(await deleteOwnedSession({ reason: 'user_request', ownerAccountId: member.id, sessionId: session.id })).toEqual({ ok: true });
        }
        expect(await admitManagedAcquire(firstRequest)).toMatchObject({ replayed: true, machine: { id: first.machine.id } });
        expect(await admitBirth()).toBe(false);
        expect(await admitManagedAcquire(request(`member-local-next-${end}`))).toMatchObject({ machine: { id: first.machine.id } });
        expect(await admitBirth()).not.toBe(false);
        const other = await admitManagedAcquire({ ...request(`other-member-local-${end}`), requesterAccountId: otherMember.id });
        expect(other.machine.id).not.toBe(first.machine.id);
    });

    it('finds the kept sandbox after its owner deletes its only Session', async () => {
        const homeId = await getOrCreateServerIdentityId();
        const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
        const controller = await seedCurrentProvisioner(accountId, homeId);
        await db.machine.update({ where: { id: controller.machineId },
            data: { installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey) } });
        const poolId = randomUUID();
        await db.machinePool.create({ data: { id: poolId, accountId, name: storedPlainPrivateLabel('Kept sandbox pool'),
            members: { create: { machineId: controller.machineId, priorityTier: 0 } } } });
        const id = 'preset-kept-after-owner-delete';
        const definition = taggedPlainPreset({ id, homeId, owner: { kind: 'account', accountId }, name: 'Kept sandbox',
            privateFields: { launch }, controllerPoolId: poolId, simultaneousLimit: { maximum: 1 },
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false });
        const saved = await requestPreset(accountId, 'create', definition);
        expect(saved.statusCode, saved.body).toBe(200);
        const start = (requestId: string) => admitManagedAcquire({
            custodianAccountId: accountId, requesterAccountId: accountId, requestEnvelopeDigest: requestId,
            input: { requestId, continuationPresent: false, acquisitionMode: 'resource-bound', reuseIdle: true,
                input: { selection: { kind: 'preset', homeId, id, revision: 0 }, controller } },
        });
        const first = await start('owner-kept-first');
        const managedId = first.machine.id;
        const correlation = { homeId, managedId, controller, requestId: 'owner-kept-first', expectedIntentRevision: 0 };
        await submitManagedAcquire(correlation);
        await reportManagedAcquire({ ...correlation, result: { kind: 'bound' }, presetContent: definition.content,
            resourceIdentityCommitment: 'A'.repeat(43) });

        const app = createAuthenticatedTestApp();
        const repositoryPresence = vi.fn(async () => ({ ok: true as const, result: { status: 'present' } }));
        app.decorate('forwardRpcForUser', repositoryPresence);
        registerMachinePoolRoutes(app, { io: { in: () => ({ fetchSockets: async () => [{
            data: { clientType: 'machine-scoped', userId: accountId, machineId: controller.machineId },
        }] }) } });
        registerSessionCreateOrLoadRoute(app);
        registerSessionDeleteRoute(app);
        const headers = { 'x-test-user-id': accountId, 'x-happier-account-stored-content-protocol': '4' };
        const resolveLocality = async () => {
            const response = await app.inject({ method: 'POST', url: '/v1/machines/pools/resolve', headers,
                payload: { poolId, requestKey: 'kept-owner-locality', purpose: 'managed-preset',
                    preset: { homeId, id, revision: 0 },
                    repository: { kind: 'github', deployment: 'https://github.com', repository: 'happier/example' } } });
            expect(response.statusCode, response.body).toBe(200);
            return response.json();
        };
        try {
            expect(await resolveLocality()).toMatchObject({ kind: 'resolved', repositoryLocality: 'not_found' });
            await expect(start('owner-kept-before-birth')).rejects.toMatchObject({ code: 'preset_limit_reached' });
            expect((await start('owner-kept-first')).machine.id).toBe(managedId);

            const born = await app.inject({ method: 'POST', url: '/v1/sessions', headers,
                payload: { tag: 'owner-kept-session', metadataLayoutVersion: 1, encryptionMode: 'plain',
                    sharedMetadata: { ciphertext: '{"v":1}' }, ownerMetadata: { t: 'plain', v: { v: 1 } },
                    managedCreation: { homeId, managedId, controller } } });
            expect(born.statusCode, born.body).toBe(200);
            const sessionId = born.json().session.id;
            const deleted = await app.inject({ method: 'DELETE', url: `/v1/sessions/${sessionId}`, headers });
            expect(deleted.statusCode, deleted.body).toBe(200);
            expect(await db.session.count({ where: { managedCreationId: managedId } })).toBe(0);

            expect.soft(await resolveLocality()).toMatchObject({ kind: 'resolved', repositoryLocality: 'matched' });
            expect.soft(repositoryPresence).toHaveBeenCalledWith(expect.objectContaining({
                params: expect.objectContaining({ managedId, requesterAccountId: accountId }),
            }));
            await expect(start('owner-kept-next')).resolves.toMatchObject({ machine: { id: managedId } });
        } finally { await app.close(); }
    });

    it('reuses only an unoccupied kept local resource from the same custodian and preset configuration', async () => {
        const homeId = await getOrCreateServerIdentityId();
        const accountId = 'preset-local-reuse-owner';
        await db.account.create({ data: { id: accountId, encryptionMode: 'plain', publicKey: null } });
        const controller = await seedCurrentProvisioner(accountId, homeId);
        const id = 'preset-local-reuse';
        const definition = taggedPlainPreset({ id, homeId, owner: { kind: 'account', accountId }, name: 'Kept local',
            privateFields: { launch }, controller, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false });
        expect((await requestPreset(accountId, 'create', definition)).statusCode).toBe(200);
        const request = (requestId: string, revision = 0) => ({ custodianAccountId: accountId, requesterAccountId: accountId,
            requestEnvelopeDigest: requestId, input: { requestId, continuationPresent: false,
                acquisitionMode: 'resource-bound' as const, reuseIdle: true as const,
                input: { selection: { kind: 'preset' as const, homeId, id, revision }, controller } } });
        const first = await admitManagedAcquire(request('local-reuse-first'));
        await db.managedMachine.update({ where: { id: first.machine.id }, data: { allocation: 'bound' } });
        const pending = await admitManagedAcquire(request('local-reuse-pending'));
        expect(pending.machine.id).not.toBe(first.machine.id);
        expect((await admitManagedAcquire(request('local-reuse-first'))).machine.id).toBe(first.machine.id);
        await db.session.create({ data: { accountId, tag: 'local-reuse-prior-session', metadata: '{}',
            encryptionMode: 'plain', managedCreationId: first.machine.id, archivedAt: new Date() } });
        const reused = await admitManagedAcquire(request('local-reuse-second'));
        expect(reused.machine.id).toBe(first.machine.id);
        expect(await db.managedMachine.count({ where: { homeId, presetId: id } })).toBe(2);

        const session = await db.session.create({ data: { accountId, tag: 'local-reuse-session', metadata: '{}',
            encryptionMode: 'plain', managedCreationId: first.machine.id } });
        const busy = await admitManagedAcquire(request('local-reuse-busy'));
        expect(busy.machine.id).not.toBe(first.machine.id);
        await db.session.update({ where: { id: session.id }, data: { archivedAt: new Date() } });
        expect((await admitManagedAcquire(request('local-reuse-archived'))).machine.id).toBe(first.machine.id);

        await db.managedMachine.update({ where: { id: first.machine.id }, data: {
            custodianAccountId: (await db.account.create({ data: { encryptionMode: 'plain' } })).id } });
        expect((await admitManagedAcquire(request('local-reuse-custodian'))).machine.id).not.toBe(first.machine.id);
        await db.managedMachine.update({ where: { id: first.machine.id }, data: { custodianAccountId: accountId } });

        const renamedContent = taggedPlainPresetContent('Renamed kept local', { launch });
        expect((await requestPreset(accountId, 'update', { homeId, id, expectedRevision: 0,
            patch: { content: renamedContent, configurationRevision: 0 } })).json())
            .toMatchObject({ kind: 'saved', preset: { revision: 1 } });
        const beforeRenameReuse = await db.managedMachine.count({ where: { presetId: id } });
        expect((await admitManagedAcquire(request('local-reuse-renamed', 1))).machine.id).toBe(first.machine.id);
        expect(await db.managedMachine.count({ where: { presetId: id } })).toBe(beforeRenameReuse);
        expect(first.machine.preset).toMatchObject({ configurationRevision: 0 });

        // Prepare writes opaque private bytes through its existing admitted owner.
        const prepared = await import('./machinePresetService').then(({ updateMachinePreset }) => updateMachinePreset({
            accountId, presetPreparationAdmission: { homeId, id, expectedRevision: 1 },
            input: { homeId, id, expectedRevision: 1, patch: {
                content: taggedPlainPresetContent('Prepared kept local', { launch }),
            } },
        }));
        expect(prepared).toMatchObject({ kind: 'saved', preset: { revision: 2, configurationRevision: 0 } });
        expect((await admitManagedAcquire(request('local-reuse-prepared', 2))).machine.id).toBe(first.machine.id);
        expect(await db.managedMachine.count({ where: { presetId: id } })).toBe(beforeRenameReuse);

        // Unknown legacy snapshots must not match the preset's initial counter.
        await db.$executeRaw`UPDATE "ManagedMachine" SET "presetConfigurationRevision" = NULL WHERE "id" = ${first.machine.id}`;
        expect((await admitManagedAcquire(request('local-reuse-unknown-legacy', 2))).machine.id).not.toBe(first.machine.id);
        await db.$executeRaw`UPDATE "ManagedMachine" SET "presetConfigurationRevision" = 0 WHERE "id" = ${first.machine.id}`;
        expect((await admitManagedAcquire(request('local-reuse-known-legacy', 2))).machine.id).toBe(first.machine.id);

        const changedContent = taggedPlainPresetContent('Changed launch', {
            launch: { ...launch, choices: { image: 'changed' } }, setup: { scripts: [{ body: 'echo changed' }] },
        });
        expect((await requestPreset(accountId, 'update', { homeId, id, expectedRevision: 2,
            patch: { content: changedContent, configurationRevision: 1 } })).json())
            .toMatchObject({ kind: 'saved', preset: { revision: 3, configurationRevision: 1 } });
        const changed = await admitManagedAcquire(request('local-reuse-changed', 3));
        expect(changed.machine.id).not.toBe(first.machine.id);
        expect(changed.machine.preset).toMatchObject({ revision: 3, configurationRevision: 1 });
        await db.managedMachine.update({ where: { id: changed.machine.id }, data: { allocation: 'bound' } });
        await db.session.create({ data: { accountId, tag: 'local-reuse-changed-session', metadata: '{}',
            encryptionMode: 'plain', managedCreationId: changed.machine.id, archivedAt: new Date() } });
        expect((await requestPreset(accountId, 'update', { homeId, id, expectedRevision: 3, patch: {
            content: taggedPlainPresetContent('Changed setup again', {
                launch: { ...launch, choices: { image: 'changed' } }, setup: { scripts: [{ body: 'echo third' }] },
            }), configurationRevision: 2,
        } })).json()).toMatchObject({ kind: 'saved', preset: { revision: 4, configurationRevision: 2 } });
        const third = await admitManagedAcquire(request('local-reuse-third-configuration', 4));
        expect([first.machine.id, changed.machine.id]).not.toContain(third.machine.id);
        expect(third.machine.preset).toMatchObject({ revision: 4, configurationRevision: 2 });
        expect(await admitManagedAcquire(request('local-reuse-changed', 3))).toMatchObject({
            machine: { id: changed.machine.id, preset: { revision: 3, configurationRevision: 1 } },
            presetContent: { content: changedContent },
        });
        expect((await admitManagedAcquire(request('local-reuse-first')))).toMatchObject({
            machine: { id: first.machine.id, preset: { revision: 0, configurationRevision: 0 } },
            presetContent: { content: definition.content },
        });
        await expect(admitManagedAcquire(request('local-reuse-stale-selection', 2)))
            .rejects.toMatchObject({ code: 'request_conflict' });
    });

    it('enforces CAS, archive, replay, and simultaneous capacity without inspecting private content', async () => {
        const homeId = await getOrCreateServerIdentityId();
        const owner = 'preset-structural-cap-owner';
        await db.account.create({ data: { id: owner, encryptionMode: 'plain', publicKey: null } });
        const id = 'preset-structural-cap';
        const opaqueLaunch = {
            provider: { pluginId: 'not.installed.for.server', localId: 'opaque' },
            schemaVersion: 99, name: 'Daemon-only declaration',
            choices: { credentialRef: 'not-a-server-reference', future: true },
        };
        const definition = taggedPlainPreset({
            id, homeId, owner: { kind: 'account', accountId: owner }, name: 'Opaque capacity',
            privateFields: { launch: opaqueLaunch }, simultaneousLimit: { maximum: 1 },
        });
        expect((await requestPreset(owner, 'create', definition)).statusCode).toBe(200);
        const changed = await requestPreset(owner, 'update', { homeId, id, expectedRevision: 0, patch: {
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true,
        } });
        expect(changed.statusCode, changed.body).toBe(200);
        expect(changed.json()).toMatchObject({ kind: 'saved', preset: {
            revision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true,
        } });
        const unchanged = await requestPreset(owner, 'update', { homeId, id, expectedRevision: 1, patch: {
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true,
        } });
        expect(unchanged.json()).toMatchObject({ kind: 'saved', preset: { revision: 1 } });
        const stale = await requestPreset(owner, 'update', { homeId, id, expectedRevision: 0,
            patch: { wakeOnAcceptedMessage: false } });
        expect(stale.statusCode, stale.body).toBe(409);
        expect(stale.json()).toEqual({ kind: 'conflict', currentRevision: 1 });
        const presetContentOverride = createManagedMachinePresetAcquireOverrideV1({
            presetId: id, mode: 'plain', projection: { content: definition.content, recipientEnvelope: null },
            enrollmentIdentity: { kind: 'guestProcess', role: 'sandbox' },
        });
        if (!presetContentOverride) throw new Error('Expected capacity override');

        const attempts = ['one', 'two'].map(suffix => ({
            custodianAccountId: owner, requesterAccountId: owner, requestEnvelopeDigest: 'opaque-cap-' + suffix,
            input: { requestId: 'opaque-cap-' + suffix, continuationPresent: false, input: {
                selection: { kind: 'preset' as const, homeId, id, revision: 1 },
                retention: { kind: 'until-delete' as const }, wakeOnAcceptedMessage: true,
                presetContentOverride,
            } },
        }));
        const results = await Promise.allSettled(attempts.map(attempt => admitManagedAcquire(attempt)));
        const winnerIndex = results.findIndex(result => result.status === 'fulfilled');
        expect(winnerIndex).toBeGreaterThanOrEqual(0);
        expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
        expect(results.filter(result => result.status === 'rejected').map(result => result.reason))
            .toEqual([expect.objectContaining({ code: 'preset_limit_reached' })]);
        const winner = attempts[winnerIndex]!;
        const admission = results[winnerIndex]!;
        if (admission.status !== 'fulfilled') throw new Error('Expected a capacity winner');
        const row = await db.managedMachine.findUniqueOrThrow({ where: { id: admission.value.machine.id } });
        expect(row.launch).toEqual({ contentEncryptionMode: 'plain', content: definition.content, recipients: [] });
        expect(row.reviewedFacts).toBeNull();

        expect((await requestPreset(owner, 'archive', { homeId, id, expectedRevision: 1 })).json())
            .toMatchObject({ kind: 'saved', preset: { revision: 2 } });
        expect(await admitManagedAcquire(winner)).toMatchObject({ replayed: true, machine: { id: admission.value.machine.id } });
        await db.managedMachine.update({ where: { id: row.id }, data: { allocation: 'confirmed-absent' } });
        expect((await requestPreset(owner, 'restore', { homeId, id, expectedRevision: 2 })).json())
            .toMatchObject({ kind: 'saved', preset: { revision: 3 } });
        await expect(inTx(tx => resolveMachinePresetForAcquireInTx(tx, {
            accountId: owner, homeId, id, revision: 3,
        }))).resolves.toMatchObject({ kind: 'ready', presetContent: { content: definition.content, recipients: [] } });
    });

    it.each(['member-unqualified', 'member-different', 'member-wake', 'member-omits', 'member-matches', 'owner-customizes'] as const)(
        'admits delegated retention only from the custodian policy (%s)', async scenario => {
        const homeId = await getOrCreateServerIdentityId();
        const owner = `policy-owner-${scenario}`;
        const member = `policy-member-${scenario}`;
        await db.account.createMany({ data: [owner, member].map(id => ({ id, publicKey: null, encryptionMode: 'plain' })) });
        const team = await db.team.create({ data: { name: 'Policy authority Team' } });
        await db.teamMembership.createMany({ data: [{ teamId: team.id, accountId: owner, role: 'admin' },
            { teamId: team.id, accountId: member, role: 'member' }] });
        const controller = await seedCurrentProvisioner(owner, homeId);
        const definition = taggedPlainPreset({ id: `policy-preset-${scenario}`, homeId,
            owner: { kind: 'team', teamId: team.id }, name: 'Owner policy', privateFields: { launch },
            controller, teamAcquireDelegated: true });
        expect((await requestPreset(owner, 'create', definition)).statusCode).toBe(200);
        const { category: _category, ...ownerPolicy } = resolveMachineRetentionPolicyV1({
            billing: { location: 'local', stoppedBilling: 'not-billed' }, nativeCapabilities: { supportedIntents: ['start', 'stop', 'delete'] } });
        const customPolicy = { retention: { kind: 'unused' as const, afterMs: 17, effect: 'delete' as const }, wakeOnAcceptedMessage: true };
        const requested = scenario === 'member-omits' ? {} : scenario === 'member-matches' ? ownerPolicy
            : scenario === 'member-wake' ? { ...ownerPolicy, wakeOnAcceptedMessage: !ownerPolicy.wakeOnAcceptedMessage } : customPolicy;
        const actionInput = { selection: { kind: 'preset', homeId, id: definition.id, revision: 0 }, controller, ...requested };
        const input = ManagedAcquireInputV1Schema.parse(actionInput);
        const requestId = `policy-request-${scenario}`;
        const presetPolicy = scenario === 'owner-customizes' ? customPolicy : ownerPolicy;
        const request = { custodianAccountId: owner, requesterAccountId: scenario === 'owner-customizes' ? owner : member,
            managedAcquireDelegation: true as const,
            requestEnvelopeDigest: requestId, input: { requestId, continuationPresent: false, input,
                ...(scenario === 'member-unqualified' ? {} : { presetPolicy,
                    originalActionEnvelope: ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId, input: actionInput }) }) } };
        if (scenario === 'member-unqualified' || scenario === 'member-different' || scenario === 'member-wake') {
            await expect(admitManagedAcquire(request)).rejects.toMatchObject({ code: 'permission_denied' });
            expect(await db.managedMachine.count({ where: { admittedActionRequestId: requestId } })).toBe(0);
        } else {
            const admitted = await admitManagedAcquire(request);
            expect(admitted.machine).toMatchObject({ retention: presetPolicy.retention, wakeOnAcceptedMessage: presetPolicy.wakeOnAcceptedMessage });
            expect(await db.machineGrant.count({ where: { principalKind: 'account', machineId: controller.machineId, accountId: member } })).toBe(0);
        }
    });

    it('takes the same unstarted computer when an encrypted member presses again on a Team Preset', async () => {
        const homeId = await getOrCreateServerIdentityId();
        const owner = 'pressed-team-owner';
        const member = 'pressed-team-member';
        await db.account.createMany({ data: [owner, member].map(id => ({
            id, encryptionMode: 'e2ee', ...createSignedAccountContentBinding(tweetnacl.box.keyPair().publicKey),
        })) });
        const team = await db.team.create({ data: { name: 'Pressed Team' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner, role: 'admin' },
            { teamId: team.id, accountId: member, role: 'member' },
        ] });
        const controller = await seedCurrentProvisioner(owner, homeId);
        const id = 'pressed-team-preset';
        const target = { homeId, owner: { kind: 'team' as const, teamId: team.id }, controller };
        await enrollPresetAccounts(owner, member);
        const census = await readReadyPresetRecipientCensus(owner, target);
        const sealed = await sealManagedMachinePresetContentV1({ presetId: id, mode: 'e2ee', homeId, actor: null, teamId: team.id,
            content: { v: 1, name: 'Team computer', launch }, recipientCensus: census.recipients, randomBytes: tweetnacl.randomBytes });
        const definition = { ...target, id, teamAcquireDelegated: true, simultaneousLimit: { maximum: 1 },
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false, contentEncryptionMode: 'e2ee', ...sealed };
        expect((await requestPreset(owner, 'create', definition)).statusCode).toBe(200);
        const input = ManagedAcquireInputV1Schema.parse({
            selection: { kind: 'preset', homeId, id: definition.id, revision: 0 }, controller, reuse: true,
        });
        const presetPolicy = { retention: { kind: 'until-delete' as const }, wakeOnAcceptedMessage: false };
        const press = (requestId: string) => admitManagedAcquire({
            custodianAccountId: owner, requesterAccountId: member, managedAcquireDelegation: true,
            requestEnvelopeDigest: requestId, input: { requestId, continuationPresent: false, input, presetPolicy,
                originalActionEnvelope: ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId, input }) },
        });
        const first = await press('first-team-press');
        expect(first).toMatchObject({ replayed: false, machine: { id: expect.any(String) } });
        expect(first.machine.enrolledMachineId).toBeUndefined();
        const guestId = 'pressed-team-guest';
        await db.machine.create({ data: { id: guestId, accountId: member, active: true, accessClass: 'restricted',
            metadata: '{}', managedActivityKind: 'idle' } });
        await db.managedMachine.update({ where: { id: first.machine.id }, data: { enrolledMachineId: guestId, allocation: 'bound' } });
        expect(await press('second-team-press')).toMatchObject({ replayed: true,
            machine: { id: first.machine.id, creationRequestId: 'first-team-press', enrolledMachineId: guestId } });
        expect(await db.managedMachine.count({ where: { presetId: definition.id } })).toBe(1);
        expect(await db.automationRun.count({ where: { accountId: member } })).toBe(0);
    });

    it('uses current Team membership and controller ownership for delegation without creating a Machine grant', async () => {
        const homeId = await getOrCreateServerIdentityId();
        const owner = 'preset-team-owner';
        const admin = 'preset-team-admin';
        const member = 'preset-team-member';
        const homeAdmin = 'preset-team-home-admin';
        await db.account.createMany({ data: [owner, admin, member, homeAdmin].map(id => ({
            id, encryptionMode: 'plain', publicKey: null,
        })) });
        await db.account.update({ where: { id: homeAdmin }, data: { homeRole: 'admin' } });
        const team = await db.team.create({ data: { name: 'Structural preset Team' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner, role: 'admin' },
            { teamId: team.id, accountId: admin, role: 'admin' },
            { teamId: team.id, accountId: member, role: 'member' },
        ] });
        const controller = await seedCurrentProvisioner(owner, homeId);
        const definition = taggedPlainPreset({
            id: 'preset-team-delegated', homeId, owner: { kind: 'team', teamId: team.id },
            name: 'Private Team launch', privateFields: { launch }, controller, teamAcquireDelegated: true,
        });
        expect((await requestPreset(owner, 'create', definition)).statusCode).toBe(200);
        expect((await requestPreset(member, 'get', { homeId, id: definition.id })).json())
            .toMatchObject({ kind: 'found', preset: { content: definition.content, recipients: [] } });
        expect((await requestPreset(homeAdmin, 'get', { homeId, id: definition.id })).statusCode).toBe(404);
        expect((await requestPreset(member, 'archive', { homeId, id: definition.id, expectedRevision: 0 })).statusCode).toBe(404);
        expect((await requestPreset(admin, 'update', { homeId, id: definition.id, expectedRevision: 0,
            patch: { teamAcquireDelegated: false } })).json()).toEqual({ kind: 'refused', code: 'permission_denied' });
        // A Team preset manager without controller Manage may repair recipients, never change the recipe counter.
        expect((await requestPreset(admin, 'update', { homeId, id: definition.id, expectedRevision: 0,
            patch: { recipients: [] } })).json()).toMatchObject({ kind: 'saved', preset: { revision: 0, configurationRevision: 0 } });
        expect((await requestPreset(admin, 'update', { homeId, id: definition.id, expectedRevision: 0,
            patch: { recipients: [], configurationRevision: 1 } })).json()).toEqual({ kind: 'refused', code: 'permission_denied' });
        expect(await db.managedMachinePreset.findUniqueOrThrow({ where: { id: definition.id } }))
            .toMatchObject({ revision: 0, configurationRevision: 0 });

        await expect(inTx(tx => resolveMachinePresetForAcquireInTx(tx, {
            accountId: member, homeId, id: definition.id, revision: 0,
        }))).resolves.toMatchObject({ kind: 'ready', delegated: true, custodianAccountId: owner });
        expect(await db.machineGrant.count({ where: { principalKind: 'account', machineId: controller.machineId, accountId: member } })).toBe(0);

        await db.machine.update({ where: { id: controller.machineId }, data: {
            metadata: encodePlainMachineStoredContent({}),
            dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
        } });
        expect(await inTx(tx => setMachineAccessGrantInTx(tx, {
            machineId: controller.machineId, actorAccountId: owner,
            principal: { kind: 'team', teamId: team.id }, level: 'admin',
        }))).toMatchObject({ kind: 'saved' });
        await expect(inTx(tx => resolveMachinePresetForAcquireInTx(tx, {
            accountId: member, homeId, id: definition.id, revision: 0,
        }))).resolves.toMatchObject({ kind: 'ready', delegated: true, custodianAccountId: owner });
        await db.managedMachinePreset.update({ where: { id: definition.id }, data: { teamAcquireDelegated: false } });
        await expect(inTx(tx => resolveMachinePresetForAcquireInTx(tx, {
            accountId: member, homeId, id: definition.id, revision: 0,
        }))).resolves.toMatchObject({ kind: 'ready', delegated: false, custodianAccountId: owner });
        await db.managedMachinePreset.update({ where: { id: definition.id }, data: { teamAcquireDelegated: true } });
        await db.teamMembership.delete({ where: { teamId_accountId: { teamId: team.id, accountId: owner } } });
        await expect(inTx(tx => resolveMachinePresetForAcquireInTx(tx, {
            accountId: member, homeId, id: definition.id, revision: 0,
        }))).rejects.toMatchObject({ code: 'permission_denied' });

        await db.teamMembership.update({ where: { teamId_accountId: { teamId: team.id, accountId: member } },
            data: { status: 'suspended' } });
        expect((await requestPreset(member, 'get', { homeId, id: definition.id })).statusCode).toBe(404);
        expect((await requestPreset(member, 'list', { homeId, owner: { kind: 'team', teamId: team.id } })).json())
            .toEqual({ kind: 'listed', presets: [] });
        await expect(inTx(tx => resolveMachinePresetForAcquireInTx(tx, {
            accountId: member, homeId, id: definition.id, revision: 0,
        }))).resolves.toEqual({ kind: 'refused', code: 'preset_not_found' });
    });

    it('inherits Team archive without rewriting the opaque stored preset row', async () => {
        const homeId = await getOrCreateServerIdentityId();
        const owner = 'preset-team-archive-owner';
        const member = 'preset-team-archive-member';
        const outsider = 'preset-team-archive-outsider';
        await db.account.createMany({ data: [owner, member, outsider].map(id => ({
            id, encryptionMode: 'plain', publicKey: null,
        })) });
        const team = await db.team.create({ data: { name: 'Archived opaque presets' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner, role: 'admin' },
            { teamId: team.id, accountId: member, role: 'member' },
        ] });
        const controller = await seedCurrentProvisioner(owner, homeId);
        const definition = taggedPlainPreset({
            id: 'preset-team-archive', homeId, owner: { kind: 'team', teamId: team.id },
            name: 'Archived private setup', privateFields: { setup: { scripts: [{ body: 'echo retained' }] } },
            controller, teamAcquireDelegated: true,
        });
        expect((await requestPreset(owner, 'create', definition)).statusCode).toBe(200);
        for (const [actor, count] of [[member, 1], [outsider, 0]] as const) {
            expect((await requestPreset(actor, 'list', { homeId, projection: 'count' })).json())
                .toEqual({ kind: 'count', count });
        }
        expect(await inTx(tx => archiveTeamInTx(tx, { actorAccountId: owner, teamId: team.id }))).toMatchObject({ ok: true });
        const archivedAt = (await db.team.findUniqueOrThrow({ where: { id: team.id } })).archivedAt?.getTime();
        expect(archivedAt).toEqual(expect.any(Number));
        for (const actor of [owner, member]) {
            expect((await requestPreset(actor, 'get', { homeId, id: definition.id })).json())
                .toMatchObject({ kind: 'found', preset: { id: definition.id, revision: 0, archivedAt } });
            expect((await requestPreset(actor, 'list', { homeId, owner: definition.owner })).json())
                .toEqual({ kind: 'listed', presets: [] });
            expect((await requestPreset(actor, 'list', {
                homeId, owner: definition.owner, includeArchived: true,
            })).json()).toMatchObject({ kind: 'listed', presets: [{ id: definition.id, archivedAt }] });
        }
        expect((await requestPreset(member, 'list', { homeId, projection: 'count' })).json())
            .toEqual({ kind: 'count', count: 0 });
        expect((await db.managedMachinePreset.findUniqueOrThrow({ where: { id: definition.id } })).archivedAt).toBeNull();
        await expect(inTx(tx => resolveMachinePresetForAcquireInTx(tx, {
            accountId: owner, homeId, id: definition.id, revision: 0,
        }))).resolves.toEqual({ kind: 'refused', code: 'preset_archived' });
        expect((await requestPreset(member, 'archive', { homeId, id: definition.id, expectedRevision: 0 })).statusCode).toBe(404);
        expect((await requestPreset(outsider, 'get', { homeId, id: definition.id })).statusCode).toBe(404);
        expect(await inTx(tx => restoreTeamInTx(tx, { actorAccountId: owner, teamId: team.id }))).toMatchObject({ ok: true });
        const restored = await requestPreset(owner, 'get', { homeId, id: definition.id });
        expect(restored.statusCode, restored.body).toBe(200);
        expect(restored.json().preset).not.toHaveProperty('archivedAt');
        expect((await requestPreset(member, 'list', { homeId, projection: 'count' })).json())
            .toEqual({ kind: 'count', count: 1 });
    });

    it.each(['preset', 'session'] as const)('admits an Account-hosted E2EE preset without a controller declaration (%s)', async start => {
        const homeId = await getOrCreateServerIdentityId();
        const owner = 'preset-account-hosted-owner-' + start;
        const keys = tweetnacl.box.keyPair();
        await db.account.create({ data: {
            id: owner, encryptionMode: 'e2ee', ...createSignedAccountContentBinding(keys.publicKey),
        } });
        const id = 'preset-account-hosted-' + start;
        const recipientKeys = await enrollPresetAccounts(owner);
        const census = await readReadyPresetRecipientCensus(owner, {
            homeId, owner: { kind: 'account', accountId: owner },
        });
        const accountHostedLaunch = {
            provider: { pluginId: 'account.hosted.not-installed', localId: 'opaque-host' },
            schemaVersion: 1, name: 'Account-hosted private launch', choices: { deferredCredential: 'opaque' },
        };
        const sealed = await sealManagedMachinePresetContentV1({
            presetId: id, mode: 'e2ee', homeId, actor: null,
            content: { v: 1, name: 'Account-hosted private preset', launch: accountHostedLaunch },
            recipientCensus: census.recipients, randomBytes: tweetnacl.randomBytes,
        });
        const presetRetention = { kind: 'unused' as const, afterMs: 3_600_000, effect: 'stop' as const };
        const reviewedRetention = { ...presetRetention, afterMs: 1_800_000 };
        const saved = await requestPreset(owner, 'create', {
            id, homeId, owner: { kind: 'account', accountId: owner }, contentEncryptionMode: 'e2ee',
            content: sealed.content, recipients: sealed.recipients,
            retention: presetRetention, wakeOnAcceptedMessage: true,
        });
        expect(saved.statusCode, saved.body).toBe(200);
        const selected = await inTx(tx => resolveMachinePresetForAcquireInTx(tx, {
            accountId: owner, homeId, id, revision: 0,
        }));
        expect(selected).toMatchObject({ kind: 'ready', delegated: false, custodianAccountId: owner,
            presetContent: { content: sealed.content, recipients: sealed.recipients } });
        if (selected.kind !== 'ready') throw new Error('Expected Account-hosted preset selection');
        expect(selected.preset).not.toHaveProperty('controller');
        const ownerEnvelope = sealed.recipients.find(recipient => recipient.accountId === owner)?.envelope;
        if (!ownerEnvelope) throw new Error('Expected Account-hosted recipient envelope');
        const presetContentOverride = createManagedMachinePresetAcquireOverrideV1({
            presetId: id, mode: 'e2ee', projection: { content: sealed.content, recipientEnvelope: ownerEnvelope },
            accountId: owner, dataKey: await recipientKeys.dataKey(owner, ownerEnvelope.encryptedDataKey),
            enrollmentIdentity: { kind: 'guestProcess', role: 'sandbox' }, randomBytes: tweetnacl.randomBytes,
        });
        if (!presetContentOverride) throw new Error('Expected Account-hosted override');
        const admitted = await admitManagedAcquire({
            custodianAccountId: owner, requesterAccountId: owner, requestEnvelopeDigest: id,
            input: { requestId: id, continuationPresent: start === 'session', input: {
                selection: { kind: 'preset' as const, homeId, id, revision: 0 },
                retention: reviewedRetention, wakeOnAcceptedMessage: false,
                presetContentOverride,
            } },
        });
        expect(admitted).toMatchObject({ machine: { preset: { id, revision: 0 },
            retention: start === 'session' ? reviewedRetention : presetRetention, wakeOnAcceptedMessage: start === 'preset' },
            presetContent: { content: sealed.content, recipients: sealed.recipients } });
        expect(admitted.machine).not.toHaveProperty('controller');
        expect(admitted.machine).not.toHaveProperty('launch');
        expect((await requestPreset(owner, 'get', { homeId, id })).json()).toMatchObject({
            kind: 'found', preset: { revision: 0, retention: presetRetention, wakeOnAcceptedMessage: true },
        });
    });

    it('resolves exact delegated acquire custody without a controller grant and withdraws it at the next admission', async () => {
        const homeId = await getOrCreateServerIdentityId();
        const owner = 'preset-exact-custodian';
        const member = 'preset-exact-member';
        const stranger = 'preset-exact-stranger';
        await db.account.createMany({ data: [owner, member, stranger].map(id => ({ id, encryptionMode: 'plain', publicKey: null })) });
        const team = await db.team.create({ data: { name: 'Exact delegated Team' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner, role: 'admin' },
            { teamId: team.id, accountId: member, role: 'member' },
        ] });
        const controller = { machineId: 'exact-preset-controller', installationId: 'exact-preset-installation' };
        const keys = installationKeyPairFixture();
        const recipient = installationRecipientAnswerFixture(keys, controller.installationId);
        await db.machine.create({ data: { id: controller.machineId, accountId: owner, metadata: '{}',
            installationId: controller.installationId, installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
            installationXWingPublicKey: installationXWingPublicKeyFixture(keys.publicKey) } });
        const definition = taggedPlainPreset({ id: 'exact-delegated-preset', homeId,
            owner: { kind: 'team', teamId: team.id }, name: 'Private exact preset',
            privateFields: { launch: { provider: { pluginId: 'missing.private.provider', localId: 'opaque' },
                schemaVersion: 44, choices: { credential: 'unavailable' } } },
            controller, teamAcquireDelegated: true, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false });
        expect((await requestPreset(owner, 'create', definition)).statusCode).toBe(200);
        const payload = { homeId, id: definition.id, revision: 0, controller };
        const resolved = await requestPreset(member, 'resolve-acquire', payload);
        expect(resolved.statusCode, resolved.body).toBe(200);
        expect(resolved.json()).toEqual({ kind: 'resolved', controller,
            controllerAccess: { custodian: { accountId: owner }, installationMlDsa65PublicKey: encodeBase64(keys.publicKey, 'base64url'),
                recipient: { installationXWingPublicKey: recipient.installationXWingPublicKey } } });
        expect(resolved.body).not.toContain('missing.private.provider');
        const admitted = await admitManagedAcquire({ requesterAccountId: member, custodianAccountId: owner,
            managedAcquireDelegation: true,
            requestEnvelopeDigest: 'exact-member-opaque-admission', input: {
                requestId: 'exact-member-opaque-admission', continuationPresent: false, input: {
                    selection: { kind: 'preset', homeId, id: definition.id, revision: 0 }, controller,
                    retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
                    presetContentOverride: { content: definition.content },
                },
            } });
        expect(admitted.machine).toMatchObject({ custodianAccountId: owner, enrollmentAccountId: member,
            controller, preset: { id: definition.id, revision: 0 } });
        expect((await requestPreset(owner, 'resolve-acquire', payload)).json()).toMatchObject({ kind: 'resolved', controller });
        expect((await requestPreset(stranger, 'resolve-acquire', payload)).json()).toMatchObject({ kind: 'refused', code: 'preset_not_found' });
        expect((await requestPreset(member, 'resolve-acquire', { ...payload, controllerAccess: { custodian: { accountId: member } } })).json())
            .toMatchObject({ kind: 'refused', code: 'invalid_request' });
        await db.managedMachinePreset.update({ where: { id: definition.id }, data: { teamAcquireDelegated: false } });
        expect((await requestPreset(member, 'resolve-acquire', payload)).json()).toMatchObject({ kind: 'refused', code: 'permission_denied' });
        await db.managedMachinePreset.update({ where: { id: definition.id }, data: { teamAcquireDelegated: true } });
        expect((await requestPreset(member, 'resolve-acquire', { ...payload, controller: { ...controller, installationId: 'other' } })).json())
            .toMatchObject({ kind: 'refused', code: 'controller_retired' });
        await db.teamMembership.deleteMany({ where: { teamId: team.id, accountId: member } });
        const withdrawn = await requestPreset(member, 'resolve-acquire', payload);
        expect(withdrawn.json()).toMatchObject({ kind: 'refused', code: 'preset_not_found' });
        expect(withdrawn.json()).not.toHaveProperty('controllerAccess');
    });

    it('resolves a delegated Team pool structurally without provider or credential review', async () => {
        const homeId = await getOrCreateServerIdentityId();
        const owner = 'preset-team-pool-owner';
        const member = 'preset-team-pool-member';
        const stranger = 'preset-team-pool-stranger';
        await db.account.createMany({ data: [owner, member, stranger].map(id => ({
            id, encryptionMode: 'plain', publicKey: null,
        })) });
        const team = await db.team.create({ data: { name: 'Structural pool Team' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner, role: 'admin' },
            { teamId: team.id, accountId: member, role: 'member' },
        ] });
        const controller = { machineId: 'preset-team-pool-controller', installationId: 'preset-team-pool-installation' };
        const lowerTierController = { machineId: 'preset-team-pool-lower', installationId: 'preset-team-pool-lower-installation' };
        const controllerKeys = installationKeyPairFixture();
        const recipient = installationRecipientAnswerFixture(controllerKeys, controller.installationId);
        await db.machine.create({ data: {
            id: controller.machineId, accountId: owner, metadata: '{}', installationId: controller.installationId,
            installationMlDsa65PublicKey: new Uint8Array(controllerKeys.publicKey), pluginMaterializationRevision: BigInt(1),
            installationXWingPublicKey: installationXWingPublicKeyFixture(controllerKeys.publicKey),
        } });
        await db.machine.create({ data: {
            id: lowerTierController.machineId, accountId: owner, metadata: '{}', installationId: lowerTierController.installationId,
            installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey), pluginMaterializationRevision: BigInt(1),
        } });
        const poolId = 'bcace3b7-3a1b-4f20-9e4c-5bd9a9a4d31a';
        await db.machinePool.create({ data: { id: poolId, accountId: owner, teamId: team.id, name: storedPlainPrivateLabel('Opaque Team pool'),
            members: { create: [{ machineId: controller.machineId, priorityTier: 0 },
                { machineId: lowerTierController.machineId, priorityTier: 1 }] } } });
        const opaqueLaunch = {
            provider: { pluginId: 'missing.private.provider', localId: 'opaque' },
            schemaVersion: 44, name: 'Never server-reviewed',
            choices: { credential: 'missing', daemonOnly: true },
        };
        const definition = taggedPlainPreset({
            id: 'preset-team-pool', homeId, owner: { kind: 'team', teamId: team.id },
            name: 'Private pooled preset', privateFields: { launch: opaqueLaunch },
            controllerPoolId: poolId, teamAcquireDelegated: true,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
        });
        expect((await requestPreset(owner, 'create', definition)).statusCode).toBe(200);

        const app = createAuthenticatedTestApp();
        const repositoryPresence = vi.fn(async () => ({ ok: true as const, result: { status: 'present' } }));
        app.decorate('forwardRpcForUser', repositoryPresence);
        registerMachinePoolRoutes(app, { io: { in: () => ({ fetchSockets: async () => [controller, lowerTierController].map(candidate => ({
            data: { clientType: 'machine-scoped', userId: owner, machineId: candidate.machineId },
        })) }) } });
        await app.ready();
        const payload = { poolId, requestKey: 'team-pool-opaque', purpose: 'managed-preset' as const,
            preset: { homeId, id: definition.id, revision: 0 } };
        try {
            const resolved = await app.inject({ method: 'POST', url: '/v1/machines/pools/resolve',
                headers: { 'x-test-user-id': member }, payload });
            expect(resolved.statusCode, resolved.body).toBe(200);
            expect(resolved.json()).toMatchObject({ kind: 'resolved', poolId, machineId: controller.machineId,
                managedPreset: {
                    preset: { id: definition.id, revision: 0, contentEncryptionMode: 'plain' },
                    controller,
                    controllerAccess: { custodian: { accountId: owner }, installationMlDsa65PublicKey: expect.any(String),
                        recipient: { installationXWingPublicKey: recipient.installationXWingPublicKey } },
                    retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
                } });
            for (const key of ['content', 'recipients', 'launch', 'setup', 'credentials', 'provisioner', 'reviewedFacts']) {
                expect(resolved.json().managedPreset).not.toHaveProperty(key);
            }
            expect(resolved.body).not.toContain('missing.private.provider');
            expect(resolved.body).not.toContain('Never server-reviewed');

            const withoutRequesterCache = await app.inject({ method: 'POST', url: '/v1/machines/pools/resolve',
                headers: { 'x-test-user-id': member }, payload: { ...payload,
                    repository: { kind: 'github', deployment: 'https://github.com', repository: 'happier/example' } } });
            expect(withoutRequesterCache.statusCode, withoutRequesterCache.body).toBe(200);
            expect(withoutRequesterCache.json()).toMatchObject({ kind: 'resolved', machineId: controller.machineId,
                repositoryLocality: 'not_found' });
            expect(repositoryPresence).not.toHaveBeenCalled();

            const managedId = 'team-pool-requester-cache';
            await db.managedMachine.create({ data: { id: managedId, homeId, custodianAccountId: owner,
                controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId,
                presetId: definition.id, presetRevision: 0, presetConfigurationRevision: 0,
                admittedActionRequestId: 'team-pool-requester-cache',
                admittedInput: { acquisitionMode: 'resource-bound', reuseIdle: true,
                    enrollmentAccountId: member, resourceBoundSessionEnded: true },
                launch: { contentEncryptionMode: 'plain', content: definition.content, recipients: [] },
                allocation: 'bound', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } });
            await db.managedMachine.create({ data: { id: 'team-pool-lower-requester-cache', homeId, custodianAccountId: owner,
                controllerMachineId: lowerTierController.machineId, controllerInstallationId: lowerTierController.installationId,
                presetId: definition.id, presetRevision: 0, presetConfigurationRevision: 0,
                admittedActionRequestId: 'team-pool-lower-requester-cache',
                admittedInput: { acquisitionMode: 'resource-bound', reuseIdle: true,
                    enrollmentAccountId: member, resourceBoundSessionEnded: true },
                launch: { contentEncryptionMode: 'plain', content: definition.content, recipients: [] },
                allocation: 'bound', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } });
            const withRequesterCache = await app.inject({ method: 'POST', url: '/v1/machines/pools/resolve',
                headers: { 'x-test-user-id': member }, payload: { ...payload,
                    repository: { kind: 'github', deployment: 'https://github.com', repository: 'happier/example' } } });
            expect(withRequesterCache.statusCode, withRequesterCache.body).toBe(200);
            expect(withRequesterCache.json()).toMatchObject({ kind: 'resolved', machineId: controller.machineId,
                repositoryLocality: 'matched' });
            expect(repositoryPresence).toHaveBeenCalledOnce();
            expect(repositoryPresence).toHaveBeenCalledWith({ userId: owner,
                method: `${controller.machineId}:managed.repositoryPresence.read.v1`,
                params: { machineId: controller.machineId, managedId, requesterAccountId: member,
                    repository: { kind: 'github', deployment: 'https://github.com', repository: 'happier/example' } } });
            repositoryPresence.mockResolvedValue({ ok: true, result: { status: 'unavailable' } });
            const unknownPresence = await app.inject({ method: 'POST', url: '/v1/machines/pools/resolve',
                headers: { 'x-test-user-id': member }, payload: { ...payload,
                    repository: { kind: 'github', deployment: 'https://github.com', repository: 'happier/example' } } });
            expect(unknownPresence.statusCode, unknownPresence.body).toBe(200);
            expect(unknownPresence.json()).toMatchObject({ kind: 'resolved', machineId: controller.machineId,
                repositoryLocality: 'unavailable' });

            const denied = await app.inject({ method: 'POST', url: '/v1/machines/pools/resolve',
                headers: { 'x-test-user-id': stranger }, payload });
            expect(denied.json()).toMatchObject({ kind: 'unavailable', code: 'preset_not_found' });
            await db.machinePoolMember.updateMany({ where: { poolId }, data: { enabled: false } });
            const empty = await app.inject({ method: 'POST', url: '/v1/machines/pools/resolve',
                headers: { 'x-test-user-id': member }, payload });
            expect(empty.json()).toMatchObject({ kind: 'unavailable', code: 'pool_no_available_machine', reason: 'empty' });
        } finally {
            await app.close();
        }

        await db.machinePoolMember.updateMany({ where: { poolId }, data: { enabled: true } });
        const selected = await inTx(tx => resolveMachinePresetForAcquireInTx(tx, {
            accountId: member, homeId, id: definition.id, revision: 0, boundController: controller,
        }));
        expect(selected).toMatchObject({ kind: 'ready', delegated: true, custodianAccountId: owner,
            presetContent: { content: definition.content, recipients: [] } });
        const presetContentOverride = createManagedMachinePresetAcquireOverrideV1({
            presetId: definition.id, mode: 'plain', projection: { content: definition.content, recipientEnvelope: null },
            enrollmentIdentity: { kind: 'guestProcess', role: 'sandbox' },
        });
        if (!presetContentOverride) throw new Error('Expected Team pool override');
        const acquired = await admitManagedAcquire({
            custodianAccountId: owner, requesterAccountId: member, requestEnvelopeDigest: 'team-pool-opaque',
            managedAcquireDelegation: true,
            input: { requestId: 'team-pool-opaque', continuationPresent: false, input: {
                selection: { kind: 'preset' as const, homeId, id: definition.id, revision: 0 },
                controller, retention: { kind: 'until-delete' as const }, wakeOnAcceptedMessage: false,
                presetContentOverride,
            } },
        });
        expect(acquired).toMatchObject({ machine: { enrollmentAccountId: member, custodianAccountId: owner, controller },
            presetContent: { content: definition.content, recipients: [] } });
        expect(acquired.machine).not.toHaveProperty('launch');
        expect(acquired.machine).not.toHaveProperty('reviewedFacts');
        expect(await db.machineGrant.count({ where: { principalKind: 'account', machineId: controller.machineId, accountId: member } })).toBe(0);
    });

    it('resolves an Account pool with opaque unavailable private content without exposing it', async () => {
        const homeId = await getOrCreateServerIdentityId();
        const owner = 'preset-account-pool-owner';
        await db.account.create({ data: { id: owner, encryptionMode: 'plain', publicKey: null } });
        const controller = { machineId: 'preset-account-pool-controller', installationId: 'preset-account-pool-installation' };
        await db.machine.create({ data: {
            id: controller.machineId, accountId: owner, metadata: '{}', installationId: controller.installationId,
            installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey), pluginMaterializationRevision: BigInt(1),
        } });
        const poolId = '1fb68721-4f3b-4cbd-a696-3ca3d399ff22';
        await db.machinePool.create({ data: { id: poolId, accountId: owner, name: 'Opaque Account pool',
            members: { create: { machineId: controller.machineId, priorityTier: 0 } } } });
        const opaqueLaunch = {
            provider: { pluginId: 'account.pool.not-installed', localId: 'opaque' },
            schemaVersion: 71, name: 'Hidden Account pool declaration',
            choices: { credentialRef: 'missing', opaque: true },
        };
        const definition = taggedPlainPreset({
            id: 'preset-account-pool', homeId, owner: { kind: 'account', accountId: owner },
            name: 'Private Account pool preset', privateFields: { launch: opaqueLaunch }, controllerPoolId: poolId,
        });
        const saved = await requestPreset(owner, 'create', definition);
        expect(saved.statusCode, saved.body).toBe(200);

        const app = createAuthenticatedTestApp();
        registerMachinePoolRoutes(app, { io: { in: () => ({ fetchSockets: async () => [{
            data: { clientType: 'machine-scoped', userId: owner, machineId: controller.machineId },
        }] }) } });
        await app.ready();
        try {
            const resolved = await app.inject({ method: 'POST', url: '/v1/machines/pools/resolve',
                headers: { 'x-test-user-id': owner }, payload: {
                    poolId, requestKey: 'account-pool-opaque', purpose: 'managed-preset',
                    preset: { homeId, id: definition.id, revision: 0 },
                } });
            expect(resolved.statusCode, resolved.body).toBe(200);
            expect(resolved.json()).toMatchObject({ kind: 'resolved', machineId: controller.machineId,
                managedPreset: {
                    preset: { id: definition.id, revision: 0, contentEncryptionMode: 'plain' },
                    controller,
                    controllerAccess: { custodian: { accountId: owner }, installationMlDsa65PublicKey: expect.any(String) },
                } });
            for (const key of ['content', 'recipients', 'launch', 'setup', 'credentials', 'provisioner', 'reviewedFacts']) {
                expect(resolved.json().managedPreset).not.toHaveProperty(key);
            }
            expect(resolved.body).not.toContain('account.pool.not-installed');
            expect(resolved.body).not.toContain('Hidden Account pool declaration');
        } finally {
            await app.close();
        }

        await expect(inTx(tx => resolveMachinePresetForAcquireInTx(tx, {
            accountId: owner, homeId, id: definition.id, revision: 0, boundController: controller,
        }))).resolves.toMatchObject({ kind: 'ready', delegated: false, custodianAccountId: owner,
            presetContent: { content: definition.content, recipients: [] } });
    });
});
