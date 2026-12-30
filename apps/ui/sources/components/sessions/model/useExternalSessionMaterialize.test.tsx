import { AccountSettingsSchema } from '@happier-dev/protocol/account/settings/accountSettings';
import { EXTERNAL_SESSION_MATERIALIZE_START_ACTION_ID } from '@happier-dev/protocol/actions/actionIds';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { LinkedExternalSessionV1 } from '@happier-dev/protocol/sessions/external/linked-metadata';
import { ExternalSessionMaterializeActionInputV1Schema, ExternalSessionMaterializeStartInputV1Schema } from '@happier-dev/protocol/sessions/external/operationActionSchemasV1';
import { ExternalSessionOperationProgressV1Schema } from '@happier-dev/protocol/sessions/external/operationV1';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { act, createDeferred, renderHook, standardCleanup } from '@/dev/testkit';
import { createHydratedPlainMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installSessionActionFixture, installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { settingsParse } from '@/sync/domains/settings/settings';

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ confirmResult: true }).module;
});
const { Modal } = await import('@/modal');
const modal = { alert: vi.mocked(Modal.alert), confirm: vi.mocked(Modal.confirm) };
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
let answerRpc: Parameters<typeof installSessionActionRpcBoundary>[0];
const requests = installSessionActionRpcBoundary((request, context) => answerRpc(request, context));
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const { useExternalSessionMaterialize } = await import('./useExternalSessionMaterialize');
const { useExternalSessionContinueInNewSession } = await import('./useExternalSessionContinueInNewSession');
const { t } = await import('@/text');

const actionId = EXTERNAL_SESSION_MATERIALIZE_START_ACTION_ID;
const machineId = 'materialize-machine';
const accountId = 'materialize-account';
const sessionId = 'materialize-session';
const serverUrl = 'https://materialize-actions.test';
const serverIdentityId = 'srv_materialize_actions';
const link = {
    v: 1, agentId: 'claude', machineId, remoteSessionId: 'remote-session',
    source: { kind: 'claudeConfig', projectId: 'fixture-project' }, linkedAtMs: 1_000,
} satisfies LinkedExternalSessionV1;
const progress = ExternalSessionOperationProgressV1Schema.parse({
    v: 1, operationId: 'materialize-operation', revision: 1,
    request: { plan: 'materialize', targetStorageMode: 'external-linked', targetRuntimeMode: null },
    status: 'running', phase: 'validating', timeline: ['validating', 'staging', 'importing', 'publishing'],
    updatedAtMs: 1, priorStableStorage: { state: 'machine_only' }, currentStorageState: 'machine_only',
    checkpoint: { sourcePagesRead: 0, stagedItemCount: 0, importedItemCount: 0, requiredItemFailures: {
        total: 0, record: 0, media: 0, conversion: 0, diagnosticsTruncated: false,
    } },
    fence: { kind: 'none' },
});
const onlineStatus = {
    ok: true as const, machineOnline: true, runnerActive: true, activity: 'running' as const,
    canTakeOverDirect: false, canTakeOverPersist: false, canForceStop: false,
};
let serverId: string;
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;

function installActionSetting(enabled: boolean) {
    const settings = AccountSettingsSchema.parse({ actionsSettingsV1: {
        v: 1, actions: { [actionId]: { enabled } },
    } });
    homes.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: settings }, version: 1 } });
    storage.setState({ settings: settingsParse(settings) });
}

function mount(refreshNow = vi.fn(async () => onlineStatus)) {
    const runtime = { externalSessionLink: link, status: onlineStatus, refreshNow, sessionServerId: serverId };
    return renderHook(() => useExternalSessionMaterialize({ sessionId, hasWriteAccess: true, externalSessionRuntime: runtime }));
}

beforeEach(async () => {
    await homes.reset();
    requests.length = 0;
    modal.alert.mockClear();
    modal.confirm.mockReset().mockResolvedValue(true);
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }) };
    serverId = await homes.addHome({ name: 'Materialize Action Home', serverUrl, serverIdentityId, accountId, credentials });
    const machine = createPlainMachineRowFixture({ id: machineId, accountId });
    homes.answer(serverId, `/v1/machines/${machineId}`, { body: { machine } });
    homes.answer(serverId, '/v1/machines', { body: [machine] });
    connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId, accountId, credentials, request: homes.request });
    installHomeGovernanceBoundaries(homes);
    storage.getState().activateProfileScope({ serverId, accountId });
    storage.getState().applyMachines([createHydratedPlainMachineFixture({ id: machineId, accountId })], true, { sourceServerId: serverId });
    installSessionActionFixture({ homes, storage, serverId,
        session: { id: sessionId, active: false, metadata: { path: '/repo', host: 'tester.local', machineId, externalSessionV1: link } } });
    installActionSetting(true);
    answerRpc = (request, context) => {
        expect(context.serverUrl).toBe(serverUrl);
        expect(request.method).toBe(`${machineId}:${RPC_METHODS.DAEMON_EXTERNAL_SESSION_MATERIALIZE_START}`);
        expect(ExternalSessionMaterializeStartInputV1Schema.parse(request.params).request.sessionId).toBe(sessionId);
        return { ok: true, progress };
    };
});
afterEach(async () => {
    standardCleanup();
    await connection?.dispose();
    connection = undefined;
});

