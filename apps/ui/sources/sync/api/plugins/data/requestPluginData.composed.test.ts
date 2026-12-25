import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import nacl from 'tweetnacl';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1, DATABASE_CAPTURE_STATUS_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { bindExternalActionExecutionAuthorizationHttpPathV1, ExternalActionExecutionAuthorizationRequestV1Schema, projectExternalActionContributedActionEnvelopeV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { openExternalActionRequestV2, prepareExternalActionResponseV2, projectExternalActionEncryptionBindingV2, type ExternalActionEncryptionBindingV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { formatQualifiedPluginActionId, parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { openPluginAccountStoragePrivatePayloadV1, PluginAccountStorageMutationRequestV1Schema, sealPluginAccountStoragePrivatePayloadV1,
    type PluginAccountStorageEntryV1 } from '@happier-dev/protocol/plugins/data/accountKvV1';
import { changeRequestPluginKvV1, readRequestPluginChangesV1, readRequestPluginKvV1, type RequestPluginDataV1 } from '@happier-dev/protocol/plugins/data/requestPluginDataV1';
import { openExternalActionInvocationTransportKeyV1, openExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { PLUGIN_MANIFEST } from '@happier-dev/plugins-telemetry/manifest';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { recordAccountStoredContentServerRequirements } from '@/sync/http/accountStoredContentCompatibility';
import { createMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { activate } from '../../../../../../../packages/plugins/telemetry/src/exceptions/accountRuntime';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { executeOriginalAccountActionTransport } = await import('@/sync/api/externalActionAccountTransport');
const { installPortableAccountPluginReleaseForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');

const secret = new Uint8Array(32).fill(71);
const sealing = { material: { type: 'legacy' as const, secret }, randomBytes: getRandomBytes, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }) };
const installation = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(23));
const [machineId, installationId, serverIdentityId, accountId] = ['machine-1', 'their-installation', 'srv_home', 'guest'];
const project = { serverId: serverIdentityId, machineId, projectId: 'shop' };
const choice = `capture:${JSON.stringify([serverIdentityId, machineId, 'shop'])}`;
const storagePath = `/v1/account/plugin-storage/${encodeURIComponent(PLUGIN_MANIFEST.id)}`;

describe("an encrypted person's saved Capture choice on another person's computer", () => {
    let account: Awaited<ReturnType<typeof captureLazyActionAccountContext>>;
    let serverId: string;
    let installed: Awaited<ReturnType<typeof installPortableAccountPluginReleaseForTest>>;
    let saved: { revision: number; values: Record<string, PluginAccountStorageEntryV1> };
    /** What the plugin does there, with the data of this one request. */
    let onComputer: (sent: RequestPluginDataV1 | undefined) => ActionExecuteResult;

    beforeEach(async () => {
        await homes.reset();
        saved = { revision: 1, values: { other: { version: 4, value: 'stays at home' } } };
        const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }), secret: encodeBase64(secret, 'base64url') };
        serverId = await homes.addHome({ name: 'Home', serverUrl: 'https://capture-choice.test', serverIdentityId, accountId,
            currentAccount: true, accountEncryptionMode: 'e2ee', credentials });
        homes.answer(serverId, '/v1/account/encryption/currentness', { body: { ...createAccountEncryptionCurrentnessFixtureForCredentials(credentials), accountScopedWriteV2At: null } });
        // The App knows this from the Home's features before a person can press anything.
        recordAccountStoredContentServerRequirements({ serverUrl: 'https://capture-choice.test',
            requirements: { v: 1, minimumProtocolVersion: 2, currentProtocolVersion: 3, declarationTransport: 'http-header-and-socket-auth-v1' } });
        await homes.setActionPolicy(serverId, ACTION_INVOKE_ACTION_ID_V1, 'ui', 'allowed');
        homes.answer(serverId, '/v2/account/settings', { body: { version: 7, content: { t: 'encrypted',
            c: sealAccountScopedBlobCiphertext({ kind: 'account_settings', ...sealing, payload: {} }) } } });
        const folder = { id: 'checkout', serverId: serverIdentityId, machineId, rootPath: '/shop', projectKey: 'shop', createdAtMs: 1 };
        const key = { kind: 'workspace-ref' as const, serverId: serverIdentityId, id: folder.id };
        homes.answer(serverId, `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: { status: 'listed', coverage: 'complete',
            rows: [{ key, revision: 0, content: createProjectAccountRowCipherV1({ mode: 'e2ee', ...sealing }).seal({ key, value: folder }) }] } });
        homes.answer(serverId, `GET ${storagePath}`, { select: () => ({ body: { status: 'present', revision: saved.revision,
            content: { t: 'encrypted', c: sealPluginAccountStoragePrivatePayloadV1({ ...sealing, payload: { v: 1, values: saved.values } }) } } }) });
        homes.answer(serverId, `POST ${storagePath}`, { select: body => {
            const { expectedRevision, content } = PluginAccountStorageMutationRequestV1Schema.parse(body);
            if (expectedRevision !== saved.revision) return { body: { status: 'conflict', revision: saved.revision } };
            if (content?.t !== 'encrypted') throw new Error('Expected the encrypted row');
            saved = { revision: saved.revision + 1, values: openPluginAccountStoragePrivatePayloadV1({ material: sealing.material, ciphertext: content.c })!.values };
            return { body: { status: 'updated', revision: saved.revision } };
        } });
        homes.answer(serverId, bindExternalActionExecutionAuthorizationHttpPathV1(ACTION_INVOKE_ACTION_ID_V1), { select: body => {
            const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            return { body: { v: 1, token: 'home-proof', binding: { ...binding(envelope.requestId), machineId, installationId, admittedMachineRole: 'use',
                accountEncryptionMode: 'e2ee', custodianAccountId: 'custodian',
                contributedActionId: formatQualifiedPluginActionId(projectExternalActionContributedActionEnvelopeV1({ actionId: ACTION_INVOKE_ACTION_ID_V1, envelope })!),
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                ...(envelope.v === 2 && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}) } } };
        } });
        homes.answer(serverId, `/v1/actions/${ACTION_INVOKE_ACTION_ID_V1}`, { select: body => {
            const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            if (!executionAuthorization || envelope.v !== 2) throw new Error('Expected the sealed request');
            const recipient = { authorization: executionAuthorization, machineId, installationId, serverIdentityId, installationPrivateKey: installation.secretKey };
            const context = openExternalActionRequesterAccountContextV1({ ...recipient, includeInvocation: true, purpose: { kind: 'external_action' } });
            expect(context?.credentials.encryption).toBeUndefined();
            const material = openExternalActionInvocationTransportKeyV1(recipient)!;
            const requestBinding = projectExternalActionEncryptionBindingV2(executionAuthorization.binding);
            expect(openExternalActionRequestV2({ envelope, binding: requestBinding, material, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 })).not.toBeNull();
            const sent = context?.invocation?.requesterPolicy?.pluginData ?? [];
            const execution = onComputer(sent.find(data => data.pluginId === PLUGIN_MANIFEST.id));
            return { body: prepareExternalActionResponseV2({ request: envelope, binding: requestBinding, executedMachineId: machineId, material,
                randomBytes: getRandomBytes, execution, pluginChanges: readRequestPluginChangesV1(sent) }).response };
        } });
        account = await captureLazyActionAccountContext(serverId);
        installed = await installPortableAccountPluginReleaseForTest({ manifest: PLUGIN_MANIFEST, activate, accountLifetime: account.accountOnlyLifetime, publishProjection: true });
    });
    afterEach(async () => { await installed?.dispose(); account?.dispose(); vi.useRealTimers(); await homes.reset(); });

    const binding = (requestId: string): ExternalActionEncryptionBindingV2 => ({ serverIdentityId, accountId, authentication: { kind: 'account', tokenEpoch: 0 },
        actionId: ACTION_INVOKE_ACTION_ID_V1, requestId, target: { kind: 'machine', machineId } });
    let requests = 0;
    const invoke = (qualifiedId: string, input: unknown, custodian = 'custodian') => executeOriginalAccountActionTransport({ account, accountMode: 'e2ee',
        binding: binding(`press-${requests += 1}`), input: { action: parseQualifiedPluginActionId(qualifiedId), input }, authority: 'present_user',
        invocation: { surface: 'ui', authority: 'present_user', caller: { kind: 'host' } },
        machineCustody: { accountMode: 'e2ee', installationId, installationPublicKey: installation.publicKey, custodian: { accountId: custodian } } });
    /** What telemetry's configureCapturePreference does with the row there. */
    const turnOn = (sent: RequestPluginDataV1 | undefined): ActionExecuteResult => {
        const before = readRequestPluginKvV1(sent!).get(choice);
        changeRequestPluginKvV1(sent!, choice, { version: (before?.version ?? 0) + 1, value: true });
        return { ok: true, result: { ok: true, enabled: true } };
    };

    it('saves the choice they made there and brings it along the next time', async () => {
        onComputer = turnOn;
        expect(await invoke(DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1, { project, enabled: true })).toMatchObject({ ok: true });
        expect(saved.values).toEqual({ other: { version: 4, value: 'stays at home' }, [choice]: { version: expect.any(Number), value: true } });

        const seen: unknown[] = [];
        onComputer = sent => { seen.push(sent); return { ok: true, result: { ok: true } }; };
        expect(await invoke(DATABASE_CAPTURE_STATUS_ACTION_ID_V1, { source: { kind: 'worktree', ...project, workspaceId: 'checkout' } })).toMatchObject({ ok: true });
        expect(seen).toEqual([{ pluginId: PLUGIN_MANIFEST.id, kv: [{ key: choice, entry: saved.values[choice] }] }]);
        expect(saved.revision).toBe(2);
    });

    it('keeps what they changed meanwhile and says that the other change was not saved', async () => {
        onComputer = sent => {
            saved = { revision: 2, values: { ...saved.values, [choice]: { version: 1, value: false } } };
            return turnOn(sent);
        };
        expect(await invoke(DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1, { project, enabled: true }))
            .toMatchObject({ ok: false, errorCode: 'plugin_account_kv_conflict', effectAttempted: true });
        expect(saved).toEqual({ revision: 2, values: expect.objectContaining({ [choice]: { version: 1, value: false } }) });
    });

    it("saves nothing that the request did not carry", async () => {
        onComputer = sent => {
            changeRequestPluginKvV1(sent!, choice, { version: 1, value: true });
            // A computer that answers with a row of its own choice.
            (sent!.kv as { key: string; entry: PluginAccountStorageEntryV1 | null }[]).push({ key: 'other', entry: { version: 4, value: 'guessed' } });
            changeRequestPluginKvV1(sent!, 'other', { version: 5, value: 'overwritten' });
            return { ok: true, result: { ok: true, enabled: true } };
        };
        await invoke(DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1, { project, enabled: true });
        expect(saved.values).toMatchObject({ other: { version: 4, value: 'stays at home' }, [choice]: { value: true } });
    });

    it('brings it along for a button of the page of a computer they may also manage', async () => {
        const { storage } = await import('@/sync/domains/state/storage');
        const { machinePluginStructuredMessageActionExecute } = await import('@/sync/ops/machineContributionRegistryProjection');
        const previous = storage.getState();
        onTestFinished(() => storage.setState(previous));
        const access = { role: 'manage' as const, accessState: 'ready' as const, resourceMode: 'e2ee' as const, custodian: { accountId: 'custodian', displayName: 'Owner' } };
        storage.setState({ machineListByServerId: { [serverId]: [createMachineFixture({ id: machineId, isShared: true, access })] },
            machineListStatusByServerId: { [serverId]: 'idle' } });
        homes.answer(serverId, `/v1/machines/${machineId}`, { body: { machine: { ...createPlainMachineRowFixture({ id: machineId, accountId: 'custodian' }),
            installationId, installationPublicKey: encodeBase64(installation.publicKey), access } } });
        onComputer = turnOn;
        expect(await machinePluginStructuredMessageActionExecute(machineId, { serverId, accountLifetime: account.accountLifetime, expectedContributorOccurrenceId: 'there',
            qualifiedActionId: `${PLUGIN_MANIFEST.id}/capture/configure`, executionSurface: 'ui', input: { project, enabled: true },
            invocation: { kind: 'mountedPluginSurface', mountedBinding: { pluginId: PLUGIN_MANIFEST.id, contributionLocalId: 'capture', occurrenceId: 'there',
                materializationRef: { machineId, materializationId: 'there', pluginId: PLUGIN_MANIFEST.id } } } })).toMatchObject({ supported: true, result: { ok: true } });
        expect(saved.values).toMatchObject({ [choice]: { value: true } });
    });

    it("lets only the App's own copy of the plugin name what is sent, not one that only that computer has", async () => {
        const { publishCommittedAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
        const actionsById = Object.fromEntries(Object.entries(installed.projection.actionsById).map(([id, action]) => {
            if (action.id !== 'capture/request-data') return [id, action];
            const { hostAccountOrigin: _ofTheApp, ...there } = { hostAccountOrigin: undefined, ...action };
            return [id, { ...there, hostOrigin: { machineId, serverId, phase: 'current', interactionEnabled: true } }];
        }));
        const projection = { ...installed.projection, actionsById };
        onTestFinished(publishCommittedAppShellPluginUiProjection(() => projection));
        const seen: unknown[] = [];
        onComputer = sent => { seen.push(sent); return { ok: true, result: { ok: true, kv: ['other'] } }; };
        await invoke(DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1, { project, enabled: true });
        expect(seen).toEqual([undefined]);
        expect(homes.requestsFor(storagePath)).toHaveLength(0);
    });

    it('reads nothing for an Action that names no saved data', async () => {
        const seen: unknown[] = [];
        onComputer = sent => { seen.push(sent); return { ok: true, result: { ok: true } }; };
        await invoke('happier.telemetry/actions/capture/clear', { source: { kind: 'worktree', ...project, workspaceId: 'checkout' } });
        expect(seen).toEqual([undefined]);
        expect(homes.requestsFor(storagePath)).toHaveLength(0);
    });
});
