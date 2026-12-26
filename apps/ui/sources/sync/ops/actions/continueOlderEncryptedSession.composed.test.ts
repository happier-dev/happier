import { installationXWingFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { expect, it, onTestFinished, vi } from 'vitest';

import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { verifyRequesterAccountKeyProofV1 } from '@happier-dev/protocol/crypto/accountKeyProofV1';
import { openExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';

import { encodeBase64 } from '@/encryption/base64';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createServedHomeAccountToken, installRealActionExecutorModuleLoader, serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createSessionCreationActionHttpBoundary } from '@/dev/testkit/harness/sessionCreationActionHttpBoundary';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { storage } from '@/sync/domains/state/storageStore';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { listSpawnConnectedServicesForActions } from '@/sync/ops/actions/agentInventoryActionDeps';
import { createPrepareSessionSpawnInput } from '../../../../../cli/src/session/creation/prepareSessionSpawnInput';
import { executeSessionSpawnNewAction } from './sessionSpawnNewAction';

// The Machine's RPC transport is the boundary: the source Session's folder exists there.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    const { createExistingSessionDirectoryPreflightResult } = await import('@/dev/testkit/fixtures/sessionFixtures');
    const { RPC_METHODS } = await import('@happier-dev/protocol/rpc');
    return createServerScopedMachineRpcBoundaryMock(async ({ method, payload }) => {
        if (method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT) return createExistingSessionDirectoryPreflightResult(payload);
        throw Object.assign(new Error('Unexpected Machine RPC ' + method), { rpcErrorCode: 'RPC_METHOD_NOT_AVAILABLE' });
    });
});

const codex = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;

const SERVER_IDENTITY = 'srv_continue_older';

async function continueFromSource(source: Readonly<{ id: string; encryptionMode: 'plain' | 'e2ee' }>) {
    onTestFinished(await installRealActionExecutorModuleLoader());
    let receiver: Awaited<ReturnType<typeof createSessionCreationActionHttpBoundary>> | null = null;
    const secret = getRandomBytes(32);
    const served = await serveActionHomes({
        homes: [{ key: 'home', serverUrl: 'https://continue-older.test', accountId: 'account', serverIdentityId: SERVER_IDENTITY, currentAccount: true,
            accountMode: 'plain', credentials: { token: createServedHomeAccountToken('account', true),
                secret: encodeBase64(secret, 'base64url'), custody: 'historical' } }],
        route: async request => await receiver?.handle(request.url, { method: request.method, headers: request.headers,
            ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}) }) ?? undefined,
    });
    onTestFinished(served.dispose);
    const serverId = served.homes.home!.id;
    const account = await captureLazyActionAccountContext(serverId);
    onTestFinished(account.dispose);
    const births: unknown[] = [];
    receiver = await createSessionCreationActionHttpBoundary({
        account, machineId: 'machine-1', tokenEpoch: 0,
        prepareSessionSpawnNewInput: createPrepareSessionSpawnInput({ token: account.credentials.token, sessionId: '', mode: 'plain', ctx: null },
            { serverId: SERVER_IDENTITY, serverHttpBaseUrl: account.endpointUrl },
            { spawnConnectedServicesList: (list, context) => listSpawnConnectedServicesForActions({ ...list, signal: context?.signal }) }),
        sessionSpawnNew: async birth => {
            births.push(birth.admittedInput);
            return { type: 'success', disposition: 'created', sessionId: 'continued', executionTarget: { serverId: SERVER_IDENTITY, machineId: 'machine-1' },
                organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'notRequested' } };
        },
    });
    storage.getState().applyMachines([createHydratedPlainMachineFixture({ id: 'machine-1', accountId: 'account', machine: receiver.machineProjection })],
        true, { sourceServerId: serverId });
    storage.getState().applySessions([createSessionFixture({ ...source, serverId })]);

    const result = await executeSessionSpawnNewAction({
        executionTarget: { serverId, machineId: 'machine-1' }, agentTarget: codex, creationKey: 'continue-older-1',
        directory: { kind: 'path', path: '/work/app' }, initialInput: { text: 'and now the tests' },
        sourceContext: { v: 1, kind: 'session_replay', sourceSessionId: source.id, forkPoint: { type: 'latest' }, continuation: true },
    }, { surface: 'ui', authority: 'present_user', serverId, expectedAccountId: 'account' });

    expect(result).toMatchObject({ ok: true, result: { type: 'success', sessionId: 'continued' } });
    expect(births).toEqual([expect.objectContaining({ sourceContext: expect.objectContaining({ sourceSessionId: source.id }) })]);
    const opened = openExternalActionRequesterAccountContextV1({ authorization: receiver.requests[0]?.remote.authorization,
        purpose: { kind: 'external_action' }, machineId: 'machine-1', installationId: receiver.machine.installationId!,
        serverIdentityId: SERVER_IDENTITY, installationXWing: installationXWingFixture(receiver.installationPrivateKey), includeInvocation: true });
    if (!opened) throw new Error('Expected the private Account box of an own start');
    return { secret, opened, token: account.credentials.token };
}

it('proves the kept key to the computer when the older Session is encrypted, and sends no key', async () => {
    const { secret, opened, token } = await continueFromSource({ id: 'older-encrypted', encryptionMode: 'e2ee' });
    expect(opened.credentials).toEqual({ token });
    expect(verifyRequesterAccountKeyProofV1({ request: opened.provenRequest.request, proof: opened.provenRequest.proof,
        accepts: { contentKey: deriveAccountMachineKeyFromRecoverySecret(secret) } })).toBe(true);
}, 60_000);

it('uses no kept key when the Session it continues is not encrypted', async () => {
    const { opened } = await continueFromSource({ id: 'plain-source', encryptionMode: 'plain' });
    expect(opened.provenRequest.proof).toBeUndefined();
}, 60_000);