describe('footer materialization through the Action front door', () => {
    it('passes the exact Start progress to Continue and applies the Account Action setting to the same press', async () => {
        const hook = await mount();
        try {
            await act(async () => expect(await hook.getCurrent().requestMaterialize()).toEqual(progress));
            expect(requests).toHaveLength(1);
            expect(modal.confirm).not.toHaveBeenCalled();

            installActionSetting(false);
            await act(async () => expect(await hook.getCurrent().requestMaterialize()).toBeNull());
            expect(requests).toHaveLength(1);
            expect(modal.alert).toHaveBeenCalled();
        } finally {
            await hook.unmount();
        }
    });

    it('does not release a Continue receipt after the mounted footer retires', async () => {
        const issued = createDeferred<void>();
        const response = createDeferred<{ ok: true; progress: typeof progress }>();
        answerRpc = () => {
            issued.resolve();
            return response.promise;
        };
        const hook = await mount();
        let pending: ReturnType<ReturnType<typeof hook.getCurrent>['requestMaterialize']> | undefined;
        await act(async () => {
            pending = hook.getCurrent().requestMaterialize();
            await issued.promise;
        });
        await hook.unmount();
        response.resolve({ ok: true, progress });
        expect(await pending).toBeNull();
        expect(modal.alert).not.toHaveBeenCalled();
    });

    it('lets Start settle even when a separate status refresh could not read the source', async () => {
        const refreshNow = vi.fn(async () => { throw new Error('status unavailable'); });
        const hook = await mount(refreshNow);
        try {
            await act(async () => expect(await hook.getCurrent().requestMaterialize()).toEqual(progress));
            expect(requests).toHaveLength(1);
            expect(refreshNow).not.toHaveBeenCalled();
        } finally {
            await hook.unmount();
        }
    });

    it('replays a signed native import for the same requester after the Session footer remounts', async () => {
        const targetAgent = { pluginId: 'happier.agent.kilo', localId: 'kilo' };
        const convertedId = 'converted-session';
        const onConverted = vi.fn();
        const idempotencyKeys: string[] = [];
        await answerExternalActionAccountForHome(homes, serverId, {
            actionId, machineId, tokenEpoch: 0,
            execute(input, context) {
                expect(context.authorization.binding).toMatchObject({
                    accountId, custodianAccountId: accountId, machineId, actionId,
                });
                expect(context.invocation).toMatchObject({ surface: 'ui', authority: 'present_user', caller: { kind: 'host' } });
                const { request } = ExternalSessionMaterializeActionInputV1Schema.parse(input);
                expect(request).toMatchObject({ sessionId, targetAgent });
                idempotencyKeys.push(request.idempotencyKey);
                return idempotencyKeys.length === 2 && idempotencyKeys[0] === idempotencyKeys[1]
                    ? { ok: true, conversion: { sessionId: convertedId, alreadyImported: true } }
                    : { ok: false, error: { code: 'internal_error', message: 'Link temporarily unavailable' } };
            },
        });
        answerRpc = () => ({ ok: false, error: { code: 'not_allowed', message: 'Custodian required' } });
        const first = await mount();
        try {
            await act(async () => { await first.getCurrent().requestMaterialize({ targetAgent, onConverted }); });
            expect(idempotencyKeys).toHaveLength(1);
            expect(requests).toHaveLength(0);
            expect(modal.alert).toHaveBeenCalledWith(t('common.error'), t('externalSessions.operationErrorInternal'));
            expect(onConverted).not.toHaveBeenCalled();
        } finally {
            await first.unmount();
        }

        const remounted = await mount();
        try {
            await act(async () => { await remounted.getCurrent().requestMaterialize({ targetAgent, onConverted }); });
            expect(onConverted).toHaveBeenCalledWith(convertedId);
            expect(requests).toHaveLength(0);
        } finally {
            await remounted.unmount();
        }
    });

    it('starts a new attempt on an explicit Import after the previous session opened', async () => {
        const targetAgent = { pluginId: 'happier.agent.ohmypi', localId: 'ohmypi' };
        const onConverted = vi.fn();
        const convertedByKey = new Map<string, string>();
        await answerExternalActionAccountForHome(homes, serverId, {
            actionId, machineId, tokenEpoch: 0,
            execute(input) {
                const { request } = ExternalSessionMaterializeActionInputV1Schema.parse(input);
                const previous = convertedByKey.get(request.idempotencyKey);
                const convertedId = previous ?? `conversion-${convertedByKey.size + 1}`;
                convertedByKey.set(request.idempotencyKey, convertedId);
                return { ok: true, conversion: { sessionId: convertedId, alreadyImported: previous !== undefined } };
            },
        });

        const first = await mount();
        await act(async () => { await first.getCurrent().requestMaterialize({ targetAgent, onConverted }); });
        await first.unmount();
        const next = await mount();
        await act(async () => { await next.getCurrent().requestMaterialize({ targetAgent, onConverted }); });
        await next.unmount();

        expect(onConverted.mock.calls).toEqual([['conversion-1'], ['conversion-2']]);
        expect(requests).toHaveLength(0);
        expect(modal.confirm).not.toHaveBeenCalled();
    });

    it('reports the confirmed Codex no-op without opening a new Session', async () => {
        const targetAgent = { pluginId: 'happier.agent.codex', localId: 'codex' };
        const onConverted = vi.fn();
        const idempotencyKeys: string[] = [];
        await answerExternalActionAccountForHome(homes, serverId, {
            actionId, machineId, tokenEpoch: 0,
            execute(input) {
                const { request } = ExternalSessionMaterializeActionInputV1Schema.parse(input);
                expect(request.targetAgent).toEqual(targetAgent);
                idempotencyKeys.push(request.idempotencyKey);
                return { ok: false, error: { code: 'native_import_no_identity', message: 'Fixture confirmed no write' } };
            },
        });
        const hook = await mount();
        try {
            await act(async () => { await hook.getCurrent().requestMaterialize({ targetAgent, onConverted }); });
            expect(modal.alert).toHaveBeenCalledWith(
                t('common.error'), expect.stringContaining('did not create a new Session'),
            );
            expect(onConverted).not.toHaveBeenCalled();

            await act(async () => { await hook.getCurrent().requestMaterialize({ targetAgent, onConverted }); });
            expect(new Set(idempotencyKeys).size).toBe(2);
            expect(modal.confirm).not.toHaveBeenCalled();
            expect(onConverted).not.toHaveBeenCalled();
        } finally {
            await hook.unmount();
        }
    });

    it.each(['alert', 'chooser'] as const)('presents the native import refusal through the %s', async (surface) => {
        const targetAgent = { pluginId: 'happier.agent.ohmypi', localId: 'ohmypi' };
        const onConverted = vi.fn();
        const onAgentCliMissing = vi.fn();
        const missingCli = {
            errorCode: 'agent_cli_missing',
            error: 'Agent CLI is unavailable. Install the CLI or fix its configured path, then restart the daemon.',
        };
        await answerExternalActionAccountForHome(homes, serverId, {
            actionId, machineId, tokenEpoch: 0,
            execute(input) {
                expect(ExternalSessionMaterializeActionInputV1Schema.parse(input).request.targetAgent).toEqual(targetAgent);
                return missingCli;
            },
            failure: () => missingCli,
        });
        const hook = await mount();
        try {
            await act(async () => { await hook.getCurrent().requestMaterialize({
                targetAgent, targetAgentLabel: 'Oh My Pi', sourceMachineLabel: 'Workshop', onConverted,
                ...(surface === 'chooser' ? { onAgentCliMissing } : {}),
            }); });
            if (surface === 'chooser') {
                expect(onAgentCliMissing).toHaveBeenCalledWith({
                    failure: expect.objectContaining({ ok: false, ...missingCli }),
                    message: expect.stringMatching(/Oh My Pi.*Workshop/u),
                });
                expect(modal.alert).not.toHaveBeenCalled();
            } else {
                expect(modal.alert.mock.calls.at(-1)?.slice(0, 2)).toEqual([t('common.error'), t('machineAgents.agentNotReady')]);
            }
            expect(onConverted).not.toHaveBeenCalled();
        } finally {
            await hook.unmount();
        }
    });

    it('requires a new explicit confirmation before replacing an uncertain attempt', async () => {
        const targetAgent = { pluginId: 'happier.agent.ohmypi', localId: 'ohmypi' };
        const onConverted = vi.fn();
        const idempotencyKeys: string[] = [];
        await answerExternalActionAccountForHome(homes, serverId, {
            actionId, machineId, tokenEpoch: 0,
            execute(input) {
                const { request } = ExternalSessionMaterializeActionInputV1Schema.parse(input);
                idempotencyKeys.push(request.idempotencyKey);
                return idempotencyKeys.length > 1 && idempotencyKeys[0] !== request.idempotencyKey
                    ? { ok: true, conversion: { sessionId: 'reviewed-conversion', alreadyImported: false } }
                    : { ok: false, error: { code: 'reconciliation_required', message: 'Fixture write was interrupted' } };
            },
        });

        const uncertain = await mount();
        await act(async () => { await uncertain.getCurrent().requestMaterialize({ targetAgent, onConverted }); });
        expect(idempotencyKeys).toHaveLength(1);
        expect(onConverted).not.toHaveBeenCalled();
        await uncertain.unmount();

        const remounted = await mount();
        try {
            modal.confirm.mockResolvedValueOnce(false);
            await act(async () => { await remounted.getCurrent().requestMaterialize({ targetAgent, onConverted }); });
            expect(modal.confirm).toHaveBeenCalledOnce();
            expect(idempotencyKeys).toHaveLength(1);
            expect(onConverted).not.toHaveBeenCalled();

            modal.confirm.mockResolvedValueOnce(true);
            await act(async () => { await remounted.getCurrent().requestMaterialize({ targetAgent, onConverted }); });
            expect(idempotencyKeys).toHaveLength(2);
            expect(idempotencyKeys[1]).not.toBe(idempotencyKeys[0]);
            expect(onConverted).toHaveBeenCalledWith('reviewed-conversion');
            expect(requests).toHaveLength(0);
        } finally {
            await remounted.unmount();
        }
    });

    it('keeps a refused Start intent and starts a fresh import after discarding accepted progress', async () => {
        const success = answerRpc;
        answerRpc = () => ({ ok: false, error: { code: 'operation_conflict', message: 'daemon-private-detail' } });
        vi.mocked(Modal.show).mockImplementation(({ props }) => {
            (props as { onResolve: (result: { action: 'import' }) => void }).onResolve({ action: 'import' });
            return 'import-sheet';
        });
        type Operation = Parameters<typeof useExternalSessionContinueInNewSession>[0]['operation'];
        const runtime = { externalSessionLink: link, status: onlineStatus, refreshNow: async () => onlineStatus, sessionServerId: serverId };
        const openReplayFork = vi.fn();
        const hook = await renderHook<ReturnType<typeof useExternalSessionContinueInNewSession>, { operation: Operation }>(({ operation }) => {
            const { requestMaterialize } = useExternalSessionMaterialize({ sessionId, hasWriteAccess: true, externalSessionRuntime: runtime });
            return useExternalSessionContinueInNewSession({
                sessionId, replayEnabled: true, materializeNeeded: true, importPublished: false,
                operation, openReplayFork, requestMaterialize,
            });
        }, { initialProps: { operation: null } });
        const pressContinue = async () => act(async () => { await hook.getCurrent().requestContinue(); });
        try {
            await pressContinue();
            expect(modal.alert).toHaveBeenCalledWith(t('common.error'), t('externalSessions.operationActionErrorConflict'));
            answerRpc = success;
            await pressContinue();
            expect(hook.getCurrent().inFlight).toBe(true);
            const first = ExternalSessionMaterializeStartInputV1Schema.parse(requests[0]?.params);
            expect(ExternalSessionMaterializeStartInputV1Schema.parse(requests[1]?.params)).toEqual(first);

            await hook.rerender({ operation: { operationId: progress.operationId, status: 'discarded' } });
            expect(hook.getCurrent().inFlight).toBe(false);
            expect(openReplayFork).not.toHaveBeenCalled();
            const discarded = ExternalSessionOperationProgressV1Schema.parse({
                ...progress, revision: 2, status: 'discarded',
            });
            const nextProgress = { ...progress, operationId: 'next-materialize-operation' };
            answerRpc = (request, context) => {
                success(request, context);
                const retried = ExternalSessionMaterializeStartInputV1Schema.parse(request.params)
                    .request.idempotencyKey === first.request.idempotencyKey;
                return { ok: true, progress: retried ? discarded : nextProgress };
            };
            await pressContinue();
            expect(hook.getCurrent().inFlight).toBe(true);
            expect(requests).toHaveLength(3);
        } finally {
            vi.mocked(Modal.show).mockReset();
            await hook.unmount();
        }
    });
});
