import { PluginAvailabilityIntentReadActionOutputV1Schema } from '@happier-dev/protocol/plugins/availability';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { resetPendingQueueState } from '@/sync/engine/pending/pendingQueueV2.testHelpers';
import { upsertServerProfile, setServerProfileIdentityForUrl, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { createDefaultActionExecutor } from './defaultActionExecutor';
import type { ArtifactCreateRequest } from '@/sync/domains/artifacts/artifactTypes';
import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { ExternalActionRequestEnvelopeV1Schema, ExternalActionRequestEnvelopeV2Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { openExternalActionRequestV2, prepareExternalActionResponseV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { StoredApprovalRequestSchema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { captureLazyActionAccountContext } from './actionAccountContext';
import { createServedMachineActionRelay, servedMachineActionRelayInstallationPublicKey } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createAccountEncryptionCurrentnessFixtureForCredentials, createE2eeAccountScopedStorageFixture, createPlainAccountActionAdmissionHttpResponse } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { ActionOperationSnapshotV1Schema } from '@happier-dev/protocol/actions/operations/v1';
import { actionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';
import { ActionsSettingsV1Schema, setScopedActionApprovalPreference } from '@happier-dev/protocol/actions/actionSettings';
import { ManagedMachineEnrollmentIdentityV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { replacePluginAccountAvailabilityProjection, clearPluginAccountAvailabilityProjection } from '@/sync/domains/plugins/availability/projection';
import { ManagedAcquireInputV1Schema, ManagedMachineActionOutputSchemasV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { openManagedOneOffSetupContentV1 } from '@happier-dev/protocol/machines/managed/managedOneOffSetupContentV1';
import { buildManagedConfigurationFactsV1 } from '@happier-dev/protocol/machines/managed/managedConfigurationV1';
import { createPluginJsonSchemaZodValueAdapter } from '@happier-dev/protocol/plugins/actions/json-schema-validation';

// The app-package inventory is a filesystem/Expo boundary. Keep Account selection and discovery real.
vi.mock('@/sync/domains/plugins/availability/generatedBundledPluginUiArtifacts', async () => {
    const { PluginManifestV2LoadSchema } = await import('@happier-dev/protocol/plugins/manifest');
    const { PLUGIN } = await import('../../../../../../packages/plugins/machine-vercel/src/manifest');
    const { projectBundledPluginUiDeclaration, projectBundledPluginUiFirstPaintDeclaration } = await import(
        '../../../../../../apps/cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs');
    const { emptyBundledPluginUiAssetsModule } = await vi.importActual<typeof import('@/dev/testkit/mocks/bundledPluginUiAssets')>(
        '@/dev/testkit/mocks/bundledPluginUiAssets');
    const manifest = PluginManifestV2LoadSchema.parse(PLUGIN.manifest);
    const declaration = await projectBundledPluginUiDeclaration({ packageName: '@happier-dev/plugins-machine-vercel',
        packageVersion: manifest.version, manifest, artifactGraphs: [] });
    return { ...emptyBundledPluginUiAssetsModule, BUNDLED_PLUGIN_UI_APP_DECLARATIONS: [{
        ...await projectBundledPluginUiFirstPaintDeclaration(declaration), loadDeclaration: async () => declaration,
    }] };
});

installApprovalCommonModuleMocks();
const enrollmentIdentity = ManagedMachineEnrollmentIdentityV1Schema.parse({
    kind: 'dedicatedDaemonUser', username: 'happier', serviceMode: 'user', role: 'server', adminAccessAtCreation: 'none',
});
// The census list and the by-id Machine rows reader (a532f4a1e0) answer from the same external rows.
function answerMachineRows(url: URL, init: RequestInit | undefined, rows: unknown): Response {
    if (url.pathname === '/v1/machines') return Response.json(rows);
    const list = Array.isArray(rows) ? rows as ReadonlyArray<{ id: string; access?: { custodian?: { accountId?: string } } }> : [];
    // A by-id read returns a full published row; the census rows here carry only the fields each case is about.
    return createMachineReadBatchResponseFixture(init?.body, id => {
        const row = list.find(candidate => candidate.id === id);
        return row ? { ...createPlainMachineRowFixture({ id, accountId: row.access?.custodian?.accountId ?? 'account-a' }), ...row } : null;
    });
}
import { holdNativeConfirmation } from '@/dev/testkit/harness/nativeConfirmation';
beforeAll(loadSyncSingletonForTests);
afterEach(() => { resetRuntimeFetch(); invalidateAccountEncryptionModeCache(); actionOperationStore.reset(); clearPluginAccountAvailabilityProjection(); vi.restoreAllMocks(); });

describe('managed native UI Action frontdoor', () => {
    it('keeps check qualification selectors outside the Account role’s closed input', async () => {
        const target = await upsertServerProfile({ serverUrl: 'https://account-check-qualifiers.test' });
        await setServerProfileIdentityForUrl(target.serverUrl, 'srv_account_check_qualifiers');
        const token = `e30.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'account-a', tokenEpoch: 3,
            provenance: { v: 1, kind: 'account', authority: 'present_user' } })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        replacePluginAccountAvailabilityProjection({ scope: { serverId: resolveServerProfileScopeIdForIdentifier(target.id), accountId: 'account-a' },
            snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
        setRuntimeFetch(async rawUrl => {
            const path = new URL(String(rawUrl)).pathname;
            const plainAccount = createPlainAccountActionAdmissionHttpResponse(path); if (plainAccount) return plainAccount;
            if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            return Response.json({ error: 'unsupported' }, { status: 404 });
        });
        const { prepareUiManagedProvisionerAdmission } = await import('./managedProvisionerAction');
        const account = await captureLazyActionAccountContext(target.id);
        const contribution = { pluginId: 'happier.machine.vercel', localId: 'vercel' };
        try {
            const prepared = await prepareUiManagedProvisionerAdmission({ actionId: 'machines.provisioners.check',
                input: { homeId: 'srv_account_check_qualifiers', contribution, selectors: { image: 'node22' },
                    credentials: [{ purpose: { consumer: contribution, purpose: 'cloud-api' },
                        account: { service: { pluginId: contribution.pluginId, localId: 'vercel-account' }, accountId: 'selected' } }] },
                context: { serverId: target.id, surface: 'ui' } }, account);
            if (!prepared || !('children' in prepared)) throw new Error('Expected Account role admission');
            expect(prepared.children).toEqual([{ action: { pluginId: contribution.pluginId, localId: 'check' },
                role: 'check', input: {} }]);
        } finally { account.dispose(); }
    });
    it.each(['forged-exec', 'forged-provider', 'changed-title', 'authentic', 'native-selected', 'private-setup'] as const)('admits only the host-selected provisioner before role review (%s)', async variant => {
        const target = await upsertServerProfile({ serverUrl: 'https://selected-provisioner-admission.test' });
        await setServerProfileIdentityForUrl(target.serverUrl, 'srv_selected_provider');
        const token = `e30.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'account-a', tokenEpoch: 3,
            provenance: { v: 1, kind: 'account', authority: 'present_user' } })), 'base64url')}.signature`;
        const privateCredentials = { token, secret: encodeBase64(new Uint8Array(32).fill(19), 'base64url') };
        const isPrivateSetup = variant === 'private-setup';
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue(isPrivateSetup ? privateCredentials : { token });
        replacePluginAccountAvailabilityProjection({ scope: { serverId: resolveServerProfileScopeIdForIdentifier(target.id), accountId: 'account-a' },
            snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
        const effects: string[] = [];
        let machineReads = 0;
        setRuntimeFetch(async (rawUrl, init) => {
            const path = new URL(String(rawUrl)).pathname;
            const artifact = artifacts.handle(path, init);
            if (artifact) return artifact;
            if (isPrivateSetup) {
                if (path === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') {
                    return Response.json(createAccountEncryptionCurrentnessFixtureForCredentials(privateCredentials));
                }
                if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
            }
            const plainAccount = createPlainAccountActionAdmissionHttpResponse(path); if (plainAccount) return plainAccount;
            if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {
                actionsSettingsV1: { v: 1, actions: { 'action.invoke': { approvalRequiredSurfaces: ['ui'] } } },
            } }, version: 1 });
            if ((variant === 'native-selected' || isPrivateSetup) && path === '/v1/machines/read-batch') {
                machineReads++;
                return answerMachineRows(new URL(String(rawUrl)), init, [
                    { ...createPlainMachineRowFixture({ id: 'controller', accountId: 'account-a' }), installationId: 'installation' },
                ]);
            }
            effects.push(path);
            return Response.json({ error: 'unsupported' }, { status: 404 });
        });
        const executor = createDefaultActionExecutor();
        const context = { serverId: target.id, expectedAccountId: 'account-a', surface: 'ui' as const };
        const listed = await executor.execute('machines.provisioners.list', { homeId: 'srv_selected_provider' }, context);
        if (!listed.ok) throw new Error(listed.errorCode);
        const [selected] = ManagedMachineActionOutputSchemasV1['machines.provisioners.list'].parse(listed.result).provisioners;
        if (!selected) throw new Error('The real bundled selection must supply Vercel');
        const bootstrapTransport = selected.descriptor.bootstrapTransport;
        if (bootstrapTransport?.kind !== 'native') throw new Error('The selected Vercel descriptor must own native exec');
        // The controller-discovery response can name a native-only custom plugin, not an Account member.
        const controller = variant === 'native-selected' ? { machineId: 'controller', installationId: 'installation' } : undefined;
        const admittedDescriptor = variant === 'authentic' || variant === 'native-selected';
        const launch = { provider: { ...selected.contribution, ...(controller ? { pluginId: 'custom.native-only' } : {}),
            ...(variant === 'forged-provider' ? { localId: 'not-selected' } : {}) }, schemaVersion: 1, name: 'guest',
            choices: { image: 'node22', region: 'iad1', vcpus: 1, timeoutMs: 300000, snapshotExpirationMs: 0 } };
        const reviewedFacts = buildManagedConfigurationFactsV1({
            choicesSchema: createPluginJsonSchemaZodValueAdapter(selected.descriptor.launchSchema), launch, ...(controller ? { controller } : {}),
            provisioner: variant === 'forged-exec' ? { ...selected.descriptor,
                bootstrapTransport: { ...bootstrapTransport, exec: 'not-a-provisioner-role' } }
                : variant === 'changed-title' ? { ...selected.descriptor, title: 'Different reviewed title' } : selected.descriptor,
            optionStatus: 'current', prerequisites: [], billing: selected.descriptor.billing, retentionCapabilities: selected.descriptor.retention,
            machineOverride: { retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false },
        });
        if (isPrivateSetup) {
            const setup = { scripts: [{ body: 'printf W42-App-private-one-off-setup' }] };
            const requestId = 'w42-account-one-off-setup';
            const homeId = 'srv_selected_provider';
            const input = {
                enrollmentIdentity,
                selection: { kind: 'one-off', homeId, launch,
                    retention: reviewedFacts.retention, wakeOnAcceptedMessage: reviewedFacts.wakeOnAcceptedMessage },
                reviewedFacts: { ...reviewedFacts, setup },
            };
            const prepared = await executor.prepare('machines.managed.acquire', input, { ...context, actionRequestId: requestId }, { reviewOnly: true });
            if (prepared.kind !== 'ready' || !prepared.operation) throw new Error(JSON.stringify(prepared));
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId, input: prepared.operation.normalizedInput });
            const operand = ManagedAcquireInputV1Schema.parse(envelope.input);
            expect(operand).toHaveProperty('oneOffSetupContent.t', 'encrypted');
            expect(JSON.stringify(envelope)).not.toContain(setup.scripts[0]!.body);
            expect(operand).not.toHaveProperty('reviewedFacts.setup');
            expect(openManagedOneOffSetupContentV1({ homeId, requestId,
                material: createE2eeAccountScopedStorageFixture(privateCredentials).material,
                content: 'oneOffSetupContent' in operand ? operand.oneOffSetupContent : undefined,
            })).toEqual({ status: 'opened', setup });
            if (!('oneOffSetupContent' in operand) || !operand.oneOffSetupContent) throw new Error('Expected sealed setup');
            const sealedInput = { ...input, reviewedFacts, oneOffSetupContent: operand.oneOffSetupContent };
            const controller = { machineId: 'controller', installationId: 'installation' };
            const rejectedInputs = [
                { ...input, oneOffSetupContent: operand.oneOffSetupContent },
                { ...sealedInput, selection: { ...input.selection, controller }, reviewedFacts: { ...reviewedFacts, controller } },
                { ...sealedInput, selection: { ...input.selection, attachWorkspace: true } },
            ];
            const rejected = { ok: false, errorCode: 'invalid_parameters' };
            const confirmation = holdNativeConfirmation();
            confirmation.settle(false);
            for (const [index, rejectedInput] of rejectedInputs.entries()) {
                const invocation = { ...context, actionRequestId: `${requestId}-invalid-${index}` };
                const prepared = await executor.prepare('machines.managed.acquire', rejectedInput, invocation);
                expect.soft(prepared).toEqual({ kind: 'settled', result: expect.objectContaining(rejected) });
                expect.soft(await executor.execute('machines.managed.acquire', rejectedInput, invocation)).toMatchObject(rejected);
            }
            expect(confirmation.presented).toEqual([]);
            expect(artifacts.list()).toHaveLength(0);
            expect(effects).toEqual([]);
            expect(machineReads).toBe(0);
            return;
        }
        if (controller) clearPluginAccountAvailabilityProjection();
        const actionInput = { enrollmentIdentity,
            selection: { kind: 'one-off', homeId: 'srv_selected_provider', launch, ...(controller ? { controller } : {}),
                retention: reviewedFacts.retention, wakeOnAcceptedMessage: reviewedFacts.wakeOnAcceptedMessage }, reviewedFacts,
        };
        if (controller) {
            // Ordinary native execution delegates admission to the controller; reviewOnly
            // is the app-local preparation path that consumes this shared host hook.
            const prepared = await executor.prepare('machines.managed.acquire', actionInput, context, { reviewOnly: true });
            expect(prepared, JSON.stringify(prepared)).toMatchObject({ kind: 'ready' });
            expect(artifacts.list()).toHaveLength(0);
            expect(effects).toEqual([]);
            return;
        }
        // The person's own Ask confirms in place: an admitted descriptor reaches that review (never an Inbox Artifact),
        // and the person declines it; a refused descriptor never reaches a review.
        const confirmation = holdNativeConfirmation();
        const pending = executor.execute('machines.managed.acquire', actionInput, context);
        if (variant === 'changed-title') {
            await Promise.race([pending, vi.waitFor(() => expect(confirmation.presented).toHaveLength(1))]);
            if (confirmation.presented.length) confirmation.settle(false);
        } else if (admittedDescriptor) {
            await vi.waitFor(() => expect(confirmation.presented).toHaveLength(1));
            confirmation.settle(false);
        }
        const result = await pending;
        expect(result).toMatchObject(admittedDescriptor
            ? { ok: false, errorCode: 'approval_canceled' }
            : { ok: false, errorCode: 'admission_unavailable' });
        expect(confirmation.presented).toHaveLength(admittedDescriptor ? 1 : 0);
        expect(artifacts.list()).toHaveLength(0);
        expect(effects).toEqual([]);
        if (!controller) expect(machineReads).toBe(0);
    });

    it.each([
        ['machines.managed.inspect', {}, 'inspect'],
        ['machines.managed.delete', { intent: 'delete', when: 'now', expectedRevision: 2, reviewedDependencies: true }, 'destroy'],
        ['machines.managed.power.set', { intent: 'stop', when: 'now', expectedRevision: 2 }, 'power'],
        ['machines.managed.bootstrap.retry', { expectedIntentRevision: 2 }, 'bootstrap'],
        ['machines.managed.inspect', {}, null],
    ] as const)('reviews %s for the November Agent37 machine from the App Account path', async (actionId, input, role) => {
        const { PLUGIN } = await import('../../../../../../packages/plugins/machine-agent37/src/manifest');
        const { createHistoricalAgent37Machine, fakeAgent37PackageAssetArchive } = await import('../../../../../../packages/plugins/machine-agent37/src/machine/retainedProvisioner.testkit');
        const { prepareUiManagedProvisionerAdmission } = await import('./managedProvisionerAction');
        const target = await upsertServerProfile({ serverUrl: 'https://november-agent37.test' });
        const homeId = 'srv_november_agent37';
        await setServerProfileIdentityForUrl(target.serverUrl, homeId);
        const token = `e30.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'account-a', tokenEpoch: 3,
            provenance: { v: 1, kind: 'account', authority: 'present_user' } })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        const retained = createHistoricalAgent37Machine(homeId, 'account-a');
        const manifest = PLUGIN.manifest;
        const installed = role !== null;
        const deleting = actionId === 'machines.managed.delete';
        const historical = retained.reviewedFacts!;
        let machine = { ...retained, reviewedFacts: { ...historical,
            provisioner: { ...historical.provisioner!, actions: { ...historical.provisioner!.actions,
                destroy: 'retired-destroy', inspect: 'retired-inspect', power: 'retired-power' } } } };
        const observation = { observedAt: 20, availability: 'present', power: 'stopped' };
        replacePluginAccountAvailabilityProjection({ scope: { serverId: resolveServerProfileScopeIdForIdentifier(target.id), accountId: 'account-a' },
            snapshot: { availabilityCursor: 1, intentReads: installed ? [{ pluginId: manifest.id, response: PluginAvailabilityIntentReadActionOutputV1Schema.parse({
                availabilityCursor: 1, hostingCapability: { enabled: true, maxArtifactBytes: 1024, maxAccountBytes: 2048 },
                intent: { pluginId: manifest.id, desiredVersion: manifest.version, enabled: true, offlineUiHosting: 'enabled',
                    writableCollections: [], revision: 'agent37-intent' },
                release: { ref: { pluginId: manifest.id, version: manifest.version }, archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
                    normalizedManifest: manifest, collectionContracts: [], uiSlots: [],
                    packageAssetArchive: fakeAgent37PackageAssetArchive(manifest) },
                uiArtifacts: [], packageAssets: [],
            }) }] : [], materializations: [], snapshots: [] } });
        setRuntimeFetch(async rawUrl => {
            const path = new URL(String(rawUrl)).pathname;
            const plainAccount = createPlainAccountActionAdmissionHttpResponse(path); if (plainAccount) return plainAccount;
            if (path === '/v1/machines/managed/actions/get') return Response.json(retained);
            if (path.endsWith('/controller/context')) return Response.json({ machine, requestId: 'original-creation' });
            if (path.endsWith('/controller/report')) return Response.json({ machine: { ...machine, observation } });
            if (path.endsWith('/controller/admit-control')) {
                machine = { ...machine, desired: deleting ? 'delete' : 'stop', intentRevision: 3 };
                return Response.json({ machine, replayed: false });
            }
            if (path.endsWith('/controller/submit-intent')) return Response.json({ machine, submitted: true });
            if (path.endsWith('/controller/report-intent')) return Response.json({ machine: deleting
                ? { ...machine, allocation: 'confirmed-absent', resource: undefined } : { ...machine, observation } });
            if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            return Response.json({ error: 'unsupported' }, { status: 404 });
        });
        const account = await captureLazyActionAccountContext(target.id);
        try {
            const actionInput = { homeId, managedId: retained.id, ...input };
            const context = { surface: 'ui', authority: 'present_user', serverId: target.id,
                actionRequestId: 'agent37-control', runtimeAccountId: 'account-a' } as const;
            const result = await prepareUiManagedProvisionerAdmission({ actionId, input: actionInput, context }, account);
            if (!installed) {
                const { resolveActionExecutionFailureMessage } = await import('./resolveActionExecutionFailureMessage');
                expect(result).toMatchObject({ ok: false, errorCode: 'provider_unavailable' });
                expect(resolveActionExecutionFailureMessage(result, 'Check failed')).toBe('session.providerEndpointFailure.unavailable');
                return;
            }
            expect(result).toMatchObject({ children: expect.arrayContaining([{
                action: { pluginId: manifest.id, localId: role }, role,
            }]) });
            if (actionId === 'machines.managed.bootstrap.retry') return;
            if (!result || !('children' in result)) throw new Error('Expected selected Agent37 children');
            const { createHostReviewedChildPortV1 } = await import('@happier-dev/protocol/actions/actionExecutor');
            const { executeManagedMachineNativeAction } = await import('../../api/machines/managedMachineOrigination');
            const native = vi.fn(async (body: unknown) => {
                expect(body).toMatchObject({ input: { resource: retained.resource!.value } });
                return { ok: true as const, result: (body as { action: { localId: string } }).action.localId === 'inspect'
                    ? observation : { kind: 'confirmed' } };
            });
            const hostReviewedChild = createHostReviewedChildPortV1({ actionId, input: actionInput, context,
                plan: result, reviewAdmitted: true, execute: native });
            const executed = await executeManagedMachineNativeAction({ account, actionId, input: actionInput,
                context: { ...context, hostReviewedChild } });
            expect(executed).toMatchObject(actionId === 'machines.managed.inspect'
                ? { ok: true, result: { machine: { observation } } } : { ok: true, result: { kind: 'accepted', managedId: retained.id } });
            expect(native).toHaveBeenCalledWith(expect.objectContaining({ action: { pluginId: manifest.id, localId: role },
                input: { resource: retained.resource!.value, ...(role === 'power' ? { intent: 'stop' } : {}) } }), expect.anything(), 'action.invoke');
        } finally { account.dispose(); }
    });

    it.each(['execute', 'prepare', 'selected'] as const)('lists bundled Account provisioners before the first Machine or plugin intent exists (%s)', async method => {
        const { ACCOUNT_PURPOSE } = await import('../../../../../../packages/plugins/machine-vercel/src/machine/credentials');
        const { ACCOUNT_ID } = await import('../../../../../../packages/plugins/machine-vercel/src/account');
        const target = await upsertServerProfile({ serverUrl: 'https://first-account-provisioners.test' });
        await setServerProfileIdentityForUrl(target.serverUrl, 'srv_first_compute');
        await resetPendingQueueState({ serverId: 'server-b', accountId: 'account-b' });
        const token = `e30.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'account-a', tokenEpoch: 3,
            provenance: { v: 1, kind: 'account', authority: 'present_user' } })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        replacePluginAccountAvailabilityProjection({ scope: { serverId: resolveServerProfileScopeIdForIdentifier(target.id), accountId: 'account-a' },
            snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
        const unexpected: string[] = [];
        let accountReads = 0;
        setRuntimeFetch(async rawUrl => {
            const path = new URL(String(rawUrl)).pathname;
            const plainAccount = createPlainAccountActionAdmissionHttpResponse(path); if (plainAccount) return plainAccount;
            if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            if (path === '/v4/connect/qualified/accounts') { accountReads++; return Response.json({ service: { pluginId: 'happier.machine.vercel', localId: ACCOUNT_ID }, accounts: [] }); }
            unexpected.push(path);
            return Response.json({ error: 'unsupported' }, { status: 404 });
        });
        const executor = createDefaultActionExecutor();
        const context = { serverId: target.id, expectedAccountId: 'account-a', surface: 'ui' as const };
        const input = { homeId: 'srv_first_compute', ...(method === 'selected' ? { contribution: { pluginId: 'happier.machine.vercel', localId: 'vercel' } } : {}) };
        const result = method !== 'prepare' ? await executor.execute('machines.provisioners.list', input, context)
            : await (async () => {
                const prepared = await executor.prepare('machines.provisioners.list', input, context);
                return prepared.kind === 'ready' ? await prepared.invocation.run() : prepared.result;
            })();
        expect(result.ok, JSON.stringify(result)).toBe(true);
        expect(result).toMatchObject({ ok: true, result: { provisioners: expect.arrayContaining([
            expect.objectContaining({ contribution: { pluginId: 'happier.machine.vercel', localId: 'vercel' } }),
        ]) } });
        expect(unexpected).toEqual([]);
        if (method === 'selected') {
            expect(result).toMatchObject({ ok: true, result: { provisioners: [{
                credentialPurposes: [{ purpose: { consumer: input.contribution, purpose: ACCOUNT_PURPOSE }, options: [] }],
            }] } });
        }
        expect(accountReads).toBe(method === 'selected' ? 1 : 0);
    });
    it.each(['execute', 'prepare'] as const)('lets the receiving service owner apply an Environment waiver before global log approval (%s)', async method => {
        const target = await upsertServerProfile({ serverUrl: 'https://native-service-log-scope.test' });
        await setServerProfileIdentityForUrl(target.serverUrl, 'srv_native_service_logs');
        await resetPendingQueueState({ serverId: 'server-b', accountId: 'account-b' });
        const token = `e30.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'account-a', tokenEpoch: 0,
            provenance: { v: 1, kind: 'account', authority: 'present_user' } })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        const actionId = 'machines.services.logs.read';
        const input = { serverId: 'srv_native_service_logs', machineId: 'service-machine', serviceId: 'instance/db' };
        const scope = { kind: 'environment' as const, environmentId: 'environment-a' };
        const settings = setScopedActionApprovalPreference({ actionId, scope, surface: 'ui', mode: 'waived',
            settings: ActionsSettingsV1Schema.parse({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['ui'] } } }) });
        const page = { kind: 'page', page: { sourceRevision: 'container-a', text: 'db output', nextCursor: null, truncated: false } };
        // The served relay mints at Token epoch 0, so this journey's bearer carries the same epoch.
        // Only Home HTTP is substituted; client Account capture and approval admission stay real. The own-Machine read
        // is a reviewed invocation sealed to the installation, so it reaches the receiving daemon through the Home's
        // canonical served relay (mint plus execute), which opens the invocation and answers as the daemon.
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
        const installationPublicKey = await servedMachineActionRelayInstallationPublicKey();
        const machineRow = createPlainMachineRowFixture({ id: input.machineId, accountId: 'account-a', machine: createMachineFixture({
            id: input.machineId, activeAt: Date.now(), installationPublicKey }) });
        const relay = await createServedMachineActionRelay({
            homes: [{ serverId: target.id, serverUrl: target.serverUrl, serverIdentityId: 'srv_native_service_logs', accountId: 'account-a' }],
            machineIds: [input.machineId], actionIds: [actionId],
            execute: (_action, relayed) => { expect(relayed).toMatchObject(input); return page; },
        });
        setRuntimeFetch(async (rawUrl, init) => {
            const url = new URL(String(rawUrl));
            const artifact = artifacts.handle(url.pathname, init);
            if (artifact) return artifact;
            const plainAccount = createPlainAccountActionAdmissionHttpResponse(url.pathname); if (plainAccount) return plainAccount;
            if (url.pathname === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {
                actionsSettingsV1: settings,
            } }, version: 1 });
            if (url.pathname === '/v1/machines' || url.pathname === '/v1/machines/read-batch') return answerMachineRows(url, init, [machineRow]);
            const relayed = await relay.handle({ url, method: init?.method ?? 'GET', headers: new Headers(init?.headers),
                body: init?.body ? JSON.parse(String(init.body)) : null });
            if (relayed) return relayed;
            throw new Error(`Unexpected Home request ${url.pathname}`);
        });
        const executor = createDefaultActionExecutor();
        const context = { serverId: target.id, expectedAccountId: 'account-a', surface: 'ui' as const };
        const result = method === 'execute' ? await executor.execute(actionId, input, context)
            : await (async () => {
                const prepared = await executor.prepare(actionId, input, context);
                return prepared.kind === 'ready' ? await prepared.invocation.run() : prepared.result;
            })();
        expect(result).toEqual({ ok: true, result: page });
        expect(artifacts.list()).toHaveLength(0);
    });

    it('sends an inventory Delete directly to Home without reading a retained Machine', async () => {
        const target = await upsertServerProfile({ serverUrl: 'https://inventory-delete.test' });
        const homeId = 'srv_inventory_delete';
        await setServerProfileIdentityForUrl(target.serverUrl, homeId);
        await resetPendingQueueState({ serverId: 'server-b', accountId: 'account-b' });
        const token = `e30.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'account-a', tokenEpoch: 3,
            provenance: { v: 1, kind: 'account', authority: 'present_user' } })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        const input = {
            homeId, providerInventory: { providerId: 'provider-a', nativeId: 'native-a', managedId: 'unrecorded-a' },
            intent: 'delete', reviewedDependencies: true,
        };
        const machineRequests: { path: string; method?: string; body: unknown }[] = [];
        const output = { kind: 'provider-inventory-deleted' };
        setRuntimeFetch(async (rawUrl, init) => {
            const { pathname } = new URL(String(rawUrl));
            const plainAccount = createPlainAccountActionAdmissionHttpResponse(pathname);
            if (plainAccount) return plainAccount;
            if (pathname === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            if (pathname.startsWith('/v1/machines')) {
                machineRequests.push({ path: pathname, method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : null });
            }
            if (pathname === '/v1/machines/managed/actions/delete') return Response.json(output);
            return Response.json({ code: 'unexpected_request' }, { status: 404 });
        });

        const confirmation = holdNativeConfirmation();
        const pending = createDefaultActionExecutor().execute('machines.managed.delete', input, {
            serverId: target.id, expectedAccountId: 'account-a', surface: 'ui', authority: 'present_user',
        });

        await vi.waitFor(() => expect(confirmation.presented).toHaveLength(1));
        expect(machineRequests).toEqual([]);
        confirmation.settle(true);
        await expect(pending).resolves.toEqual({ ok: true, result: output });
        expect(machineRequests).toEqual([{ path: '/v1/machines/managed/actions/delete', method: 'POST', body: input }]);
    });

    it.each(['execute', 'prepare'] as const)('keeps required Delete approval at the retained controller (%s)', async method => {
        const target = await upsertServerProfile({ serverUrl: 'https://native-delete-approval.test' });
        await setServerProfileIdentityForUrl(target.serverUrl, 'srv_native_delete');
        await resetPendingQueueState({ serverId: 'server-b', accountId: 'account-b' });
        const token = `e30.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'account-a', tokenEpoch: 3,
            provenance: { v: 1, kind: 'account', authority: 'present_user' } })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
        let retainedReads = 0;
        setRuntimeFetch(async (rawUrl, init) => {
            const url = new URL(String(rawUrl));
            const artifact = artifacts.handle(url.pathname, init);
            if (artifact) return artifact;
            const plainAccount = createPlainAccountActionAdmissionHttpResponse(url.pathname); if (plainAccount) return plainAccount;
            if (url.pathname === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {
                actionsSettingsV1: { v: 1, actions: { 'machines.managed.delete': { approvalRequiredSurfaces: ['ui'] } } },
            } }, version: 1 });
            if (url.pathname === '/v1/machines/managed/actions/get') {
                retainedReads++;
                return Response.json({
                id: 'managed-a', homeId: 'srv_native_delete', custodianAccountId: 'account-a',
                controller: { machineId: 'controller-a', installationId: 'installation-a' },
                launch: { provider: { pluginId: 'happier.machine.cua', localId: 'local-sandbox' }, schemaVersion: 1, name: 'Guest', choices: {} },
                resource: { contributionRef: { pluginId: 'happier.machine.cua', localId: 'local-sandbox' }, schemaVersion: 1, value: {} },
                desired: 'stop', desiredWhen: 'now', allocation: 'bound', creationState: 'active', intentRevision: 3,
                retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
                });
            }
            if (url.pathname === '/v1/machines' || url.pathname === '/v1/machines/read-batch') return answerMachineRows(url, init, []);
            expect(url.pathname).toBe('/v1/actions/machines.managed.delete');
            const requestId = String((JSON.parse(String(init?.body)) as { requestId: string }).requestId);
            if (method === 'prepare') return Response.json({ v: 1, requestId, actionId: 'machines.managed.delete',
                execution: { ok: true, result: { kind: 'approval_request_created', artifactId: 'delete-ask', actionId: 'machines.managed.delete' } } });
            actionOperationStore.mergeSnapshots({ serverId: target.id, snapshots: [ActionOperationSnapshotV1Schema.parse({
                version: 1, operationId: 'delete-operation', requestId, revision: 2,
                actionId: 'machines.managed.delete', state: 'running', scope: { accountId: 'account-a', machineId: 'controller-a' },
                title: 'Delete managed machine', createdAt: 1, startedAt: 2, cancellation: 'supported',
                progress: { kind: 'phase', phase: 'waiting_for_approval', label: 'Waiting for approval',
                    approval: { kind: 'approval_request_created', artifactId: 'delete-ask', actionId: 'machines.managed.delete' } },
            })] });
            return await new Promise<Response>(() => {});
        });
        const executor = createDefaultActionExecutor();
        const input = {
            homeId: 'srv_native_delete', managedId: 'managed-a', when: 'now', expectedRevision: 3,
            intent: 'delete', reviewedDependencies: true,
        };
        const context = { serverId: target.id, expectedAccountId: 'account-a', surface: 'ui' as const, authority: 'present_user' as const };
        const execution = method === 'execute' ? executor.execute('machines.managed.delete', input, context)
            : (async () => {
                const prepared = await executor.prepare('machines.managed.delete', input, context);
                return prepared.kind === 'ready' ? await prepared.invocation.run() : prepared.result;
            })();
        expect(await Promise.race([execution, new Promise(resolve => setTimeout(() => resolve('still-pending'), 100))])).toEqual({
            ok: true, result: { kind: 'approval_request_created', artifactId: 'delete-ask', actionId: 'machines.managed.delete' },
        });
        expect(artifacts.list()).toHaveLength(0);
        expect(retainedReads).toBe(1);
    });
    it.each(['no-controller', 'foreign', 'use', 'bypass', 'wrong-managed', 'wrong-home'] as const)('preserves Account approval and relay admission refusals (%s)', async relationship => {
        const target = await upsertServerProfile({ serverUrl: `https://managed-delete-${relationship}.test` });
        const homeId = `srv_managed_delete_${relationship}`;
        await setServerProfileIdentityForUrl(target.serverUrl, homeId);
        await resetPendingQueueState({ serverId: 'server-b', accountId: 'account-b' });
        const token = `e30.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'account-a', tokenEpoch: 3,
            provenance: { v: 1, kind: 'account', authority: 'present_user' } })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
        const nativeEffects: string[] = [];
        let accountConfiguration: Record<string, unknown> = {};
        setRuntimeFetch(async (rawUrl, init) => {
            const url = new URL(String(rawUrl));
            const artifact = artifacts.handle(url.pathname, init);
            if (artifact) return artifact;
            const plainAccount = createPlainAccountActionAdmissionHttpResponse(url.pathname); if (plainAccount) return plainAccount;
            if (url.pathname === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {
                actionsSettingsV1: { v: 1, actions: { 'machines.managed.delete': { approvalRequiredSurfaces: ['ui'] } } },
            } }, version: 1 });
            if (url.pathname === '/v1/machines/managed/actions/get') {
                // Home's Manage boundary refuses unrelated Accounts and Use-only members.
                if (relationship === 'foreign' || relationship === 'use') return Response.json({ code: 'permission_denied' }, { status: 403 });
                return Response.json({ id: relationship === 'wrong-managed' ? 'different-managed' : 'managed-a',
                    homeId: relationship === 'wrong-home' ? 'different-home' : homeId, custodianAccountId: 'account-a',
                    ...(relationship !== 'no-controller' ? { controller: { machineId: 'controller-a', installationId: 'installation-a' } } : {}),
                    launch: { provider: { pluginId: 'happier.machine.cua', localId: 'local-sandbox' }, schemaVersion: 1, name: 'Guest', choices: {} },
                    resource: { contributionRef: { pluginId: 'happier.machine.cua', localId: 'local-sandbox' }, schemaVersion: 1, value: {} },
                    ...accountConfiguration,
                    desired: 'stop', desiredWhen: 'now', allocation: 'bound', creationState: 'active', intentRevision: 3,
                    retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false });
            }
            if (url.pathname === '/v1/machines' || url.pathname === '/v1/machines/read-batch') return answerMachineRows(url, init, []);
            nativeEffects.push(url.pathname);
            return Response.json({ code: 'permission_denied' }, { status: 403 });
        });
        const executor = createDefaultActionExecutor();
        if (relationship === 'no-controller') {
            replacePluginAccountAvailabilityProjection({ scope: { serverId: resolveServerProfileScopeIdForIdentifier(target.id), accountId: 'account-a' },
                snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
            const listed = await executor.execute('machines.provisioners.list', { homeId }, { serverId: target.id, surface: 'ui' });
            if (!listed.ok) throw new Error(listed.errorCode);
            const [selected] = ManagedMachineActionOutputSchemasV1['machines.provisioners.list'].parse(listed.result).provisioners;
            if (!selected) throw new Error('The bundled Account provisioner must be available');
            const launch = { provider: selected.contribution, schemaVersion: 1, name: 'Guest',
                choices: { image: 'node22', region: 'iad1', vcpus: 1, timeoutMs: 300000, snapshotExpirationMs: 0 } };
            accountConfiguration = { launch,
                resource: { contributionRef: selected.contribution, schemaVersion: 1, value: {} },
                reviewedFacts: buildManagedConfigurationFactsV1({
                choicesSchema: createPluginJsonSchemaZodValueAdapter(selected.descriptor.launchSchema), launch,
                provisioner: selected.descriptor, optionStatus: 'current', prerequisites: [], billing: selected.descriptor.billing,
                retentionCapabilities: selected.descriptor.retention,
                machineOverride: { retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false },
            }) };
        }
        // Without a retained controller the Delete's own Ask confirms in place; the person declines it.
        const confirmation = holdNativeConfirmation();
        const pending = executor.execute('machines.managed.delete', {
            homeId, managedId: 'managed-a', when: 'now', expectedRevision: 3, intent: 'delete', reviewedDependencies: true,
        }, { serverId: target.id, expectedAccountId: 'account-a', surface: 'ui', authority: 'present_user',
            ...(relationship === 'bypass' ? { bypassApprovals: true } : {}) });
        if (relationship === 'no-controller') {
            await vi.waitFor(() => expect(confirmation.presented).toHaveLength(1));
            confirmation.settle(false);
        }
        const result = await pending;
        expect(result, JSON.stringify(result)).toMatchObject(relationship === 'no-controller'
            ? { ok: false, errorCode: 'approval_canceled' }
            : { ok: false, errorCode: relationship === 'bypass' ? 'admission_unavailable'
                : relationship === 'wrong-managed' || relationship === 'wrong-home' ? 'managed_response_invalid' : 'permission_denied' });
        expect(artifacts.list()).toHaveLength(0);
        expect(nativeEffects).toEqual([]);
    });
    it.each([
        ['ui', 'machines.setup.apply'], ['voice', 'machines.setup.apply'],
        ['ui', 'machines.setup.plan'], ['voice', 'machines.setup.plan'],
        ['ui', 'machines.setup.remove'], ['voice', 'machines.setup.remove'],
    ] as const)(
        'retains %s %s authority through the captured Account ingress', async (surface, actionId) => {
        const target = await upsertServerProfile({ serverUrl: `https://native-${surface}-${actionId.replaceAll('.', '-')}.test` });
        await setServerProfileIdentityForUrl(target.serverUrl, 'srv_native_options');
        await resetPendingQueueState({ serverId: 'server-b', accountId: 'account-b' });
        const token = `e30.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'account-a', tokenEpoch: 3,
            provenance: { v: 1, kind: 'account', authority: 'present_user' } })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        const setupEffect = actionId === 'machines.setup.apply' || actionId === 'machines.setup.remove';
        const input = { homeId: 'srv_native_options', machineId: 'controller',
                ...(actionId === 'machines.setup.apply' ? { targets: [{ homeId: 'srv_native_options', machineId: 'controller',
                    sources: [{ kind: 'direct', setup: {} }], desiredRevision: 0, recipePlans: [] }] } : {}),
                ...(actionId === 'machines.setup.remove' ? {
                    sources: [{ kind: 'direct', setup: {} }], desiredRevision: 0,
                    removeItemKeys: [], removalPlans: [],
                } : {}) };
        const output = actionId === 'machines.setup.plan' ? { desiredRevision: 0, exclusions: [], support: [],
                sources: [{ kind: 'direct', setup: {} }] }
            : { operationId: 'setup', terminalId: 'setup-terminal' };
        const requests: unknown[] = [];
        setRuntimeFetch(async (rawUrl, init) => {
            const url = new URL(String(rawUrl));
            expect(url.origin).toBe(target.serverUrl);
            const plainAccount = createPlainAccountActionAdmissionHttpResponse(url.pathname); if (plainAccount) return plainAccount;
            // The Account's default lets spoken consent approve; this journey is the Voice caller without that preference.
            if (url.pathname === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: { voice: { canApproveRequests: false } } }, version: 1 });
            if (url.pathname === '/v1/machines' || url.pathname === '/v1/machines/read-batch') return answerMachineRows(url, init, [
                { ...createPlainMachineRowFixture({ id: 'controller', accountId: 'account-a' }), runnerContentKeyBinding: null },
            ]);
            expect(url.pathname).toBe(`/v1/actions/${actionId}`);
            expect(new Headers(init?.headers).get(AUTHORITY_CEILING_HEADER_V1)).toBe(surface === 'voice' ? 'account_automation' : null);
            const envelope = JSON.parse(String(init?.body)) as Readonly<{ requestId: string }>;
            requests.push(envelope);
            return Response.json({ v: 1, actionId, requestId: envelope.requestId,
                execution: { ok: true, result: surface === 'voice' && setupEffect
                    ? { kind: 'approval_request_created', actionId, artifactId: 'native-ask' } : output } });
        });
        expect(await createDefaultActionExecutor().execute(actionId, input, {
            serverId: target.id, expectedAccountId: 'account-a', surface,
            ...(surface === 'ui' && setupEffect ? { presentUserConfirmation: { actionId } } : {}),
        })).toEqual({ ok: true, result: surface === 'voice' && setupEffect
            ? { kind: 'approval_request_created', actionId, artifactId: 'native-ask' } : output,
            // Without the spoken-consent preference, a Voice Ask tells the caller a tap is required.
            ...(surface === 'voice' && setupEffect ? { voiceApprovalGuidance: 'tap_required' } : {}) });
        expect(requests).toEqual([expect.objectContaining({ target: { kind: 'machine', machineId: 'controller' }, input })]);
    });

    it('refuses native Voice admission for a terminal credential despite caller-supplied present-user authority', async () => {
        const target = await upsertServerProfile({ serverUrl: 'https://native-voice-terminal.test' });
        await setServerProfileIdentityForUrl(target.serverUrl, 'srv_voice_terminal');
        await resetPendingQueueState({ serverId: 'server-b', accountId: 'account-b' });
        const token = `e30.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'account-a', tokenEpoch: 3,
            provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        const effects: string[] = [];
        setRuntimeFetch(async (rawUrl) => {
            const path = new URL(String(rawUrl)).pathname;
            const plainAccount = createPlainAccountActionAdmissionHttpResponse(path); if (plainAccount) return plainAccount;
            if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            effects.push(path);
            return Response.json({ error: 'unsupported' }, { status: 404 });
        });
        expect(await createDefaultActionExecutor().execute('machines.provisioners.options', {
            homeId: 'srv_voice_terminal', controller: { machineId: 'controller', installationId: 'installation' },
            contribution: { pluginId: 'examples.machine-provisioner', localId: 'guest' }, selectors: {},
        }, { serverId: target.id, expectedAccountId: 'account-a', surface: 'voice', authority: 'present_user' }))
            .toEqual({ ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' });
        expect(effects).toEqual([]);
    });

    it.each(['own', 'foreign'] as const)('admits Move at the selected destination when the retained controller is unavailable (%s row)', async (ownership) => {
        const target = await upsertServerProfile({ serverUrl: 'https://native-move.test' });
        await setServerProfileIdentityForUrl(target.serverUrl, 'srv_native_move');
        await resetPendingQueueState({ serverId: 'server-b', accountId: 'account-b' });
        const token = `e30.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'account-a', tokenEpoch: 3,
            provenance: { v: 1, kind: 'account', authority: 'present_user' } })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        const current = { machineId: 'current-controller', installationId: 'current-installation' };
        const destination = { machineId: 'destination-controller', installationId: 'destination-installation' };
        const effects: unknown[] = [];
        const input = { homeId: 'srv_native_move', managedId: 'managed-a', expectedIntentRevision: 3,
            controller: destination, reviewedPendingEffects: true as const };
        setRuntimeFetch(async (rawUrl, init) => {
            const url = new URL(String(rawUrl));
            expect(url.origin).toBe(target.serverUrl);
            const plainAccount = createPlainAccountActionAdmissionHttpResponse(url.pathname); if (plainAccount) return plainAccount;
            if (url.pathname === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            // This foreign fixture deliberately has no installed-key discovery;
            // refusal must come from that real missing custody, not a mock assertion.
            if (url.pathname === '/v1/machines' || url.pathname === '/v1/machines/read-batch') return answerMachineRows(url, init, []);
            if (url.pathname === '/v1/machines/managed/actions/get') return Response.json({
                id: 'managed-a', homeId: 'srv_native_move', custodianAccountId: ownership === 'own' ? 'account-a' : 'other-account',
                controller: current, launch: { provider: { pluginId: 'happier.machine.lima', localId: 'lima' }, schemaVersion: 1, name: 'Guest', choices: {} },
                resource: { contributionRef: { pluginId: 'happier.machine.lima', localId: 'lima' }, schemaVersion: 1, value: {} },
                desired: 'stop', desiredWhen: 'now',
                allocation: 'bound', creationState: 'active', intentRevision: 3, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            });
            expect(url.pathname).toBe('/v1/actions/machines.managed.controller.update');
            const envelope = JSON.parse(String(init?.body)) as Readonly<{ requestId: string }>;
            effects.push(envelope);
            return Response.json({ v: 1, actionId: 'machines.managed.controller.update', requestId: envelope.requestId,
                execution: { ok: true, result: { kind: 'approval_request_created', actionId: 'machines.managed.controller.update', artifactId: 'move-ask' } } });
        });
        const result = await createDefaultActionExecutor().execute('machines.managed.controller.update', input, {
            serverId: target.id, expectedAccountId: 'account-a', surface: 'ui',
        });
        expect(result).toMatchObject(ownership === 'own' ? { ok: true } : { ok: false });
        expect(effects).toEqual(ownership === 'own' ? [expect.objectContaining({ target: { kind: 'machine', machineId: destination.machineId }, input })] : []);
    });

    it('does not borrow a foreign Manage controller approval owner for keyless Plain acquisition', async () => {
        const target = await upsertServerProfile({ serverUrl: 'https://native-foreign-acquire.test' });
        await setServerProfileIdentityForUrl(target.serverUrl, 'srv_foreign_acquire');
        await resetPendingQueueState({ serverId: 'server-b', accountId: 'account-b' });
        const token = `e30.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'account-a', tokenEpoch: 3,
            provenance: { v: 1, kind: 'account', authority: 'present_user' } })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        const effects: string[] = [];
        setRuntimeFetch(async (rawUrl, init) => {
            const url = new URL(String(rawUrl));
            const plainAccount = createPlainAccountActionAdmissionHttpResponse(url.pathname); if (plainAccount) return plainAccount;
            if (url.pathname === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            if (url.pathname === '/v1/machines' || url.pathname === '/v1/machines/read-batch') return answerMachineRows(url, init, [{ id: 'foreign-controller', kind: 'persistent', active: false,
                installationId: 'foreign-installation', revokedAt: null, replacedByMachineId: null, dataEncryptionKey: null,
                runnerContentKeyBinding: null, access: { custodian: { accountId: 'controller-owner', displayName: 'Owner' },
                    role: 'manage', resourceMode: 'plain', accessState: 'ready' } }]);
            effects.push(url.pathname);
            const envelope = JSON.parse(String(init?.body)) as Readonly<{ requestId: string }>;
            return Response.json({ v: 1, actionId: 'machines.managed.acquire', requestId: envelope.requestId,
                execution: { ok: true, result: { managedId: 'foreign-managed-a' } } });
        });
        const result = await createDefaultActionExecutor().execute('machines.managed.acquire', {
            enrollmentIdentity,
            selection: { kind: 'one-off', homeId: 'srv_foreign_acquire',
                launch: { provider: { pluginId: 'happier.machine.lima', localId: 'lima' }, schemaVersion: 1, name: 'Guest', choices: {} },
                controller: { machineId: 'foreign-controller', installationId: 'foreign-installation' }, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false },
        }, { serverId: target.id, expectedAccountId: 'account-a', surface: 'ui' });
        expect(result).toMatchObject({ ok: false });
        expect(effects).toEqual([]);
    });

    it('admits keyless Plain acquisition through the captured ordinary Account ingress and retains the offline identity receipt', async () => {
        const target = await upsertServerProfile({ serverUrl: 'https://native-acquire.test' });
        expect(await setServerProfileIdentityForUrl(target.serverUrl, 'srv_native_acquire')).toMatchObject({ serverIdentityId: 'srv_native_acquire' });
        await resetPendingQueueState({ serverId: 'server-b', accountId: 'account-b' });
        const token = `e30.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'account-a', tokenEpoch: 3,
            provenance: { v: 1, kind: 'account', authority: 'present_user' } })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        const input = { enrollmentIdentity, selection: { kind: 'one-off' as const, homeId: 'srv_native_acquire',
            launch: { provider: { pluginId: 'happier.machine.lima', localId: 'lima' }, schemaVersion: 1, name: 'Guest', choices: {} },
            controller: { machineId: 'controller-a', installationId: 'installation-a' },
            retention: { kind: 'until-delete' as const }, wakeOnAcceptedMessage: false } };
        let admitted = false;
        setRuntimeFetch(async (rawUrl, init) => {
            const url = new URL(String(rawUrl));
            expect(url.origin).toBe(target.serverUrl);
            expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${token}`);
            const plainAccount = createPlainAccountActionAdmissionHttpResponse(url.pathname); if (plainAccount) return plainAccount;
            if (url.pathname === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            if (url.pathname === '/v1/machines' || url.pathname === '/v1/machines/read-batch') return answerMachineRows(url, init, [{ id: 'controller-a', kind: 'persistent', active: false,
                installationId: 'installation-a', revokedAt: null, replacedByMachineId: null, dataEncryptionKey: null,
                runnerContentKeyBinding: null, access: { custodian: { accountId: 'account-a', displayName: 'Owner' },
                    role: 'manage', resourceMode: 'plain', accessState: 'ready' } }]);
            expect(url.pathname).toBe('/v1/actions/machines.managed.acquire');
            expect(JSON.parse(String(init?.body))).toEqual({ v: 1, requestId: 'acquire-offline-a',
                target: { kind: 'machine', machineId: 'controller-a' }, input });
            admitted = true;
            return Response.json({ v: 1, actionId: 'machines.managed.acquire', requestId: 'acquire-offline-a',
                execution: { ok: true, result: { managedId: 'offline-managed-a' } } });
        });
        const result = await createDefaultActionExecutor().execute('machines.managed.acquire', input, {
            serverId: target.id, expectedAccountId: 'account-a', surface: 'ui', authority: 'present_user', actionRequestId: 'acquire-offline-a',
        });
        expect(result).toEqual({ ok: true, result: { managedId: 'offline-managed-a' } });
        expect(admitted).toBe(true);
    });

    it('retains consent but refuses native execution when public ingress cannot consume its approval custody', async () => {
        const target = await upsertServerProfile({ serverUrl: 'https://native-approved.test' });
        expect(await setServerProfileIdentityForUrl(target.serverUrl, 'srv_native_approved')).toMatchObject({ serverIdentityId: 'srv_native_approved' });
        await resetPendingQueueState({ serverId: 'server-b', accountId: 'account-b' });
        const token = `e30.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'account-a', tokenEpoch: 3,
            provenance: { v: 1, kind: 'account', authority: 'present_user' } })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        const effects: string[] = [];
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
        setRuntimeFetch(async (rawUrl, init) => {
            const url = new URL(String(rawUrl));
            const artifact = artifacts.handle(url.pathname, init);
            if (artifact) return artifact;
            const plainAccount = createPlainAccountActionAdmissionHttpResponse(url.pathname); if (plainAccount) return plainAccount;
            if (url.pathname === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {
                actionsSettingsV1: { v: 1, actions: { 'machines.managed.acquire': { approvalRequiredSurfaces: ['ui'] } } },
            } }, version: 1 });
            if (init?.method === 'POST') effects.push(url.pathname);
            return Response.json({ error: 'unsupported' }, { status: 404 });
        });
        const executor = createDefaultActionExecutor();
        const actionArgs = {
            enrollmentIdentity,
            selection: { kind: 'one-off', homeId: 'srv_native_approved',
                launch: { provider: { pluginId: 'happier.machine.lima', localId: 'lima' }, schemaVersion: 1, name: 'Guest', choices: {} },
                controller: { machineId: 'controller-a', installationId: 'installation-a' }, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false },
        };
        // Exercise replay of an already persisted outer approval. Its real
        // Artifact producer is independent of a new ordinary native request,
        // which now delegates its single Ask to the installed executor.
        const request = StoredApprovalRequestSchema.parse({
            v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'system' },
            requestedSurface: 'ui', actionId: 'machines.managed.acquire', actionArgs, summary: 'Acquire Guest',
            // Creation retains the reviewed child plan in the stored preview; a replay consumes it and never re-derives a review.
            preview: { hostReviewedChildren: { children: [
                { action: 'machines.setup.adminAccess.set', role: 'machines.setup.adminAccess.set' },
                { action: 'machines.agentIsolation.preview', role: 'machines.agentIsolation.preview' },
                { action: 'machines.agentIsolation.set', role: 'machines.agentIsolation.set' },
            ] } },
            executionOriginV1: { v: 1, authority: 'present_user', surface: 'ui', caller: { kind: 'host' },
                serverId: target.id, serverIdentityId: 'srv_native_approved', accountId: 'account-a', actionId: 'machines.managed.acquire', requestId: 'approved-acquire-a' },
        });
        const account = await captureLazyActionAccountContext(target.id);
        try { await account.createArtifact(buildApprovalRequestArtifactHeaderV1(request), JSON.stringify(request)); }
        finally { account.dispose(); }
        const stored = artifacts.list();
        expect(stored).toHaveLength(1);
        const result = await executor.execute('approval.request.decide', { artifactId: stored[0].id, decision: 'approve' }, {
            serverId: target.id, expectedAccountId: 'account-a', surface: 'ui', authority: 'present_user',
        });
        // The server-owned action records consent, then the exact-daemon replay cannot consume the approval's
        // custody: the decision stays recorded and the failed replay is typed, with no native effect.
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: 'failed',
            execution: { ok: false, errorCode: 'admission_unavailable' } } });
        const retained = StoredApprovalRequestSchema.parse(JSON.parse(artifacts.readPlainBody(stored[0].id) ?? 'null'));
        expect(retained.decision).toMatchObject({ kind: 'approve' });
        expect(effects).toEqual([]);
    });

    it.each(['sealed', 'offline', 'uncorrelated', 'downgrade', 'lost'] as const)('keeps E2EE acquisition whole-action and exposes only genuine correlated custody (%s response)', async (responseKind) => {
        const target = await upsertServerProfile({ serverUrl: `https://native-encrypted-${responseKind}.test` });
        const homeId = `srv_native_e2ee_${responseKind}`;
        expect(await setServerProfileIdentityForUrl(target.serverUrl, homeId)).toMatchObject({ serverIdentityId: homeId });
        await resetPendingQueueState({ serverId: 'server-b', accountId: 'account-b' });
        const token = `e30.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'account-a', tokenEpoch: 3,
            provenance: { v: 1, kind: 'account', authority: 'present_user' } })), 'base64url')}.signature`;
        const credentials = { token, secret: encodeBase64(new Uint8Array(32).fill(29), 'base64url') };
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue(credentials);
        const encryption = await createEncryptionFromAuthCredentials(credentials);
        const material = { type: 'dataKey' as const, machineKey: encryption.getContentPrivateKey() };
        const binding = { serverIdentityId: homeId, accountId: 'account-a', authentication: { kind: 'account' as const, tokenEpoch: 3 },
            actionId: 'machines.managed.acquire' as const, requestId: 'encrypted-acquire-a', target: { kind: 'machine' as const, machineId: 'controller-a' } };
        const selection = { kind: 'one-off' as const, homeId,
            launch: { provider: { pluginId: 'happier.machine.lima', localId: 'lima' }, schemaVersion: 1, name: 'Guest', choices: {} },
            controller: { machineId: 'controller-a', installationId: 'installation-a' }, retention: { kind: 'until-delete' as const }, wakeOnAcceptedMessage: false };
        const input = { selection, enrollmentIdentity, agentStart: { directory: { kind: 'path' as const, path: '/repo' },
            agentTarget: { kind: 'agent' as const, identity: { pluginId: 'native.agent', localId: 'agent' } },
            creationKey: 'managed-agent-start', initialInput: { text: 'private bootstrap instruction' } } };
        const acquireBodies: string[] = [];
        setRuntimeFetch(async (rawUrl, init) => {
            const url = new URL(String(rawUrl));
            expect(url.origin).toBe(target.serverUrl);
            expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${token}`);
            if (url.pathname === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 1 });
            if (url.pathname === '/v1/account/encryption/currentness') {
                return Response.json(createAccountEncryptionCurrentnessFixtureForCredentials(credentials));
            }
            if (url.pathname === '/v2/account/settings') return Response.json({ content: null, version: 0 });
            if (responseKind === 'lost' && url.pathname.startsWith('/v1/artifacts/')) return new Response(null, { status: 404 });
            if (url.pathname === '/v1/machines' || url.pathname === '/v1/machines/read-batch') return answerMachineRows(url, init, [{ id: 'controller-a', kind: 'persistent', active: false,
                revokedAt: null, replacedByMachineId: null, installationId: 'installation-a', dataEncryptionKey: null,
                storageMode: 'e2ee', metadata: 'opaque Account ciphertext', metadataVersion: 1, daemonState: null,
                daemonStateVersion: 0, keyBasis: { dataEncryptionKey: null, metadataVersion: 1, daemonStateVersion: 0 },
                runnerContentKeyBinding: null, installationPublicKey: null, contentPublicKeyFingerprint: null,
                operationProtocolCapabilities: null, operationProtocolCapabilitiesRevision: null,
                replacedAt: null, replacementReason: null, replacementSource: null, replacementActorUserId: null,
                seq: 1, activeAt: 1, createdAt: 1, updatedAt: 1,
                access: { custodian: { accountId: 'account-a', displayName: 'Owner' }, role: 'manage', resourceMode: 'e2ee', accessState: 'ready' } }]);
            expect(url.pathname).toBe('/v1/actions/machines.managed.acquire');
            expect(String(init?.body)).not.toContain('private bootstrap instruction');
            const envelope = ExternalActionRequestEnvelopeV2Schema.parse(JSON.parse(String(init?.body)));
            expect(envelope.managedAdmission).toEqual({ actionId: 'machines.managed.acquire', input: { selection, enrollmentIdentity }, continuationPresent: true });
            expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope, binding, material })).toEqual({ input });
            acquireBodies.push(String(init?.body));
            if (responseKind === 'lost' && acquireBodies.length === 1) return new Response(null, { status: 502 });
            if (responseKind === 'offline' || responseKind === 'uncorrelated') return Response.json({ error: 'invalid_request', code: 'target_unavailable',
                ...(responseKind === 'offline' ? { requestId: binding.requestId } : {}),
                managedAdmission: { managedId: 'offline-managed-a' } }, { status: 409 });
            if (responseKind === 'downgrade') return Response.json({ v: 1, actionId: binding.actionId, requestId: binding.requestId,
                execution: { ok: true, result: { managedId: 'forged-plaintext-id' } } });
            return Response.json(prepareExternalActionResponseV2({ binding, request: envelope, material, randomBytes: getRandomBytes,
                executedMachineId: 'controller-a', execution: { ok: true, result: { managedId: 'sealed-managed-a' } } }).response);
        });
        const recovery: import('@/sync/api/machines/managedMachineAccountHome').ManagedAcquireResponseRecovery = {
            withAccount: async resume => {
                const signal = new AbortController().signal;
                const account = await captureLazyActionAccountContext(target.id, signal);
                try { return await resume(account, signal); }
                finally { account.dispose(); }
            },
        };
        const result = await createDefaultActionExecutor().execute('machines.managed.acquire', input, {
            serverId: target.id, expectedAccountId: 'account-a', surface: 'ui', authority: 'present_user', actionRequestId: binding.requestId,
            ...(responseKind === 'lost' ? { managedAcquireResponseRecovery: recovery } : {}),
        });
        if (responseKind === 'lost') {
            expect(result).toMatchObject({ ok: false, errorCode: 'outcome_unknown' });
            expect(acquireBodies).toHaveLength(1);
            expect(await recovery.resume?.()).toEqual({ ok: true, result: { managedId: 'sealed-managed-a' } });
            expect(acquireBodies).toEqual([acquireBodies[0], acquireBodies[0]]);
            return;
        }
        expect(result).toEqual(responseKind === 'sealed' ? { ok: true, result: { managedId: 'sealed-managed-a' } }
            : responseKind === 'offline' ? { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable',
                effectAttempted: false, requestId: binding.requestId,
                details: { error: 'invalid_request', code: 'target_unavailable', requestId: binding.requestId, managedAdmission: { managedId: 'offline-managed-a' } } }
            : responseKind === 'uncorrelated' ? { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable', effectAttempted: false }
            : { ok: false, errorCode: 'managed_response_invalid', error: 'managed_response_invalid' });
        expect(acquireBodies).toHaveLength(1);
    });
    it.each(['own', 'foreign'] as const)('keeps native approval in its real Account custody (%s controller)', async (ownership) => {
        const target = await upsertServerProfile({ serverUrl: 'https://native-target.test' });
        expect(await setServerProfileIdentityForUrl(target.serverUrl, 'srv_native_power')).toMatchObject({ serverIdentityId: 'srv_native_power' });
        await resetPendingQueueState({ serverId: 'server-b', accountId: 'account-b' });
        // Genuine credential-store boundary: current structured provenance, not a legacy Account alias.
        const token = `e30.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'account-a', tokenEpoch: 3,
            provenance: { v: 1, kind: 'account', authority: 'present_user' } })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        const contribution = { pluginId: 'happier.machine.lima', localId: 'lima' };
        const paths: string[] = [];
        setRuntimeFetch(async (rawUrl, init) => {
            const url = new URL(String(rawUrl));
            expect(url.origin).toBe(target.serverUrl);
            expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${token}`);
            paths.push(url.pathname);
            const plainAccount = createPlainAccountActionAdmissionHttpResponse(url.pathname); if (plainAccount) return plainAccount;
            if (url.pathname === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            if (url.pathname === '/v1/artifacts') {
                // Echo the genuine Artifact request so a local Ask is observable, not a setup failure.
                const create = JSON.parse(String(init?.body)) as ArtifactCreateRequest;
                return Response.json({ ...create, ownerAccountId: 'account-a', access: 'owner', encryptionMode: 'plain',
                    headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
            }
            if (url.pathname === '/v1/machines/managed/actions/get') return Response.json({
                id: 'managed-a', homeId: 'srv_native_power', custodianAccountId: ownership === 'own' ? 'account-a' : 'account-custodian',
                controller: { machineId: 'controller-a', installationId: 'installation-a' },
                launch: { provider: contribution, schemaVersion: 1, name: 'Guest', choices: {} },
                resource: { contributionRef: contribution, schemaVersion: 1, value: {} },
                desired: 'stop', desiredWhen: 'now',
                allocation: 'bound', creationState: 'active', enrolledMachineId: 'stopped-guest-a',
                intentRevision: 3, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true,
                observation: { observedAt: 1, availability: 'present', power: 'stopped', storage: 'retained' },
            });
            if (url.pathname === '/v1/machines' || url.pathname === '/v1/machines/read-batch') return answerMachineRows(url, init, { machines: [] });
            expect(url.pathname).toBe('/v1/actions/machines.managed.power.set');
            const envelope: unknown = JSON.parse(String(init?.body));
            expect(envelope).toMatchObject({ v: 1, target: { kind: 'machine', machineId: 'controller-a' },
                input: { homeId: 'srv_native_power', managedId: 'managed-a', when: 'now', expectedRevision: 3, intent: 'start' } });
            expect(envelope).not.toHaveProperty('authority');
            expect(envelope).not.toHaveProperty('executionAuthorization');
            const requestId = typeof envelope === 'object' && envelope !== null && 'requestId' in envelope ? envelope.requestId : undefined;
            return Response.json({ v: 1, actionId: 'machines.managed.power.set', ...(requestId ? { requestId } : {}),
                execution: { ok: true, result: { kind: 'approval_request_created', actionId: 'machines.managed.power.set', artifactId: 'installed-ask-a' } } });
        });
        const action = await createDefaultActionExecutor().prepare('machines.managed.power.set', {
            homeId: 'srv_native_power', managedId: 'managed-a', when: 'now', expectedRevision: 3, intent: 'start',
        }, { serverId: target.id, expectedAccountId: 'account-a', surface: 'ui', authority: 'present_user',
            // The foreign case lacks the current installation needed for
            // private Account custody, independently of local Ask.
            ...(ownership === 'foreign' ? { presentUserConfirmation: { actionId: 'machines.managed.power.set' as const } } : {}),
        });
        const result = action.kind === 'settled' ? action.result : await action.invocation.run();
        expect(result).toEqual(ownership === 'own'
            ? { ok: true, result: { kind: 'approval_request_created', actionId: 'machines.managed.power.set', artifactId: 'installed-ask-a' } }
            : { ok: false, errorCode: 'content_unavailable', error: 'content_unavailable' });
        if (ownership === 'own') expect(paths).toContain('/v1/actions/machines.managed.power.set');
        else expect(paths).not.toContain('/v1/actions/machines.managed.power.set');
        expect(paths).not.toContain('/v1/artifacts');
    });

    it.each(['agent', 'plugin', 'api'] as const)('does not turn an automation-qualified %s origin into a present-user native relay', async (origin) => {
        const target = await upsertServerProfile({ serverUrl: 'https://native-refusal.test' });
        expect(await setServerProfileIdentityForUrl(target.serverUrl, 'srv_native_origin')).toMatchObject({ serverIdentityId: 'srv_native_origin' });
        await resetPendingQueueState({ serverId: 'server-b', accountId: 'account-b' });
        const token = `e30.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'account-a', tokenEpoch: 3,
            provenance: { v: 1, kind: 'account', authority: 'present_user' } })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        const effects: string[] = [];
        setRuntimeFetch(async (rawUrl, init) => {
            const url = new URL(String(rawUrl));
            const plainAccount = createPlainAccountActionAdmissionHttpResponse(url.pathname); if (plainAccount) return plainAccount;
            if (url.pathname === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            // Reading the Account's own retained Machine row is not an effect; only an Action execution is.
            if (init?.method === 'POST' && url.pathname.startsWith('/v1/actions/')) effects.push(url.pathname);
            return Response.json({ error: 'unsupported' }, { status: 404 });
        });
        const result = await createDefaultActionExecutor().execute('machines.managed.power.set', {
            homeId: 'srv_native_origin', managedId: 'managed-a', when: 'now', expectedRevision: 3, intent: 'start',
        }, { serverId: target.id, expectedAccountId: 'account-a', surface: origin, authority: 'account_automation' });
        expect(result).toMatchObject({ ok: false });
        expect(effects).toEqual([]);
    });
});
