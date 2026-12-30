import { afterEach, expect, it, onTestFinished } from 'vitest';
import { encodeBase64 } from '@/encryption/base64';
import { addSealingAccountHomeForTests } from '@/dev/testkit/harness/accountResourceRecipient';
import { resolveVerifiedResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { projectManagedMachinePresetForRecipientV1, transitionManagedMachinePresetContentEncryptionModeV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { projectPluginPortableUiDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/ui';
import { installBundledPluginUiDeclarationsForTests } from '@/dev/testkit/mocks/bundledPluginUiAssets';
import { LIMA_PLUGIN } from '@happier-dev/plugins-machine-lima/manifest';
import { PLUGIN as DAYTONA_PLUGIN } from '../../../../../../packages/plugins/machine-daytona/src/manifest';
import { PLUGIN as AGENT37_PLUGIN } from '../../../../../../packages/plugins/machine-agent37/src/manifest';
import { ACCOUNT_ID, ACCOUNT_PURPOSE } from '../../../../../../packages/plugins/machine-daytona/src/account';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { readHostReviewedChildOperationV1 } from '@happier-dev/protocol/actions/actionExecutor';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { ManagedMachinePresetV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { MachinePresetActionInputSchemasV1, machinePresetActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/machinePresetActionsV1';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { captureLazyActionAccountContext } from './actionAccountContext';
import { prepareUiManagedProvisionerAdmission } from './managedProvisionerAction';
import { executeUiMachinePresetArchive } from './machinePresetArchive';
import { createDefaultActionExecutor } from './defaultActionExecutor';
import { clearPluginAccountAvailabilityProjection, replacePluginAccountAvailabilityProjection } from '@/sync/domains/plugins/availability/projection';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
afterEach(() => standardCleanup());

it('reads the Cursor Cloud transcript through the signed Home Action for the viewing Account', async () => {
    await homes.reset();
    const serverId = await homes.addHome({ name: 'External history Home', serverUrl: 'https://external-cloud-history.test',
        serverIdentityId: 'srv_external_cloud_history', accountId: 'reading-account', currentAccount: true, accountEncryptionMode: 'plain' });
    const machineId = 'installed-cloud-reader';
    const sessionId = 'linked-happier-session';
    const source = { kind: 'cursorCloud', accountId: 'selected-connected-account' } as const;
    const identity = { machineId, agentId: 'cursor' as const, source, remoteSessionId: 'controlled-cursor-cloud-session' };
    const requests: string[] = [];
    const exactPage = { ok: true, items: [], nextCursor: null, tailCursor: 'test-tail', hasMore: false, truncated: false };
    const phase = 'connected_account.http.materialize';
    const refusal = { errorCode: 'credential_unavailable', error: 'credential_unavailable', effectAttempted: false,
        failureCause: { phase, errorClass: 'Error', errorCode: 'credential_unavailable', httpStatus: null } };
    let connected = true;
    const { EXTERNAL_SESSION_TRANSCRIPT_PAGE_ACTION_ID: pageId, EXTERNAL_SESSION_TRANSCRIPT_READ_AFTER_ACTION_ID: afterId } =
        await import('@happier-dev/protocol/actions/actionIds');
    for (const actionId of [pageId, afterId] as const) {
        await answerExternalActionAccountForHome(homes, serverId, { actionId, machineId, sessionId, tokenEpoch: 0,
            custodian: { accountId: 'installed-account', displayName: 'Installed Account' }, sharedMachineRole: 'use', accessClass: 'full',
            requesterInvocation: 'required', execute: async (input, call) => {
                expect(call.authorization.binding).toMatchObject({ accountId: 'reading-account', custodianAccountId: 'installed-account',
                    target: actionId === pageId ? { kind: 'machine', machineId } : { kind: 'session', sessionId } });
                expect(call.invocation).toMatchObject({ surface: 'ui', caller: { kind: 'host' } });
                expect(input).toMatchObject(identity);
                requests.push(actionId);
                if (!connected) return refusal;
                return actionId === pageId ? exactPage : { ok: true, items: [], nextCursor: 'second-tail', hasMore: false, truncated: false };
            }, failure: result => result === refusal ? refusal : null });
    }
    const { machineExternalSessionTranscriptPage, machineExternalSessionTranscriptReadAfter } = await import('../machineExternalSessions');
    const selected = { serverId, accountId: 'reading-account', linkedSessionId: sessionId };
    await expect(machineExternalSessionTranscriptPage({ ...identity, direction: 'newer' }, selected)).resolves.toEqual(exactPage);
    await expect(machineExternalSessionTranscriptReadAfter({ ...identity, cursor: 'test-tail' }, selected)).resolves.toMatchObject({
        ok: true, nextCursor: 'second-tail',
    });
    connected = false;
    await expect(machineExternalSessionTranscriptReadAfter({ ...identity, cursor: 'second-tail' }, selected)).rejects.toMatchObject({
        code: 'credential_unavailable', failureCause: { phase }, effectAttempted: false,
    });
    expect(requests).toEqual([pageId, afterId, afterId]);
});


async function archiveFixture(originalMachineId?: string, accountNative = false, cold = false, retainedCancelled = false, mode: 'plain' | 'e2ee' = 'plain',
    providerPlugin: Readonly<{ manifest: unknown }> = accountNative ? DAYTONA_PLUGIN : LIMA_PLUGIN) {
    await homes.reset();
    const lifetime = new AbortController();
    onTestFinished(() => lifetime.abort());
    const manifest = PluginPortableReleaseManifestV1Schema.parse(providerPlugin.manifest);
    onTestFinished(installBundledPluginUiDeclarationsForTests([
        { plugin: LIMA_PLUGIN, packageName: '@happier-dev/plugins-machine-lima', displayName: 'Lima' },
        { plugin: DAYTONA_PLUGIN, packageName: '@happier-dev/plugins-machine-daytona', displayName: 'Daytona' },
        { plugin: AGENT37_PLUGIN, packageName: '@happier-dev/plugins-machine-agent37', displayName: 'Agent37' },
    ].map(({ plugin, packageName, displayName }) => {
        const normalizedManifest = PluginPortableReleaseManifestV1Schema.parse(plugin.manifest);
        return { pluginId: normalizedManifest.id, pluginVersion: normalizedManifest.version, packageName, displayName,
            normalizedManifest, hasMachineProvisioners: true, entriesById: projectPluginPortableUiDeclarationsV1(normalizedManifest, []) };
    })));
    const homeId = 'srv_original_image_home';
    const home = { name: 'Original image', serverUrl: 'https://archive-original-image.test',
        serverIdentityId: homeId, accountId: 'owner', currentAccount: true };
    const fixture = mode === 'e2ee' ? await addSealingAccountHomeForTests(homes, { ...home, credentials: {
        token: createAccountTokenForTests(home.accountId, { currentAccount: true }),
        secret: encodeBase64(new Uint8Array(32).fill(23), 'base64url'),
    } }) : null;
    const serverId = fixture?.serverId ?? await homes.addHome(home);
    const account = await captureLazyActionAccountContext(serverId);
    onTestFinished(() => account.dispose());
    // Account bootstrap publishes this verified network projection before the UI offers native Actions.
    replacePluginAccountAvailabilityProjection({ scope: account.accountLifetime.scope,
        snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
    const provisioner = manifest.contributes.machineProvisioners[0]!;
    const provider = { pluginId: manifest.id, localId: provisioner.id };
    const connectedAccount = { service: { pluginId: manifest.id, localId: ACCOUNT_ID }, accountId: 'original-account' };
    const launch = { provider, schemaVersion: provisioner.schemaVersion, choices: accountNative ? { snapshot: 'base' } : {},
        ...(accountNative ? { credentials: [{ purpose: { consumer: provider, purpose: ACCOUNT_PURPOSE }, account: connectedAccount }] } : {}) };
    const credentialConfigurations = accountNative ? [{ account: connectedAccount, revision: 'original-account-revision' }] : [];
    const prepared = { operationId: 'original-prepare', status: cold || retainedCancelled ? 'cancelled' : 'ready', binding: {
        configuration: { launch }, cliIdentity: 'original-cli', credentialConfigurations,
        machineId: originalMachineId ?? 'original-prepare-host' },
        ...(cold ? {} : { artifact: { contributionRef: launch.provider, schemaVersion: launch.schemaVersion, value: { image: 'original-image' } } }) };
    let preset = ManagedMachinePresetV1Schema.parse({ id: 'preset', homeId, revision: 1,
        owner: { kind: 'account', accountId: 'owner' }, contentEncryptionMode: 'plain', recipients: [],
        content: { t: 'plain', v: { v: 1, name: 'Preset', launch: { ...launch, name: 'Guest' }, prepared } } });
    if (fixture) {
        const targetAccountRecipient = await resolveVerifiedResourceRecipientV1({ ...fixture.currentness, homeId, accountId: home.accountId });
        if (!targetAccountRecipient) throw new Error('Expected the fixture Home to publish the enrolled archive recipient');
        const sealed = await transitionManagedMachinePresetContentEncryptionModeV1({ presetId: preset.id, fromMode: 'plain', toMode: 'e2ee',
            source: projectManagedMachinePresetForRecipientV1({ ...preset, recipientAccountId: home.accountId }), accountId: home.accountId,
            targetContentPublicKey: null, targetAccountRecipient, randomBytes: length => crypto.getRandomValues(new Uint8Array(length)) });
        if (!sealed) throw new Error('Expected encrypted preset fixture');
        preset = ManagedMachinePresetV1Schema.parse({ ...preset, ...sealed, contentEncryptionMode: 'e2ee' });
    }
    homes.answer(serverId, machinePresetActionEndpointPathV1('machines.presets.get'), { select: () => ({ body: { kind: 'found', preset } }) });
    homes.answer(serverId, '/v1/machines/read-batch', { select: async body => ({ body: await createMachineReadBatchResponseFixture(body, () => null).json() }) });
    homes.answer(serverId, machinePresetActionEndpointPathV1('machines.presets.update'), { select: value => {
        const update = MachinePresetActionInputSchemasV1['machines.presets.update'].parse(value);
        if (update.expectedRevision !== preset.revision) return { body: { kind: 'conflict', currentRevision: preset.revision } };
        preset = ManagedMachinePresetV1Schema.parse({ ...preset, ...update.patch, revision: preset.revision + 1 });
        return { body: { kind: 'saved', preset } };
    } });
    for (const actionId of ['machines.presets.archive', 'machines.presets.restore'] as const) {
        homes.answer(serverId, machinePresetActionEndpointPathV1(actionId), { select: value => {
            const update = MachinePresetActionInputSchemasV1[actionId].parse(value);
            if (update.expectedRevision !== preset.revision) return { body: { kind: 'conflict', currentRevision: preset.revision } };
            const { archivedAt: _archivedAt, ...rest } = preset;
            preset = { ...rest, revision: preset.revision + 1, ...(actionId === 'machines.presets.archive' ? { archivedAt: 1 } : {}) };
            return { body: { kind: 'saved', preset } };
        } });
    }
    return { serverId, homeId, account, row: () => preset, signal: lifetime.signal };
}

it('routes browser-ineligible retained Agent37 cleanup through the same host as Prepare', async () => {
    const browser = await installBrowserRuntimeForTests({ url: 'https://archive-original-image.test' });
    onTestFinished(() => browser.restore());
    const fixture = await archiveFixture('original-host', true, false, true, 'plain', AGENT37_PLUGIN);
    const input = { homeId: fixture.homeId, id: fixture.row().id, expectedRevision: fixture.row().revision };
    const reviewed: unknown[] = [];
    await answerExternalActionAccountForHome(homes, fixture.serverId, { actionId: 'machines.presets.archive',
        machineId: 'original-host', installationId: 'original-installation', tokenEpoch: 0,
        execute: (body, context) => {
            reviewed.push({ body, target: context.target });
            return { kind: 'conflict', currentRevision: 9 };
        } });
    const result = await createDefaultActionExecutor().executeConfirmed('machines.presets.archive', input, {
        serverId: fixture.serverId, surface: 'ui', authority: 'present_user', actionRequestId: 'archive-agent37', signal: fixture.signal,
    });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'conflict', currentRevision: 9 } });
    expect(reviewed).toEqual([{ body: input, target: { kind: 'machine', machineId: 'original-host' } }]);
});

it.each([['executeConfirmed', 'plain'], ['prepare', 'plain'], ['executeConfirmed', 'e2ee'], ['prepare', 'e2ee']] as const)('sends retained-image Archive as a whole root to its original host (%s, %s)', async (entry, mode) => {
    const fixture = await archiveFixture('original-host', false, false, true, mode);
    const roots: unknown[] = [];
    await answerExternalActionAccountForHome(homes, fixture.serverId, { actionId: 'machines.presets.archive',
        machineId: 'original-host', installationId: 'original-installation', tokenEpoch: 0,
        execute: (input, context) => {
            roots.push({ input, target: context.target, invocation: context.invocation,
                credentialMaterial: {
                    secret: 'secret' in context.requesterAccountContext,
                    encryption: 'encryption' in context.requesterAccountContext,
                } });
            return { kind: 'conflict', currentRevision: 9 };
        } });
    const input = { homeId: fixture.homeId, id: fixture.row().id, expectedRevision: fixture.row().revision };
    const context = { serverId: fixture.serverId, surface: 'ui' as const, authority: 'present_user' as const,
        actionRequestId: `archive-root-${entry}`, defaultSessionMachineId: 'unrelated-focused-machine', signal: fixture.signal };
    const executor = createDefaultActionExecutor();
    const result = entry === 'executeConfirmed' ? await executor.executeConfirmed('machines.presets.archive', input, context)
        : await (async () => {
            const prepared = await executor.prepare('machines.presets.archive', input, context);
            expect(prepared.kind).toBe('ready');
            expect(roots).toEqual([]);
            return prepared.kind === 'ready' ? await prepared.invocation.run() : prepared.result;
        })();
    expect({ result, roots }, JSON.stringify(result)).toMatchObject({ result: { ok: true, result: { kind: 'conflict', currentRevision: 9 } },
        roots: [{ input, target: { kind: 'machine', machineId: 'original-host' },
            // The person's own computer uses the keys it already holds; no request carries them.
            credentialMaterial: { secret: false, encryption: false } }] });
    expect(homes.requestsFor(machinePresetActionEndpointPathV1('machines.presets.update'))).toEqual([]);
    expect(homes.requestsFor(machinePresetActionEndpointPathV1('machines.presets.archive'))).toEqual([]);
    expect(fixture.row().revision).toBe(input.expectedRevision);
});

it.each([['executeConfirmed', 'plain'], ['prepare', 'plain'], ['executeConfirmed', 'e2ee'], ['prepare', 'e2ee']] as const)('refuses retained-image Archive before disclosure to a foreign custodian (%s, %s)', async (entry, mode) => {
    const fixture = await archiveFixture('foreign-host', false, false, true, mode);
    let received = false;
    await answerExternalActionAccountForHome(homes, fixture.serverId, { actionId: 'machines.presets.archive',
        machineId: 'foreign-host', installationId: 'foreign-installation', tokenEpoch: 0,
        custodian: { accountId: 'other-account', displayName: 'Other person' },
        execute: () => { received = true; return { kind: 'conflict', currentRevision: 9 }; } });
    homes.answer(fixture.serverId, 'POST /v1/actions/machines.presets.archive/execution-authorization', {
        status: 403, body: { error: 'credential_scope_denied', failureCause: { phase: 'machines.presets.archive',
            errorClass: 'Error', errorCode: 'credential_scope_denied', httpStatus: null,
            nativeErrorReason: 'prepared_image_custodian_required' } },
    });
    const input = { homeId: fixture.homeId, id: fixture.row().id, expectedRevision: fixture.row().revision };
    const context = { serverId: fixture.serverId, surface: 'ui' as const, authority: 'present_user' as const,
        actionRequestId: `foreign-archive-${entry}-${mode}`, signal: fixture.signal };
    const executor = createDefaultActionExecutor();
    const result = entry === 'executeConfirmed' ? await executor.executeConfirmed('machines.presets.archive', input, context)
        : await (async () => {
            const prepared = await executor.prepare('machines.presets.archive', input, context);
            return prepared.kind === 'ready' ? await prepared.invocation.run() : prepared.result;
        })();
    expect(result).toMatchObject({ ok: false, errorCode: 'credential_scope_denied',
        failureCause: { nativeErrorReason: 'prepared_image_custodian_required' } });
    expect(received).toBe(false);
    expect(homes.requestsFor('/v1/actions/machines.presets.archive')).toEqual([]);
    expect(fixture.row().revision).toBe(input.expectedRevision);
});

it.each(['revoked', 'replaced', 'offline', 'missing', 'cancelled'] as const)
('archives only a permanently unavailable original host (%s)', async state => {
    const fixture = await archiveFixture('original-host');
    const machine = createPlainMachineRowFixture({ id: 'original-host', accountId: 'owner' });
    const lifetime = new AbortController();
    onTestFinished(() => lifetime.abort());
    homes.answer(fixture.serverId, '/v1/machines/read-batch', { select: async body => {
        if (state === 'cancelled') lifetime.abort();
        return { body: await createMachineReadBatchResponseFixture(body,
        () => state === 'missing' ? null : { ...machine, active: false,
            ...(state === 'revoked' || state === 'cancelled' ? { revokedAt: 1 } : {}),
            ...(state === 'replaced' ? { replacedByMachineId: 'replacement-host' } : {}) }).json() };
    } });
    const preset = fixture.row();
    const result = await createDefaultActionExecutor().executeConfirmed('machines.presets.archive', {
        homeId: fixture.homeId, id: preset.id, expectedRevision: preset.revision,
    }, { serverId: fixture.serverId, surface: 'ui', authority: 'present_user', actionRequestId: `archive-${state}`, signal: lifetime.signal })
        .catch(error => { expect(state).toBe('cancelled'); expect(error).toMatchObject({ name: 'AbortError' }); return undefined; });
    if (state === 'revoked' || state === 'replaced') {
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'saved' } });
        expect(fixture.row()).toHaveProperty('archivedAt');
        expect(fixture.row().content).toMatchObject({ t: 'plain', v: { prepared: {
            status: 'cancelled', code: 'preparation_cleanup_required',
            artifact: { value: { image: 'original-image' } }, binding: { machineId: 'original-host' },
        } } });
    } else {
        if (result) expect(result).toMatchObject({ ok: false });
        expect(fixture.row()).not.toHaveProperty('archivedAt');
        expect(fixture.row().content).toMatchObject({ t: 'plain', v: { prepared: {
            artifact: { value: { image: 'original-image' } },
        } } });
    }
});

it('returns an observable preparation failure while Account availability has not loaded', async () => {
    const fixture = await archiveFixture();
    clearPluginAccountAvailabilityProjection();
    const preset = fixture.row();
    const result = await createDefaultActionExecutor().executeConfirmed('machines.presets.archive', {
        homeId: fixture.homeId, id: preset.id, expectedRevision: preset.revision,
    }, { serverId: fixture.serverId, surface: 'ui', authority: 'present_user', actionRequestId: 'archive-unavailable', signal: fixture.signal });
    expect(result).toMatchObject({ ok: false, errorCode: 'account_availability_not_loaded' });
    expect(fixture.row()).not.toHaveProperty('archivedAt');
    expect(fixture.row().content).toMatchObject({ t: 'plain', v: { prepared: { artifact: { value: { image: 'original-image' } } } } });
});

it.each([{ refuseFirst: false }, { refuseFirst: true }])('cleans the original image through its Account and restores cold (%j)', async ({ refuseFirst }) => {
    const fixture = await archiveFixture('unrelated-original-host', true);
    homes.answer(fixture.serverId, '/v1/machines/read-batch', { select: async body => ({
        body: await createMachineReadBatchResponseFixture(body, () => ({
            ...createPlainMachineRowFixture({ id: 'unrelated-original-host', accountId: 'owner' }), revokedAt: 1,
        })).json(),
    }) });
    const account = fixture.account;
    const input = { homeId: fixture.homeId, id: fixture.row().id, expectedRevision: fixture.row().revision };
    const native: unknown[] = [];
    let refuse = refuseFirst;
    const executor = createActionExecutor({
        prepareHostReviewedChildren: request => prepareUiManagedProvisionerAdmission(request, account),
        machinePresetArchive: request => executeUiMachinePresetArchive(request, account),
        // Native plugin execution is the OS/process boundary; review, custody,
        // Common cleanup, HTTP persistence and final Archive remain real.
        routeHostChildAction: async ({ actionId, input: childInput, context }) => {
            expect(readHostReviewedChildOperationV1(context, actionId, childInput)?.parent)
                .toMatchObject({ actionId: 'machines.presets.archive', input: { homeId: input.homeId, id: input.id } });
            expect(context.invocationServices).not.toHaveProperty('managedMachine');
            expect(context.invocationServices).not.toHaveProperty('managedBootstrapCredential');
            expect(context.invocationServices?.connectedAccountPurposeBinding).toMatchObject({
                managedOperation: { credentialConfigurations: [{ revision: 'original-account-revision' }] },
            });
            native.push(childInput);
            if (refuse) { refuse = false; return { ok: true, result: { kind: 'refused', code: 'native_cleanup_denied' } }; }
            return { ok: true, result: { kind: 'confirmed' } };
        },
    });
    const executeArchive = async () => {
        const currentInput = { ...input, expectedRevision: fixture.row().revision };
        const context = {
            serverId: fixture.serverId, serverIdentityId: fixture.homeId, surface: 'ui', authority: 'present_user',
            actionCaller: { kind: 'host' }, runtimeAccountId: account.accountId,
            actionRequestId: 'archive-original', signal: fixture.signal,
            actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'machines.presets.archive': ['ui'] } }),
        } satisfies ActionExecutorContext;
        return await executor.execute('machines.presets.archive', currentInput, context);
    };
    if (refuseFirst) {
        expect(await executeArchive()).toMatchObject({ ok: false, errorCode: 'native_cleanup_denied' });
        expect(fixture.row()).not.toHaveProperty('archivedAt');
        expect(fixture.row().content).toMatchObject({ t: 'plain', v: { prepared: { artifact: { value: { image: 'original-image' } } } } });
    }
    const archived = await executeArchive();
    expect(archived, JSON.stringify(archived)).toMatchObject({ ok: true, result: { kind: 'saved' } });
    expect(native).toMatchObject(Array.from({ length: refuseFirst ? 2 : 1 }, () => ({ input: { artifact: { value: { image: 'original-image' } } } })));
    expect(fixture.row()).toHaveProperty('archivedAt');
    expect(fixture.row().content).toMatchObject({ t: 'plain', v: { prepared: { status: 'cancelled' } } });
    expect(JSON.stringify(fixture.row().content)).not.toContain('original-image');
    const restoreInput = { homeId: fixture.homeId, id: fixture.row().id, expectedRevision: fixture.row().revision };
    const restored = await createDefaultActionExecutor().executeConfirmed('machines.presets.restore', restoreInput, {
        serverId: fixture.serverId, surface: 'ui', authority: 'present_user', actionRequestId: 'restore-cold', signal: fixture.signal,
    });
    expect(restored, JSON.stringify(restored)).toMatchObject({ ok: true, result: { kind: 'saved' } });
    expect(fixture.row()).not.toHaveProperty('archivedAt');
    expect(JSON.stringify(fixture.row().content)).not.toContain('original-image');
    expect(native).toHaveLength(refuseFirst ? 2 : 1);
});

it.each(['plain', 'e2ee'] as const)('archives a cold personal preset without its previous provider or a share record (%s)', async mode => {
    const fixture = await archiveFixture(undefined, false, true, false, mode);
    homes.answer(fixture.serverId, '/v1/kv/bulk', { status: 403, body: { error: 'permission_denied' } });
    const restore = installBundledPluginUiDeclarationsForTests([]);
    clearPluginAccountAvailabilityProjection();
    try {
        const preset = fixture.row();
        const result = await createDefaultActionExecutor().executeConfirmed('machines.presets.archive', {
            homeId: fixture.homeId, id: preset.id, expectedRevision: preset.revision,
        }, { serverId: fixture.serverId, surface: 'ui', authority: 'present_user', actionRequestId: 'archive-cold', signal: fixture.signal });
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'saved' } });
        expect(fixture.row()).toHaveProperty('archivedAt');
        expect(homes.requestsFor('/v1/kv/bulk')).toEqual([]);
    } finally { restore(); }
});
