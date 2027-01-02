import { createScopedWorkProofsV1 } from '@happier-dev/protocol/crypto/accountKeyProofV1';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { retainVerifiedExternalActionRequester } from '@/daemon/agentIsolation/verifiedExternalActionRequester';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BackendTargetRefV2Input } from '@happier-dev/protocol';
import { markRpcRequestDisposition } from '@happier-dev/sync-client';
import { socketRpcCodec, type SocketRpcContent } from '@happier-dev/sync-client/rpc/socketRpcCodec';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1 } from '@happier-dev/protocol/prompts/roles/roleOverrideRecordV1';
import { readFanoutStartError } from '@happier-dev/protocol/actions/executor/executionRuns';
import { projectExecutionRunChildChoiceV1, ExecutionRunStartFailureDetailsV1Schema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { ExecutionRunHostBridge } from '@/agent/runtime/bridges/executionRun/ExecutionRunHostBridge';
import type { ExecutionRunState } from '@/agent/runtime/bridges/executionRun/executionRunTypes';
import { createExecutionRunProviderRefusal, projectExecutionRunError } from '@/agent/runtime/bridges/executionRun/errors';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { createSessionClientExecutionRunService } from '@/api/session/client/executionRuns/createSessionClientExecutionRunService';

it('preserves attention selection through the Session client service used by bound MCP', async () => {
    const snapshot = { run: { runId: 'client-wait', callId: 'call', sidechainId: 'call', intent: 'delegate',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'read_only',
        retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response', startedAtMs: 1,
        status: 'running', attention: { kind: 'permission_required', requestIds: ['permission'] } } };
    callSessionRpc.mockResolvedValueOnce({ ok: true, status: 'running', disposition: 'needs_attention',
        result: { run: { ...snapshot.run, attention: { ...snapshot.run.attention, displayHint: 'tool' } } } });
    const service = createSessionClientExecutionRunService({ token: 'token', sessionId: 'session',
        serverUrl: 'https://home.example.test', getStoredContentCryptoContext: () => ({ mode: 'plain', ctx: null }) });
    const result = await service.wait?.({ runId: 'client-wait', condition: 'needs_attention' });
    expect(result).toMatchObject({ ok: true, disposition: 'needs_attention', result: snapshot });
    expect(result).toHaveProperty('result.run.attention', snapshot.run.attention);
});

const { callSessionRpc, listExecutionRunMarkers, readRawSessionHistoryRows } = vi.hoisted(() => ({
    callSessionRpc: vi.fn(),
    listExecutionRunMarkers: vi.fn(),
    readRawSessionHistoryRows: vi.fn(),
}));

vi.mock('@/session/transport/rpc/sessionRpc', () => ({
    callSessionRpc,
}));

vi.mock('@/daemon/executionRunRegistry', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/daemon/executionRunRegistry')>(),
    listExecutionRunMarkers,
    readExecutionRunMarker: async (runId: string) => {
        const markers = await listExecutionRunMarkers();
        return Array.isArray(markers) ? markers.find((marker) => marker?.runId === runId) ?? null : null;
    },
}));

vi.mock('./getSessionHistory', () => ({
    readRawSessionHistoryRows,
}));

import {
    getExecutionRun,
    cancelExecutionRunStream,
    ensureExecutionRun,
    ensureOrStartExecutionRun,
    executeExecutionRunAction,
    listExecutionRuns,
    normalizeExecutionRunRpcPayload,
    listRetainedAttachedExecutionRuns,
    readRetainedAttachedExecutionRun,
    sendExecutionRunMessage,
    startExecutionRun,
    startExecutionRunStream,
    stopExecutionRun,
    waitForExecutionRun,
} from './executionRuns';

function createRun(params: Readonly<{
    runId: string;
    status: 'running' | 'succeeded';
    startedAtMs: number;
}>) {
    return {
        runId: params.runId,
        callId: `${params.runId}-call`,
        sidechainId: `${params.runId}-sidechain`,
        intent: 'plan',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' as const },
        permissionMode: 'workspace_write',
        retentionPolicy: 'ephemeral' as const,
        runClass: 'bounded' as const,
        ioMode: 'request_response' as const,
        status: params.status,
        startedAtMs: params.startedAtMs,
        ...(params.status === 'succeeded' ? { finishedAtMs: params.startedAtMs + 1 } : {}),
    };
}

function createMarker(params: Readonly<{
    runId: string;
    status: 'running' | 'succeeded';
    startedAtMs: number;
    agentId?: 'claude' | 'opencode';
    backendTarget?: BackendTargetRefV2Input;
}>) {
    return {
        happySessionId: 'sess-1',
        runId: params.runId,
        callId: `${params.runId}-call`,
        sidechainId: `${params.runId}-sidechain`,
        intent: 'plan' as const,
        backendTarget: params.backendTarget ?? {
            kind: 'backend' as const,
            backendId: params.agentId ?? 'claude',
            sourceKind: 'built_in' as const,
        },
        permissionMode: 'workspace_write' as const,
        retentionPolicy: 'ephemeral' as const,
        runClass: 'bounded' as const,
        ioMode: 'request_response' as const,
        status: params.status,
        startedAtMs: params.startedAtMs,
        ...(params.status === 'succeeded' ? { finishedAtMs: params.startedAtMs + 1 } : {}),
    };
}

function createTranscriptRows(params: Readonly<{
    runId: string;
    callId?: string;
    status: 'running' | 'succeeded';
    startedAtMs: number;
}>) {
    const callId = params.callId ?? `${params.runId}-call`;
    return [
        {
            id: `${params.runId}-call-row`,
            createdAt: params.startedAtMs,
            // A Home stores an Agent's tool rows under the 'event' role.
            role: 'event',
            raw: {
                role: 'agent',
                content: {
                    type: 'acp',
                    agentId: 'claude',
                    data: {
                        type: 'tool-call',
                        callId,
                        name: 'SubAgentRun',
                        input: {
                            runId: params.runId,
                            callId,
                            sidechainId: callId,
                            intent: 'plan',
                            backendTarget: {
                                kind: 'backend',
                                backendId: 'claude',
                                sourceKind: 'built_in',
                            },
                            permissionMode: 'workspace_write',
                            retentionPolicy: 'ephemeral',
                            runClass: 'bounded',
                            ioMode: 'request_response',
                        },
                    },
                },
            },
        },
        {
            id: `${params.runId}-result-row`,
            createdAt: params.startedAtMs + 10,
            role: 'event',
            raw: {
                role: 'agent',
                content: {
                    type: 'acp',
                    agentId: 'claude',
                    data: {
                        type: 'tool-result',
                        callId,
                        output: {
                            _happier: {
                                canonicalToolName: 'SubAgentRun',
                            },
                            runId: params.runId,
                            callId,
                            sidechainId: callId,
                            backendTarget: {
                                kind: 'backend',
                                backendId: 'claude',
                                sourceKind: 'built_in',
                            },
                            intent: 'plan',
                            permissionMode: 'workspace_write',
                            retentionPolicy: 'ephemeral',
                            runClass: 'bounded',
                            ioMode: 'request_response',
                            status: params.status,
                            startedAtMs: params.startedAtMs,
                            ...(params.status === 'succeeded' ? { finishedAtMs: params.startedAtMs + 10 } : {}),
                        },
                    },
                },
            },
        },
    ];
}

describe('listExecutionRuns', () => {
    beforeEach(() => {
        callSessionRpc.mockReset();
        listExecutionRunMarkers.mockReset();
        readRawSessionHistoryRows.mockReset();
    });

    it('calls a plain Session RPC without encryption material', async () => {
        callSessionRpc.mockResolvedValueOnce({ runs: [] });
        listExecutionRunMarkers.mockResolvedValueOnce([]);

        await listExecutionRuns({
            token: 'token',
            sessionId: 'sess-1',
            mode: 'plain',
            ctx: null,
            request: {},
        });

        expect(callSessionRpc).toHaveBeenCalledWith(expect.objectContaining({
            mode: 'plain',
            ctx: null,
        }));
    });

    it('returns an invalid response error when a successful rpc list payload does not match the contract', async () => {
        callSessionRpc.mockResolvedValueOnce({
            runs: [{ runId: 'missing-required-fields' }],
        });
        listExecutionRunMarkers.mockResolvedValueOnce([]);

        const result = await listExecutionRuns({
            token: 'token',
            sessionId: 'sess-1',
            mode: 'e2ee',
            ctx: { encryptionKey: new Uint8Array([1, 2, 3, 4]), encryptionVariant: 'legacy' },
            request: {},
        });

        expect(result).toEqual({
            ok: false,
            code: 'execution_run_invalid_response',
            message: 'Invalid execution run list response',
        });
    });

    it('selects the same newest runs before limiting live and retained lists', async () => {
        const sessionId = 'sess-1';
        const bridge = new ExecutionRunHostBridge({ parentProvider: 'claude', cwd: '/', sendAcp: async () => {} });
        const liveRuns = Reflect.get(bridge, 'runs') as Map<string, ExecutionRunState>;
        const rows = [
            { runId: 'earlier', startedAtMs: 10, sessionId },
            { runId: 'later', startedAtMs: 20, sessionId },
            { runId: 'other-session', startedAtMs: 30, sessionId: 'sess-2' },
        ];
        for (const row of rows) {
            liveRuns.set(row.runId, {
                ...createRun({ ...row, status: 'succeeded' }), intent: 'plan',
                backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
                sessionId: row.sessionId, depth: 0, backendId: 'claude', instructions: 'Plan the work.',
            });
        }
        listExecutionRunMarkers.mockResolvedValue(rows.map(row => ({
            ...createMarker({ ...row, status: 'succeeded' }), happySessionId: row.sessionId,
        })));
        readRawSessionHistoryRows.mockResolvedValue([]);
        for (const limit of [1, 2]) {
            const request = { limit };
            callSessionRpc.mockImplementationOnce(async () => ({ runs: bridge.listPublicForRequest(request, sessionId, undefined, undefined, undefined)?.runs }));
            const options = { token: 'token', sessionId, mode: 'plain' as const, ctx: null, request };
            const expected = { ok: true, data: { runs: ['later', 'earlier'].slice(0, limit).map(runId => expect.objectContaining({ runId })) } };
            expect.soft(await listExecutionRuns(options)).toMatchObject(expected);
            expect.soft(await listExecutionRuns({ ...options, skipLiveRpc: true })).toMatchObject(expected);
        }
    });

    it('answers a live list from the Run owner alone, without reading local Run markers', async () => {
        // The Session runner owns the Session's Runs (live and retained) and
        // writes the markers itself; markers are the unavailable-owner fallback.
        callSessionRpc.mockResolvedValueOnce({
            runs: [
                createRun({ runId: 'run-primary-running', status: 'running', startedAtMs: 20 }),
            ],
        });
        listExecutionRunMarkers.mockResolvedValue([
            createMarker({ runId: 'run-marker-running', status: 'running', startedAtMs: 15 }),
        ]);

        const result = await listExecutionRuns({
            token: 'token',
            sessionId: 'sess-1',
            mode: 'e2ee',
            ctx: { encryptionKey: new Uint8Array([1, 2, 3, 4]), encryptionVariant: 'legacy' },
            request: { status: 'running', limit: 1 },
        });

        expect(listExecutionRunMarkers).toHaveBeenCalledTimes(0);
        expect(result).toEqual({
            ok: true,
            data: {
                runs: [createRun({ runId: 'run-primary-running', status: 'running', startedAtMs: 20 })],
            },
        });
    });

    it('reapplies backend filters when falling back to marker-backed runs after rpc unavailability', async () => {
        callSessionRpc.mockRejectedValueOnce(new Error('RPC method not available'));
        listExecutionRunMarkers.mockResolvedValueOnce([
            createMarker({ runId: 'run-marker-running', status: 'running', startedAtMs: 20, agentId: 'opencode' }),
            createMarker({ runId: 'run-marker-succeeded', status: 'succeeded', startedAtMs: 30 }),
        ]);

        const result = await listExecutionRuns({
            token: 'token',
            sessionId: 'sess-1',
            mode: 'e2ee',
            ctx: { encryptionKey: new Uint8Array([1, 2, 3, 4]), encryptionVariant: 'legacy' },
            request: { backendId: 'claude', limit: 1 },
        });

        expect(result).toEqual({
            ok: true,
            data: {
                runs: [createRun({ runId: 'run-marker-succeeded', status: 'succeeded', startedAtMs: 30 })],
            },
        });
    });

    it('lists and gets only Runs of the admitted requester from the local fallback', async () => {
        const registry = await vi.importActual<typeof import('@/daemon/executionRunRegistry')>('@/daemon/executionRunRegistry');
        const { retainExecutionRunState } = registry;
        const sessionId = 'sess-list-requester';
        const requester = (accountId: string) => ({ serverId: 'home', accountId, machineId: 'machine', installationId: 'installation' });
        await retainExecutionRunState({
            runId: 'run-list-retained', callId: 'call', sidechainId: 'side', sessionId, depth: 0, intent: 'agent', backendId: 'codex',
            backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, instructions: 'Work', permissionMode: 'read_only',
            retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response', status: 'succeeded', startedAtMs: 1, finishedAtMs: 2,
        }, undefined, requester('run-requester'));
        const backendTarget = readBackendTargetRefV2({ kind: 'backend', backendId: 'claude', sourceKind: 'built_in' });
        // Real stored markers: the published marker carries no attribution, so the scope must come from the store.
        await registry.writeExecutionRunMarker({ ...createMarker({ runId: 'run-list-marker', status: 'succeeded', startedAtMs: 3 }), backendTarget,
            pid: process.pid, updatedAtMs: 4, happySessionId: sessionId, requesterWorkAttributionV1: requester('run-requester') });
        await registry.writeExecutionRunMarker({ ...createMarker({ runId: 'run-list-unattributed', status: 'succeeded', startedAtMs: 4 }), backendTarget,
            pid: process.pid, updatedAtMs: 5, happySessionId: sessionId });
        // The Machine owner's own Run beside the requester's: a fallback to the installed Account would show it.
        await registry.writeExecutionRunMarker({ ...createMarker({ runId: 'run-list-owner', status: 'succeeded', startedAtMs: 5 }), backendTarget,
            pid: process.pid, updatedAtMs: 6, happySessionId: sessionId, requesterWorkAttributionV1: requester('machine-owner') });
        listExecutionRunMarkers.mockImplementation(registry.listExecutionRunMarkers);
        readRawSessionHistoryRows.mockResolvedValue([]);
        const list = async (requesterAccountId: string) => {
            callSessionRpc.mockRejectedValueOnce(new Error('RPC method not available'));
            const result = await listExecutionRuns({ token: 'token', sessionId, mode: 'plain', ctx: null, requesterAccountId, request: {} });
            return result.ok ? (result.data as { runs: { runId: string }[] }).runs.map(run => run.runId) : [];
        };

        const get = async (requesterAccountId: string, runId: string) => {
            callSessionRpc.mockRejectedValueOnce(new Error('RPC method not available'));
            const result = await getExecutionRun({ token: 'token', sessionId, mode: 'plain', ctx: null, requesterAccountId, request: { runId } });
            return result.ok ? (result.data as { run: { runId: string } }).run.runId : result.code;
        };

        expect(await list('other-requester')).toEqual([]);
        expect(await list('run-requester')).toEqual(['run-list-marker', 'run-list-retained']);
        expect(await list('machine-owner')).toEqual(['run-list-owner']);
        expect(await get('run-requester', 'run-list-owner')).not.toBe('run-list-owner');
        expect(await get('run-requester', 'run-list-marker')).toBe('run-list-marker');
        expect(await get('other-requester', 'run-list-marker')).not.toBe('run-list-marker');
        expect(await get('run-requester', 'run-list-unattributed')).not.toBe('run-list-unattributed');
    });

    it('returns the refused account to the Run starter through local Get and List', async () => {
        const { retainExecutionRunState } = await vi.importActual<typeof import('@/daemon/executionRunRegistry')>('@/daemon/executionRunRegistry');
        const sessionId = 'sess-local-key-refusal';
        const runId = 'run-local-key-refusal';
        const accountId = 'run-starter';
        const target = { kind: 'account' as const, account: {
            service: { pluginId: 'fixture.provider', localId: 'api-key' }, accountId: 'private-provider-account',
        } };
        const error = projectExecutionRunError(createExecutionRunProviderRefusal(
            createProviderErrorV1('provider_endpoint_unauthorized', { connectedAccountTarget: target }),
        ));
        await retainExecutionRunState({
            runId, callId: 'call', sidechainId: 'side', sessionId, depth: 0, intent: 'delegate', backendId: 'codex',
            backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, instructions: 'Work', permissionMode: 'read_only',
            retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response', status: 'failed',
            startedAtMs: 1, finishedAtMs: 2, error,
        }, undefined, { serverId: 'home', accountId, machineId: 'machine', installationId: 'installation' });
        listExecutionRunMarkers.mockResolvedValue([]);
        readRawSessionHistoryRows.mockResolvedValue([]);
        const local = (sub: string) => ({
            token: `e30.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.fixture`, sessionId,
            mode: 'plain' as const, ctx: null,
        });
        const failure = { code: 'provider_endpoint_unauthorized', providerError: { connectedAccountTarget: target } };
        callSessionRpc.mockRejectedValueOnce(new Error('RPC method not available'));
        const get = await getExecutionRun({ ...local(accountId), request: { runId } });
        callSessionRpc.mockRejectedValueOnce(new Error('RPC method not available'));
        const list = await listExecutionRuns({ ...local(accountId), request: {} });
        expect(get).toMatchObject({ ok: true, data: { run: { runId, error: failure } } });
        expect(list).toMatchObject({ ok: true, data: { runs: [{ runId, error: failure }] } });
        callSessionRpc.mockRejectedValueOnce(new Error('RPC method not available'));
        const other = await getExecutionRun({ ...local('another-account'), request: { runId } });
        expect(other).toMatchObject({ ok: true, data: { run: { runId, error: { code: failure.code } } } });
        expect(JSON.stringify(other)).not.toContain(target.account.accountId);
    });

    it('gives the same result for a finished Run after its Session stopped, as far as the caller asks for it', async () => {
        const { retainExecutionRunState } = await vi.importActual<typeof import('@/daemon/executionRunRegistry')>('@/daemon/executionRunRegistry');
        const sessionId = 'sess-stopped-parent';
        const structuredMeta = { kind: 'delegate_output.v1', payload: { summary: 'Release notes tidied.' } };
        await retainExecutionRunState({
            runId: 'run-stopped-parent', callId: 'call', sidechainId: 'side', sessionId, depth: 0, intent: 'delegate', backendId: 'codex',
            backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, instructions: 'Work', permissionMode: 'read_only',
            retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response', status: 'succeeded', startedAtMs: 1, finishedAtMs: 2,
            latestToolResult: { summary: 'Release notes tidied.' }, structuredMeta,
        }, undefined, { serverId: 'home', accountId: 'run-requester', machineId: 'machine', installationId: 'installation' });
        listExecutionRunMarkers.mockResolvedValue([]);
        readRawSessionHistoryRows.mockResolvedValue([]);
        const get = async (requesterAccountId: string, flags: Record<string, unknown>) => {
            callSessionRpc.mockRejectedValueOnce(new Error('RPC method not available'));
            return await getExecutionRun({ token: 'token', sessionId, mode: 'plain', ctx: null, requesterAccountId,
                request: { runId: 'run-stopped-parent', ...flags } });
        };
        const run = expect.objectContaining({ runId: 'run-stopped-parent', status: 'succeeded' });
        const latestToolResult = { summary: 'Release notes tidied.' };

        expect(await get('run-requester', {})).toEqual({ ok: true, data: { run, latestToolResult } });
        expect(await get('run-requester', { includeStructured: true })).toEqual({ ok: true, data: { run, latestToolResult, structuredMeta } });
        expect(await get('run-requester', { includeLatestToolResult: false })).toEqual({ ok: true, data: { run } });
        expect(await get('machine-owner', { includeStructured: true })).toMatchObject({ ok: false });
        // The signed read of the same record on its computer answers alike.
        expect(await readRetainedAttachedExecutionRun({ sessionId, requesterAccountId: 'run-requester',
            request: { runId: 'run-stopped-parent', includeStructured: true } })).toEqual({ ok: true, data: { run, latestToolResult, structuredMeta } });
    });

    it("returns a recoverable Run's receipt only to its admitted requester after the Session stops", async () => {
        const { retainExecutionRunState } = await vi.importActual<typeof import('@/daemon/executionRunRegistry')>('@/daemon/executionRunRegistry');
        const sessionId = 'sess-kept-receipt';
        const runId = 'run-kept-receipt';
        const backendTarget = readBackendTargetRefV2({ kind: 'builtInAgent', agentId: 'codex' });
        const receipt = Buffer.from('retained-choices').toString('base64');
        await retainExecutionRunState({
            runId, callId: 'call', sidechainId: 'side', sessionId, depth: 0, intent: 'agent', backendId: 'codex',
            backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, instructions: 'Work', permissionMode: 'read_only',
            retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming', status: 'cancelled', startedAtMs: 1, finishedAtMs: 2,
            resumeHandle: { kind: 'provider_session.v1', backendTarget, providerSessionId: 'kept-provider-session' },
            launch: { cwd: '/workspace', startEnvironment: { receipt, names: ['PRESET_CHOICE'] } },
        }, undefined, { serverId: 'home', accountId: 'run-requester', machineId: 'machine', installationId: 'installation' });
        const get = (requesterAccountId: string, id: string, session = sessionId) => readRetainedAttachedExecutionRun({
            sessionId: session, requesterAccountId, request: { runId: id },
        });
        expect(await get('other-requester', runId)).toEqual(await get('other-requester', 'absent'));
        expect(await get('run-requester', runId, 'other-session')).toEqual(await get('run-requester', 'absent'));
        expect(await get('run-requester', runId)).toMatchObject({
            ok: true, data: { run: { runId, lifecycle: { state: 'recoverable' } }, startEnvironmentReceipt: receipt },
        });
    });

    it('opens a stopped Session’s encrypted Run with its own sign-in', async () => {
        const { retainExecutionRunState } = await vi.importActual<typeof import('@/daemon/executionRunRegistry')>('@/daemon/executionRunRegistry');
        const sessionId = 'sess-encrypted-retained';
        const runId = 'encrypted-retained';
        const guestWorkKey = new Uint8Array(32).fill(22);
        const requester = { serverId: 'home', accountId: 'guest', machineId: 'machine', installationId: 'installation' };
        const target = { kind: 'machine', machineId: requester.machineId } as const;
        const deps = createCliActionDeps({ token: 'token', sessionId: 'cli-global', mode: 'plain', ctx: null });

        for (const id of [runId, 'older-run']) {
            await retainExecutionRunState({
                runId: id, callId: 'call', sidechainId: 'side', sessionId, depth: 0, intent: 'agent', backendId: 'codex',
                backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, instructions: 'Work', permissionMode: 'read_only',
                retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming', status: 'succeeded',
                startedAtMs: 1, finishedAtMs: 2,
                ...(id === runId ? { guestWorkKey: Buffer.from(guestWorkKey).toString('base64') } : {}),
            }, undefined, requester);
        }
        const options = (
            actionId: 'execution.run.get' | 'execution.run.list' | 'execution.run.wait',
            key?: Uint8Array,
            accountEncryptionMode: 'e2ee' | 'plain' = 'e2ee',
        ) => {
            const request = { requestId: actionId };
            const isCurrent = async () => true;
            const authorization = retainVerifiedExternalActionRequester({
                authorization: ExternalActionExecutionAuthorizationV1Schema.parse({
                    v: 1, token: 'verified-run-read', binding: {
                        ...request, accountId: requester.accountId, custodianAccountId: 'owner', admittedMachineRole: 'use',
                        authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode,
                        serverIdentityId: requester.serverId, machineId: requester.machineId, installationId: requester.installationId,
                        actionId, requestEnvelopeDigest: 'a'.repeat(43), target,
                    },
                }),
                isCurrent, ...(key ? { scopedWorkProof: { request, proofs: createScopedWorkProofsV1(request, [key]) } } : {}),
            });
            const runtimeAccountContext: RpcActionExecutorContext = {
                surface: 'cli', externalActionTarget: target, externalActionExecutionAuthorization: authorization,
                verifiedExternalActionRequester: { authorization, isCurrent },
            };
            return { runtimeAccountContext };
        };
        const needsSignIn = { ok: false, code: 'account_key_proof_required', message: "This Run needs your own sign-in." };
        for (const key of [undefined, new Uint8Array(32).fill(17), guestWorkKey]) {
            const get = await deps.executionRunGet!(sessionId, { runId }, options('execution.run.get', key));
            const list = await deps.executionRunList!(sessionId, {}, options('execution.run.list', key));
            const wait = await deps.executionRunWait!(sessionId, { runId, condition: 'terminal' }, options('execution.run.wait', key));
            if (key === guestWorkKey) {
                expect.soft(get).toMatchObject({ ok: true, data: { run: { runId } } });
                expect.soft(list).toMatchObject({ ok: true, data: { runs: [expect.objectContaining({ runId })] } });
                expect.soft(wait).toMatchObject({ ok: true, result: { run: { runId } } });
            } else {
                expect.soft(get).toMatchObject(needsSignIn);
                expect.soft(list).toMatchObject({ ok: true, data: { runs: [] } });
                expect.soft(wait).toMatchObject(needsSignIn);
            }
        }
        expect(await deps.executionRunGet!(sessionId, { runId: 'older-run' }, options('execution.run.get', guestWorkKey)))
            .toMatchObject(needsSignIn);
        expect.soft(await deps.executionRunGet!(sessionId, { runId }, options('execution.run.get', undefined, 'plain')))
            .toMatchObject(needsSignIn);
        expect.soft(await deps.executionRunWait!(sessionId, { runId, condition: 'terminal' }, options('execution.run.wait', undefined, 'plain')))
            .toMatchObject(needsSignIn);
        expect.soft(await deps.executionRunList!(sessionId, {}, options('execution.run.list', undefined, 'plain')))
            .toMatchObject({ ok: true, data: { runs: [expect.objectContaining({ runId: 'older-run' })], runsOmittedForProof: 1 } });
        expect(await deps.executionRunGet!(sessionId, { runId }, options('execution.run.get', guestWorkKey, 'plain')))
            .toMatchObject({ ok: true, data: { run: { runId } } });
    });

    it("reads a guest's idle Run and kept choices only after its Session host is gone", async () => {
        const { retainExecutionRunState } = await vi.importActual<typeof import('@/daemon/executionRunRegistry')>('@/daemon/executionRunRegistry');
        const sessionId = 'sess-idle-after-restart';
        const runId = 'run-idle-after-restart';
        const backendTarget = readBackendTargetRefV2({ kind: 'builtInAgent', agentId: 'codex' });
        const receipt = Buffer.from('guest-kept-choices').toString('base64');
        const last = { turnId: 'first-turn', inputIds: ['first-input'], state: 'completed' } as const;
        const latestToolResult = { summary: 'The first reply' };
        await retainExecutionRunState({
            runId, callId: 'call', sidechainId: 'side', sessionId, depth: 0, intent: 'agent', backendId: 'codex',
            backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, instructions: 'Work', permissionMode: 'read_only',
            retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming', status: 'running', startedAtMs: 1,
            turnInFlight: false, inputTurns: { occurrenceId: 'first-host', last: { ...last, inputIds: [...last.inputIds] } },
            latestToolResult, resumeHandle: { kind: 'provider_session.v1', backendTarget, providerSessionId: 'guest-provider-session' },
            launch: { cwd: '/workspace', startEnvironment: { receipt, names: ['PRESET_CHOICE'] } },
        }, undefined, { serverId: 'home', accountId: 'guest', machineId: 'machine', installationId: 'installation' });
        const get = (requesterAccountId: string) => readRetainedAttachedExecutionRun({
            sessionId, requesterAccountId, request: { runId },
        });
        const list = (requesterAccountId: string) => listRetainedAttachedExecutionRuns({ sessionId, requesterAccountId, request: {} });
        expect(await get('guest')).toMatchObject({ ok: false, code: 'execution_run_target_unavailable' });
        expect(await list('guest')).toEqual({ ok: true, data: { runs: [] } });
        const kill = process.kill.bind(process);
        const probe = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
            if (pid === process.pid && signal === 0) throw Object.assign(new Error('Host exited'), { code: 'ESRCH' });
            return kill(pid, signal);
        });
        try {
            expect(await get('machine-owner')).toMatchObject({ ok: false, code: 'execution_run_not_found' });
            expect(await list('machine-owner')).toEqual({ ok: true, data: { runs: [] } });
            const run = { runId, status: 'running', lifecycle: { state: 'recoverable' }, turnInFlight: false };
            expect.soft(await get('guest')).toMatchObject({
                ok: true, data: { run, latestToolResult, startEnvironmentReceipt: receipt },
            });
            expect.soft(await list('guest')).toMatchObject({ ok: true, data: { runs: [run] } });
        } finally {
            probe.mockRestore();
        }
    });

    it("keeps another person's follow-up out of a guest's Review after the Session stopped", async () => {
        const { retainExecutionRunState } = await vi.importActual<typeof import('@/daemon/executionRunRegistry')>('@/daemon/executionRunRegistry');
        const sessionId = 'sess-review-requesters';
        const runRef = { runId: 'run-review', callId: 'call-review', backendId: 'codex' };
        const finding = (id: string, title: string) => ({ id, title, severity: 'high', category: 'correctness', summary: title });
        const question = (status: string) => ({ id: 'policy', text: 'Which policy applies?', status });
        const retain = async (accountId: string, runId: string, finishedAtMs: number, structuredMeta: { kind: string; payload: unknown }) =>
            await retainExecutionRunState({
                ...runRef, runId, callId: `call-${runId.slice('run-'.length)}`, sidechainId: runId, sessionId, depth: 0, intent: 'review',
                backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, instructions: 'Review', permissionMode: 'read_only',
                retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response', status: 'succeeded', startedAtMs: 1, finishedAtMs,
                structuredMeta,
            }, undefined, { serverId: 'home', accountId, machineId: 'machine', installationId: 'installation' });
        const followUp = (threadId: string, updatedFindings: unknown[], extra: Record<string, unknown> = {}) => ({ kind: 'review_follow_up.v1',
            payload: { parentRunRef: runRef, threadId, requestMarkdown: 'Look again', answerMarkdown: 'Done', generatedAtMs: 3, updatedFindings, ...extra } });
        await retain('guest', 'run-review', 2, { kind: 'review_findings.v2', payload: { runRef, summary: 'Review', overviewMarkdown: 'Two findings',
            findings: [finding('first', 'First'), finding('second', 'Second')], questions: [question('open')], assumptions: [], generatedAtMs: 2 } });
        await retain('guest', 'run-own-follow-up', 3, followUp('own', [finding('first', 'First, settled')]));
        await retain('someone-else', 'run-other-follow-up', 4, followUp('other',
            [finding('second', 'Second, settled'), finding('private', 'Only for the other person')],
            { replyToQuestionId: 'policy', questions: [question('answered')] }));
        listExecutionRunMarkers.mockResolvedValue([]);
        readRawSessionHistoryRows.mockResolvedValue([]);
        callSessionRpc.mockRejectedValueOnce(new Error('RPC method not available'));
        const request = { runId: 'run-review', includeStructured: true };
        const effective = { reviewFindings: { questions: [{ id: 'policy', status: 'open' }],
            findings: [{ id: 'first', title: 'First, settled' }, { id: 'second', title: 'Second' }] } };

        expect(await getExecutionRun({ token: 'token', sessionId, mode: 'plain', ctx: null, requesterAccountId: 'guest', request }))
            .toMatchObject({ ok: true, data: effective });
        expect(await readRetainedAttachedExecutionRun({ sessionId, requesterAccountId: 'guest', request }))
            .toMatchObject({ ok: true, data: effective });
    });

    it('gives the conversation’s Runs only to the computer’s own Account, because its rows name no requester', async () => {
        const token = `x.${Buffer.from(JSON.stringify({ sub: 'installed' })).toString('base64url')}.x`;
        listExecutionRunMarkers.mockResolvedValue([]);
        readRawSessionHistoryRows.mockResolvedValue(createTranscriptRows({ runId: 'run-of-agent', status: 'succeeded', startedAtMs: 10 }));
        const read = { token, sessionId: 'sess-conversation', mode: 'plain', ctx: null } as const;
        const list = async (requesterAccountId: string) => {
            const result = await listExecutionRuns({ ...read, requesterAccountId, request: {}, skipLiveRpc: true });
            return result.ok ? (result.data as { runs: { runId: string }[] }).runs.map(run => run.runId) : result.code;
        };
        const get = async (requesterAccountId: string) => {
            callSessionRpc.mockRejectedValueOnce(new Error('RPC method not available'));
            return (await getExecutionRun({ ...read, requesterAccountId, request: { runId: 'run-of-agent' } })).ok;
        };

        expect(await list('installed')).toEqual(['run-of-agent']);
        expect(await list('other-requester')).toBe('execution_run_target_unavailable');
        expect(await get('installed')).toBe(true);
        expect(await get('other-requester')).toBe(false);
    });

    it('does not invent public execution-run policy for a partial historical marker', async () => {
        callSessionRpc.mockRejectedValueOnce(new Error('RPC method not available'));
        listExecutionRunMarkers.mockResolvedValueOnce([
            {
                ...createMarker({ runId: 'run-marker-partial', status: 'running', startedAtMs: 20 }),
                permissionMode: undefined,
            },
        ]);
        readRawSessionHistoryRows.mockResolvedValueOnce([]);

        const result = await listExecutionRuns({
            token: 'token',
            sessionId: 'sess-1',
            mode: 'e2ee',
            ctx: { encryptionKey: new Uint8Array([1, 2, 3, 4]), encryptionVariant: 'legacy' },
            request: {},
        });

        // The partial marker is not projected (no invented policy), and with the
        // live RPC unavailable the list owner fails closed instead of claiming
        // there are no runs.
        expect(result).toEqual({
            ok: false,
            code: 'execution_run_target_unavailable',
            message: 'RPC method not available',
        });
    });

    it('matches canonical V2 configured ACP marker-backed runs when filtering by the legacy customAcp backend id', async () => {
        callSessionRpc.mockRejectedValueOnce(new Error('RPC method not available'));
        listExecutionRunMarkers.mockResolvedValueOnce([
            createMarker({
                runId: 'run-marker-configured',
                status: 'running',
                startedAtMs: 20,
                backendTarget: {
                    kind: 'backend',
                    backendId: 'review-bot',
                    configuredBackendId: 'review-bot',
                    sourceKind: 'configured',
                },
            }),
            createMarker({ runId: 'run-marker-built-in', status: 'succeeded', startedAtMs: 30 }),
        ]);

        const result = await listExecutionRuns({
            token: 'token',
            sessionId: 'sess-1',
            mode: 'e2ee',
            ctx: { encryptionKey: new Uint8Array([1, 2, 3, 4]), encryptionVariant: 'legacy' },
            request: { backendId: 'customAcp', limit: 1 },
        });

        expect(result).toEqual({
            ok: true,
            data: {
                runs: [
                    {
                        runId: 'run-marker-configured',
                        callId: 'run-marker-configured-call',
                        sidechainId: 'run-marker-configured-sidechain',
                        intent: 'plan',
                        backendTarget: { kind: 'configuredAcpBackend', backendId: 'review-bot' },
                        permissionMode: 'workspace_write',
                        retentionPolicy: 'ephemeral',
                        runClass: 'bounded',
                        ioMode: 'request_response',
                        status: 'running',
                        startedAtMs: 20,
                    },
                ],
            },
        });
    });

    it('drops marker-backed runs that still encode backendTarget as builtIn customAcp', async () => {
        callSessionRpc.mockRejectedValueOnce(new Error('RPC method not available'));
        listExecutionRunMarkers.mockResolvedValueOnce([
            createMarker({
                runId: 'run-marker-legacy-custom-acp',
                status: 'running',
                startedAtMs: 20,
                backendTarget: {
                    kind: 'backend',
                    backendId: 'customAcp',
                    sourceKind: 'built_in',
                },
            }),
        ]);
        readRawSessionHistoryRows.mockResolvedValueOnce([]);

        const result = await listExecutionRuns({
            token: 'token',
            sessionId: 'sess-1',
            mode: 'e2ee',
            ctx: { encryptionKey: new Uint8Array([1, 2, 3, 4]), encryptionVariant: 'legacy' },
            request: {},
        });

        // The predecessor builtIn customAcp shape is not projected, and with the
        // live RPC unavailable the list owner fails closed instead of claiming
        // there are no runs.
        expect(result).toEqual({
            ok: false,
            code: 'execution_run_target_unavailable',
            message: 'RPC method not available',
        });
    });

    it('keeps legacy marker-backed built-in agent targets for deployed marker compatibility', async () => {
        callSessionRpc.mockRejectedValueOnce(new Error('RPC method not available'));
        listExecutionRunMarkers.mockResolvedValueOnce([
            createMarker({
                runId: 'run-marker-legacy-built-in-agent',
                status: 'running',
                startedAtMs: 20,
                backendTarget: { kind: 'builtInAgent', agentId: 'opencode' },
            }),
        ]);
        readRawSessionHistoryRows.mockResolvedValueOnce([]);

        const result = await getExecutionRun({
            token: 'token',
            sessionId: 'sess-1',
            mode: 'e2ee',
            ctx: { encryptionKey: new Uint8Array([1, 2, 3, 4]), encryptionVariant: 'legacy' },
            request: { runId: 'run-marker-legacy-built-in-agent' },
        });

        expect(result).toEqual({
            ok: true,
            data: {
                run: expect.objectContaining({
                    runId: 'run-marker-legacy-built-in-agent',
                    backendTarget: { kind: 'builtInAgent', agentId: 'opencode' },
                    status: 'running',
                }),
            },
        });
    });

    it('matches canonical V2 configured ACP marker-backed runs when filtering by the concrete configured backend id', async () => {
        callSessionRpc.mockRejectedValueOnce(new Error('RPC method not available'));
        listExecutionRunMarkers.mockResolvedValueOnce([
            createMarker({
                runId: 'run-marker-configured',
                status: 'running',
                startedAtMs: 20,
                backendTarget: {
                    kind: 'backend',
                    backendId: 'review-bot',
                    configuredBackendId: 'review-bot',
                    sourceKind: 'configured',
                },
            }),
            createMarker({ runId: 'run-marker-built-in', status: 'succeeded', startedAtMs: 30 }),
        ]);

        const result = await listExecutionRuns({
            token: 'token',
            sessionId: 'sess-1',
            mode: 'e2ee',
            ctx: { encryptionKey: new Uint8Array([1, 2, 3, 4]), encryptionVariant: 'legacy' },
            request: { backendId: 'review-bot', limit: 1 },
        });

        expect(result).toEqual({
            ok: true,
            data: {
                runs: [
                    {
                        runId: 'run-marker-configured',
                        callId: 'run-marker-configured-call',
                        sidechainId: 'run-marker-configured-sidechain',
                        intent: 'plan',
                        backendTarget: { kind: 'configuredAcpBackend', backendId: 'review-bot' },
                        permissionMode: 'workspace_write',
                        retentionPolicy: 'ephemeral',
                        runClass: 'bounded',
                        ioMode: 'request_response',
                        status: 'running',
                        startedAtMs: 20,
                    },
                ],
            },
        });
    });

    it('does not match a configured ACP backend id that collides with a built-in provider id', async () => {
        callSessionRpc.mockRejectedValueOnce(new Error('RPC method not available'));
        listExecutionRunMarkers.mockResolvedValueOnce([
            createMarker({
                runId: 'run-marker-configured-codex',
                status: 'running',
                startedAtMs: 20,
                backendTarget: {
                    kind: 'backend',
                    backendId: 'codex',
                    configuredBackendId: 'codex',
                    sourceKind: 'configured',
                },
            }),
            createMarker({
                runId: 'run-marker-built-in-codex',
                status: 'succeeded',
                startedAtMs: 30,
                backendTarget: {
                    kind: 'backend',
                    backendId: 'codex',
                    sourceKind: 'built_in',
                },
            }),
        ]);

        const result = await listExecutionRuns({
            token: 'token',
            sessionId: 'sess-1',
            mode: 'e2ee',
            ctx: { encryptionKey: new Uint8Array([1, 2, 3, 4]), encryptionVariant: 'legacy' },
            request: { backendId: 'codex' },
        });

        expect(result).toEqual({
            ok: true,
            data: {
                runs: [
                    expect.objectContaining({
                        runId: 'run-marker-built-in-codex',
                        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
                    }),
                ],
            },
        });
    });

    it('falls back to transcript-backed execution runs when rpc is unavailable and no markers remain', async () => {
        callSessionRpc.mockRejectedValueOnce(new Error('RPC method not available'));
        listExecutionRunMarkers.mockResolvedValueOnce([]);
        readRawSessionHistoryRows.mockResolvedValueOnce(createTranscriptRows({
            runId: 'run_hist_1',
            callId: 'call_hist_1',
            status: 'succeeded',
            startedAtMs: 10,
        }));

        const result = await listExecutionRuns({
            token: 'token',
            sessionId: 'sess-1',
            mode: 'e2ee',
            ctx: { encryptionKey: new Uint8Array([1, 2, 3, 4]), encryptionVariant: 'legacy' },
            request: { status: 'succeeded' },
        });

        expect(result).toEqual({
            ok: true,
            data: {
                runs: [
                    {
                        runId: 'run_hist_1',
                        callId: 'call_hist_1',
                        sidechainId: 'call_hist_1',
                        intent: 'plan',
                        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
                        permissionMode: 'workspace_write',
                        retentionPolicy: 'ephemeral',
                        runClass: 'bounded',
                        ioMode: 'request_response',
                        status: 'succeeded',
                        startedAtMs: 10,
                        finishedAtMs: 20,
                    },
                ],
            },
        });
    });

    it.each(['skipped', 'refused', 'thrown'] as const)('returns an empty list when recovered Runs miss the filter and live RPC is %s', async (rpc) => {
        if (rpc === 'refused') callSessionRpc.mockResolvedValueOnce({
            ok: false, errorCode: 'execution_run_target_unavailable', error: 'Session runner unavailable',
        });
        if (rpc === 'thrown') callSessionRpc.mockRejectedValueOnce(new Error('RPC method not available'));
        listExecutionRunMarkers.mockResolvedValueOnce([]);
        readRawSessionHistoryRows.mockResolvedValueOnce(createTranscriptRows({
            runId: 'run_hist_1', callId: 'call_hist_1', status: 'succeeded', startedAtMs: 10,
        }));

        await expect(listExecutionRuns({
            token: 'token',
            sessionId: 'sess-1',
            mode: 'e2ee',
            ctx: { encryptionKey: new Uint8Array([1, 2, 3, 4]), encryptionVariant: 'legacy' },
            request: { status: 'running' },
            skipLiveRpc: rpc === 'skipped',
        })).resolves.toEqual({ ok: true, data: { runs: [] } });
    });

    it('reports target unavailable when the rpc method is unavailable and bounded recovery finds no runs', async () => {
        callSessionRpc.mockRejectedValueOnce(new Error('RPC method not available'));
        listExecutionRunMarkers.mockResolvedValueOnce([]);
        readRawSessionHistoryRows.mockResolvedValueOnce([]);

        const result = await listExecutionRuns({
            token: 'token',
            sessionId: 'sess-1',
            mode: 'e2ee',
            ctx: { encryptionKey: new Uint8Array([1, 2, 3, 4]), encryptionVariant: 'legacy' },
            request: {},
        });

        expect(result).toEqual({
            ok: false,
            code: 'execution_run_target_unavailable',
            message: 'RPC method not available',
        });
    });

    it('uses durable fallback directly when live session rpc is skipped for inactive sessions', async () => {
        listExecutionRunMarkers.mockResolvedValueOnce([]);
        readRawSessionHistoryRows.mockResolvedValueOnce(createTranscriptRows({
            runId: 'run_inactive_hist',
            callId: 'call_inactive_hist',
            status: 'succeeded',
            startedAtMs: 10,
        }));

        const result = await listExecutionRuns({
            token: 'token',
            sessionId: 'sess-1',
            mode: 'e2ee',
            ctx: { encryptionKey: new Uint8Array([1, 2, 3, 4]), encryptionVariant: 'legacy' },
            request: {},
            skipLiveRpc: true,
        });

        expect(result).toEqual({
            ok: true,
            data: {
                runs: [
                    {
                        runId: 'run_inactive_hist',
                        callId: 'call_inactive_hist',
                        sidechainId: 'call_inactive_hist',
                        intent: 'plan',
                        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
                        permissionMode: 'workspace_write',
                        retentionPolicy: 'ephemeral',
                        runClass: 'bounded',
                        ioMode: 'request_response',
                        status: 'succeeded',
                        startedAtMs: 10,
                        finishedAtMs: 20,
                    },
                ],
            },
        });
        expect(callSessionRpc).not.toHaveBeenCalled();
    });

    it('merges marker-backed and transcript-backed runs during app-level fallback instead of hiding transcript history', async () => {
        callSessionRpc.mockResolvedValueOnce({
            ok: false,
            errorCode: 'execution_run_not_found',
            error: 'Not found',
        });
        listExecutionRunMarkers.mockResolvedValueOnce([
            createMarker({ runId: 'run-marker-running', status: 'running', startedAtMs: 20 }),
        ]);
        readRawSessionHistoryRows.mockResolvedValueOnce(createTranscriptRows({
            runId: 'run-transcript-succeeded',
            callId: 'call_hist_merged',
            status: 'succeeded',
            startedAtMs: 10,
        }));

        const result = await listExecutionRuns({
            token: 'token',
            sessionId: 'sess-1',
            mode: 'e2ee',
            ctx: { encryptionKey: new Uint8Array([1, 2, 3, 4]), encryptionVariant: 'legacy' },
            request: {},
        });

        expect(result).toEqual({
            ok: true,
            data: {
                runs: [
                    createRun({ runId: 'run-marker-running', status: 'running', startedAtMs: 20 }),
                    {
                        runId: 'run-transcript-succeeded',
                        callId: 'call_hist_merged',
                        sidechainId: 'call_hist_merged',
                        intent: 'plan',
                        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
                        permissionMode: 'workspace_write',
                        retentionPolicy: 'ephemeral',
                        runClass: 'bounded',
                        ioMode: 'request_response',
                        status: 'succeeded',
                        startedAtMs: 10,
                        finishedAtMs: 20,
                    },
                ],
            },
        });
    });

    it('merges marker-backed and transcript-backed runs during transport fallback instead of hiding transcript history', async () => {
        callSessionRpc.mockRejectedValueOnce(new Error('RPC method not available'));
        listExecutionRunMarkers.mockResolvedValueOnce([
            createMarker({ runId: 'run-marker-running', status: 'running', startedAtMs: 20 }),
        ]);
        readRawSessionHistoryRows.mockResolvedValueOnce(createTranscriptRows({
            runId: 'run-transcript-succeeded',
            callId: 'call_hist_transport',
            status: 'succeeded',
            startedAtMs: 10,
        }));

        const result = await listExecutionRuns({
            token: 'token',
            sessionId: 'sess-1',
            mode: 'e2ee',
            ctx: { encryptionKey: new Uint8Array([1, 2, 3, 4]), encryptionVariant: 'legacy' },
            request: {},
        });

        expect(result).toEqual({
            ok: true,
            data: {
                runs: [
                    createRun({ runId: 'run-marker-running', status: 'running', startedAtMs: 20 }),
                    {
                        runId: 'run-transcript-succeeded',
                        callId: 'call_hist_transport',
                        sidechainId: 'call_hist_transport',
                        intent: 'plan',
                        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
                        permissionMode: 'workspace_write',
                        retentionPolicy: 'ephemeral',
                        runClass: 'bounded',
                        ioMode: 'request_response',
                        status: 'succeeded',
                        startedAtMs: 10,
                        finishedAtMs: 20,
                    },
                ],
            },
        });
    });

    it('preserves canonical startedAt ordering when transcript fallback rows arrive out of order', async () => {
        callSessionRpc.mockRejectedValueOnce(new Error('RPC method not available'));
        listExecutionRunMarkers.mockResolvedValueOnce([]);
        readRawSessionHistoryRows.mockResolvedValueOnce([
            {
                id: '2',
                createdAt: 20,
                role: 'agent',
                raw: {
                    role: 'agent',
                    content: {
                        type: 'acp',
                        agentId: 'claude',
                        data: {
                            type: 'tool-result',
                            callId: 'call_hist_2',
                            output: {
                                _happier: {
                                    canonicalToolName: 'SubAgentRun',
                                },
                                runId: 'run_hist_2',
                                callId: 'call_hist_2',
                                sidechainId: 'call_hist_2',
                                backendTarget: {
                                    kind: 'backend',
                                    backendId: 'claude',
                                    sourceKind: 'built_in',
                                },
                                intent: 'plan',
                                permissionMode: 'workspace_write',
                                retentionPolicy: 'ephemeral',
                                runClass: 'bounded',
                                ioMode: 'request_response',
                                status: 'succeeded',
                                startedAtMs: 10,
                                finishedAtMs: 20,
                            },
                        },
                    },
                },
            },
            {
                id: '1',
                createdAt: 10,
                role: 'agent',
                raw: {
                    role: 'agent',
                    content: {
                        type: 'acp',
                        agentId: 'claude',
                        data: {
                            type: 'tool-call',
                            callId: 'call_hist_2',
                            name: 'SubAgentRun',
                            input: {
                                runId: 'run_hist_2',
                                callId: 'call_hist_2',
                                sidechainId: 'call_hist_2',
                                intent: 'plan',
                                backendTarget: {
                                    kind: 'backend',
                                    backendId: 'claude',
                                    sourceKind: 'built_in',
                                },
                                permissionMode: 'workspace_write',
                                retentionPolicy: 'ephemeral',
                                runClass: 'bounded',
                                ioMode: 'request_response',
                            },
                        },
                    },
                },
            },
        ]);

        const result = await listExecutionRuns({
            token: 'token',
            sessionId: 'sess-1',
            mode: 'e2ee',
            ctx: { encryptionKey: new Uint8Array([1, 2, 3, 4]), encryptionVariant: 'legacy' },
            request: { status: 'succeeded' },
        });

        expect(result).toEqual({
            ok: true,
            data: {
                runs: [
                    {
                        runId: 'run_hist_2',
                        callId: 'call_hist_2',
                        sidechainId: 'call_hist_2',
                        intent: 'plan',
                        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
                        permissionMode: 'workspace_write',
                        retentionPolicy: 'ephemeral',
                        runClass: 'bounded',
                        ioMode: 'request_response',
                        status: 'succeeded',
                        startedAtMs: 10,
                        finishedAtMs: 20,
                    },
                ],
            },
        });
    });

    it('preserves the original rpc app-level list error when transcript fallback lookup fails', async () => {
        callSessionRpc.mockResolvedValueOnce({
            ok: false,
            errorCode: 'execution_run_not_found',
            error: 'Not found',
        });
        listExecutionRunMarkers.mockResolvedValueOnce([]);
        readRawSessionHistoryRows.mockRejectedValueOnce(new Error('transcript fetch failed'));

        const result = await listExecutionRuns({
            token: 'token',
            sessionId: 'sess-1',
            mode: 'e2ee',
            ctx: { encryptionKey: new Uint8Array([1, 2, 3, 4]), encryptionVariant: 'legacy' },
            request: {},
        });

        expect(result).toEqual({
            ok: false,
            code: 'execution_run_not_found',
            message: 'Not found',
        });
    });

    it('reports target unavailable when the rpc target and transcript recovery are unavailable', async () => {
        callSessionRpc.mockRejectedValueOnce(new Error('Socket connect timeout'));
        listExecutionRunMarkers.mockResolvedValueOnce([]);
        readRawSessionHistoryRows.mockRejectedValueOnce(new Error('transcript fetch failed'));

        const result = await listExecutionRuns({
            token: 'token',
            sessionId: 'sess-1',
            mode: 'e2ee',
            ctx: { encryptionKey: new Uint8Array([1, 2, 3, 4]), encryptionVariant: 'legacy' },
            request: {},
        });

        expect(result).toEqual({
            ok: false,
            code: 'execution_run_target_unavailable',
            message: 'Socket connect timeout',
        });
    });
});

describe('normalizeExecutionRunRpcPayload', () => {
    it('keeps the Machine offline refusal when a Run RPC adds diagnostic fields', () => {
        const failureCause = { phase: 'rpc.admission.machine', errorClass: 'Error',
            errorCode: 'machine_unavailable', httpStatus: null };
        const refusal = { ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN, error: 'Forbidden' };
        const expected = { ok: false, code: 'execution_run_target_unavailable', message: 'Machine offline', failureCause };
        expect(normalizeExecutionRunRpcPayload({ ...refusal, failureCause })).toEqual(expected);
        expect(normalizeExecutionRunRpcPayload({ ...refusal, zzNewField: true,
            failureCause: { ...failureCause, zzNewField: true } })).toEqual(expected);
    });
    it('preserves the released 0.2 nested-run start refusal from its Session RPC', () => {
        expect(normalizeExecutionRunRpcPayload({
            ok: false, error: 'Run depth exceeded', errorCode: 'run_depth_exceeded',
        }, { executionRunStart: true })).toMatchObject({
            ok: false, code: 'run_depth_exceeded', message: 'Run depth exceeded',
        });
    });
    it('unwraps successful service envelopes without adding another data layer', () => {
        expect(
            normalizeExecutionRunRpcPayload({
                ok: true,
                data: {
                    runId: 'run_1',
                    callId: 'call_1',
                    sidechainId: 'side_1',
                },
            }),
        ).toEqual({
            ok: true,
            data: {
                runId: 'run_1',
                callId: 'call_1',
                sidechainId: 'side_1',
            },
        });
    });

    it('treats raw rpc error payloads as failures even when ok is absent', () => {
        expect(
            normalizeExecutionRunRpcPayload({
                error: 'RPC method not available',
                errorCode: 'RPC_METHOD_NOT_AVAILABLE',
            }),
        ).toEqual({
            ok: false,
            code: 'RPC_METHOD_NOT_AVAILABLE',
            message: 'RPC method not available',
        });
    });

    it('preserves only canonical feature-decision blocker details from service failures', () => {
        expect(
            normalizeExecutionRunRpcPayload({
                ok: false,
                error: 'Voice feature disabled',
                errorCode: 'execution_run_not_allowed',
                details: {
                    featureId: 'voice.agent',
                    blockedBy: 'dependency',
                    blockerCode: 'dependency_disabled',
                },
            }),
        ).toEqual({
            ok: false,
            code: 'execution_run_not_allowed',
            message: 'Voice feature disabled',
            details: {
                featureId: 'voice.agent',
                blockedBy: 'dependency',
                blockerCode: 'dependency_disabled',
            },
        });
    });

    it('preserves canonical feature-decision blocker details from raw relay failures', () => {
        expect(
            normalizeExecutionRunRpcPayload({
                error: 'Feature disabled',
                errorCode: 'execution_run_not_allowed',
                details: {
                    featureId: 'voice.agent',
                    blockedBy: 'local_policy',
                    blockerCode: 'flag_disabled',
                },
            }),
        ).toEqual({
            ok: false,
            code: 'execution_run_not_allowed',
            message: 'Feature disabled',
            details: {
                featureId: 'voice.agent',
                blockedBy: 'local_policy',
                blockerCode: 'flag_disabled',
            },
        });
    });

    it.each([
        null,
        { featureId: 'voice.agent', blockedBy: 'dependency' },
        { featureId: 'voice.unknown', blockedBy: 'dependency', blockerCode: 'dependency_disabled' },
        { featureId: 'voice.agent', blockedBy: 'not_an_axis', blockerCode: 'dependency_disabled' },
    ])('drops malformed or non-canonical failure details fail-closed (%j)', (details) => {
        expect(
            normalizeExecutionRunRpcPayload({
                ok: false,
                error: 'Voice feature disabled',
                errorCode: 'execution_run_not_allowed',
                details,
            }),
        ).toEqual({
            ok: false,
            code: 'execution_run_not_allowed',
            message: 'Voice feature disabled',
        });
    });

    it('redacts unknown fields while retaining the canonical blocker subset', () => {
        expect(
            normalizeExecutionRunRpcPayload({
                ok: false,
                error: 'Voice feature disabled',
                errorCode: 'execution_run_not_allowed',
                details: {
                    featureId: 'voice.agent',
                    blockedBy: 'dependency',
                    blockerCode: 'dependency_disabled',
                    secret: 'must-not-cross-the-service-boundary',
                },
            }),
        ).toEqual({
            ok: false,
            code: 'execution_run_not_allowed',
            message: 'Voice feature disabled',
            details: {
                featureId: 'voice.agent',
                blockedBy: 'dependency',
                blockerCode: 'dependency_disabled',
            },
        });
    });

    it('rejects blocker details inherited from a custom prototype', () => {
        const inheritedDetails = Object.create({
            featureId: 'voice.agent',
            blockedBy: 'dependency',
            blockerCode: 'dependency_disabled',
        }) as Record<string, unknown>;

        expect(
            normalizeExecutionRunRpcPayload({
                ok: false,
                error: 'Voice feature disabled',
                errorCode: 'execution_run_not_allowed',
                details: inheritedDetails,
            }),
        ).toEqual({
            ok: false,
            code: 'execution_run_not_allowed',
            message: 'Voice feature disabled',
        });
    });

    it.each([
        ['notSent', 'noRunCreated'],
        ['outcomeUnknown', 'outcomeUnknown'],
    ] as const)('attaches %s transport evidence to a propagated start error as %s', async (disposition, runCreation) => {
        callSessionRpc.mockRejectedValueOnce(markRpcRequestDisposition(
            new Error('caller aborted'),
            disposition,
        ));

        await expect(startExecutionRun({
            localActionContext: undefined,
            token: 'token',
            sessionId: 'sess-1',
            mode: 'plain',
            ctx: null,
            request: {},
        })).rejects.toMatchObject({
            message: 'caller aborted',
            details: { executionRunStart: { v: 1, runCreation } },
        });
    });
});

describe('startExecutionRun', () => {
    it.each(['plain', 'e2ee', 'outer acknowledgement'] as const)('preserves a received Session handler refusal in the reviewer launch result (%s)', async (mode) => {
        const failureCause = { phase: 'rpc.admission.session', errorClass: 'RpcError',
            errorCode: RPC_ERROR_CODES.FORBIDDEN, httpStatus: 403 };
        const reply = { error: 'PRIVATE_REFUSAL_DETAIL', errorCode: RPC_ERROR_CODES.FORBIDDEN, failureCause };
        const requestId = 'refused-reviewer-start';
        const handlerReply = { ...reply, requestId };
        const callId = '0'.repeat(32);
        const content: SocketRpcContent = mode === 'e2ee' ? { mode, cipher: {
            encryptRaw: async () => 'response-ciphertext',
            decryptRaw: async () => ({ v: 2, k: 'res', c: callId, r: handlerReply }),
        } } : { mode: 'plain' };
        callSessionRpc.mockImplementationOnce(() => socketRpcCodec.decodeResult(content,
            mode === 'outer acknowledgement' ? { ok: false, ...reply }
                : { ok: true, result: content.mode === 'e2ee' ? 'response-ciphertext' : handlerReply }, callId));

        const crypto = mode === 'e2ee'
            ? { mode, ctx: { encryptionKey: new Uint8Array(32), encryptionVariant: 'legacy' as const } }
            : { mode: 'plain' as const, ctx: null };
        const result = await startExecutionRun({ localActionContext: undefined, token: 'token', sessionId: 'parent-session', ...crypto,
            request: { intent: 'review' } });
        expect(readFanoutStartError(result)).toMatchObject({ errorCode: RPC_ERROR_CODES.FORBIDDEN, effectAttempted: false,
            ...(mode === 'outer acknowledgement' ? {} : { requestId }),
            details: { executionRunStart: { runCreation: 'noRunCreated' } }, failureCause });
        expect(JSON.stringify(result)).not.toContain('PRIVATE_REFUSAL_DETAIL');
    });
    beforeEach(() => {
        callSessionRpc.mockReset();
        listExecutionRunMarkers.mockReset();
        listExecutionRunMarkers.mockResolvedValue([]);
    });

    it('retains the attached reviewer’s typed runner refusal and definite no-Run result', async () => {
        const failureCause = { phase: 'session.rpc.routing', errorClass: 'RpcError',
            errorCode: RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE, httpStatus: null } as const;
        const details = { executionRunStart: { v: 1, runCreation: 'noRunCreated' } };
        callSessionRpc.mockResolvedValueOnce({ ok: false, errorCode: 'execution_run_target_unavailable',
            error: 'Session runner unavailable', requestId: 'refused-reviewer-start', effectAttempted: false,
            failureCause, details });

        const result = await startExecutionRun({
            localActionContext: undefined,
            token: 'token', sessionId: 'parent-session', mode: 'plain', ctx: null,
            request: { intent: 'review' },
        });

        expect(readFanoutStartError(result)).toMatchObject({
            errorCode: 'execution_run_target_unavailable', error: 'Session runner unavailable',
            requestId: 'refused-reviewer-start', effectAttempted: false, failureCause, details,
        });
    });

    it('keeps why the computer refused a start, and that it began nothing', async () => {
        const failureCause = { phase: 'rpc.handler', errorClass: 'Error', errorCode: 'target_not_local', httpStatus: null } as const;
        callSessionRpc.mockResolvedValueOnce({ error: 'Not this computer', effectAttempted: false, failureCause });

        const result = await startExecutionRun({ localActionContext: undefined, token: 'token', sessionId: 'parent-session', mode: 'plain', ctx: null,
            request: { intent: 'review' } });
        expect(readFanoutStartError(result)).toMatchObject({ errorCode: 'target_not_local', error: 'Not this computer',
            effectAttempted: false, failureCause, details: { executionRunStart: { runCreation: 'noRunCreated' } } });
    });

    it('keeps the effectful start request under execution-run lifecycle ownership', async () => {
        callSessionRpc.mockResolvedValueOnce({ ok: true, data: { runId: 'run-1' } });

        await startExecutionRun({
            localActionContext: undefined,
            token: 'token',
            sessionId: 'sess-1',
            mode: 'plain',
            ctx: null,
            request: {},
        });

        expect(callSessionRpc).toHaveBeenCalledWith(expect.objectContaining({
            method: 'sess-1:execution.run.start',
            timeoutMs: null,
        }));
    });

    it('keeps a lost start response ambiguous even when a correlated activity marker exists', async () => {
        callSessionRpc.mockRejectedValueOnce(markRpcRequestDisposition(
            new Error('RPC call timeout'),
            'outcomeUnknown',
        ));
        listExecutionRunMarkers.mockResolvedValue([
            {
                ...createMarker({ runId: 'run-marker-1', status: 'running', startedAtMs: 10 }),
                startRequestId: 'action-request-1',
            },
        ]);

        await expect(startExecutionRun({
            localActionContext: undefined,
            token: 'token',
            sessionId: 'sess-1',
            mode: 'plain',
            ctx: null,
            // A predecessor caller may still send a correlation field; the marker
            // is diagnostic evidence, never a durable receipt for an accepted start.
            request: { startRequestId: 'action-request-1' },
        })).resolves.toEqual({
            ok: false,
            code: 'execution_run_start_ambiguous',
            message: 'Execution run start response timed out; accepted outcome is unknown',
            details: { executionRunStart: { v: 1, runCreation: 'outcomeUnknown' } },
        });
    });

    it('projects only strict start certainty across the session RPC service seam', async () => {
        callSessionRpc.mockResolvedValueOnce({
            ok: false,
            error: 'Voice feature disabled',
            errorCode: 'execution_run_not_allowed',
            details: {
                featureId: 'voice.agent',
                blockedBy: 'dependency',
                blockerCode: 'dependency_disabled',
            },
        });

        const result = await startExecutionRun({
            localActionContext: undefined,
            token: 'token',
            sessionId: 'sess-1',
            mode: 'e2ee',
            ctx: { encryptionKey: new Uint8Array([1, 2, 3, 4]), encryptionVariant: 'legacy' },
            request: {
                intent: 'voice_agent',
                backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
                instructions: 'Voice turn.',
                permissionMode: 'read_only',
                retentionPolicy: 'resumable',
                runClass: 'long_lived',
                ioMode: 'streaming',
            },
        });

        expect(result).toEqual({
            ok: false,
            code: 'execution_run_not_allowed',
            message: 'Voice feature disabled',
            details: {
                executionRunStart: { v: 1, runCreation: 'outcomeUnknown' },
            },
        });
    });

    it('retains the withheld Settings refusal from the attached Review Run RPC', async () => {
        const code = 'requester_account_material_unavailable';
        const failureCause = { phase: 'requester.settings', errorClass: 'Error', errorCode: code,
            httpStatus: null, nativeErrorReason: REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1 };
        const details = { executionRunStart: { v: 1, runCreation: 'noRunCreated' } };
        callSessionRpc.mockResolvedValueOnce({ ok: false, errorCode: code, error: code,
            effectAttempted: false, failureCause, details });

        await expect(startExecutionRun({ localActionContext: undefined, token: 'token', sessionId: 'sess-1', mode: 'plain', ctx: null,
            request: { intent: 'review' } })).resolves.toMatchObject({ ok: false, code,
            effectAttempted: false, failureCause, details });
    });

    it('preserves strict child choices while dropping unknown start failure details', async () => {
        const childChoice = projectExecutionRunChildChoiceV1({
            agentTargetKey: buildBackendTargetKeyV2({ kind: 'backend', backendId: 'codex' }),
        });
        callSessionRpc.mockResolvedValueOnce({
            ok: false,
            error: 'Feature disabled',
            errorCode: 'execution_run_not_allowed',
            details: {
                featureId: 'voice.agent',
                blockedBy: 'dependency',
                blockerCode: 'dependency_disabled',
                executionRunStart: { v: 1, runCreation: 'noRunCreated' },
                childChoice,
                secret: 'must-not-cross-the-service-boundary',
            },
        });

        await expect(startExecutionRun({
            localActionContext: undefined,
            token: 'token',
            sessionId: 'sess-1',
            mode: 'plain',
            ctx: null,
            request: {},
        })).resolves.toEqual({
            ok: false,
            code: 'execution_run_not_allowed',
            message: 'Feature disabled',
            details: {
                executionRunStart: { v: 1, runCreation: 'noRunCreated' },
                childChoice,
            },
        });
        const projected = normalizeExecutionRunRpcPayload({
            ok: false, details: { executionRunStart: { v: 1, runCreation: 'noRunCreated' }, childChoice },
        }, { executionRunStart: true });
        expect(projected.ok).toBe(false);
        if (!projected.ok) expect(ExecutionRunStartFailureDetailsV1Schema.safeParse(projected.details).success).toBe(true);
    });

    it.each([
        ['notSent', 'noRunCreated'],
        ['outcomeUnknown', 'outcomeUnknown'],
    ] as const)('maps a %s Session RPC transport failure to %s', async (disposition, runCreation) => {
        callSessionRpc.mockRejectedValueOnce(markRpcRequestDisposition(
            new Error('RPC method not available'),
            disposition,
        ));

        await expect(startExecutionRun({
            localActionContext: undefined,
            token: 'token',
            sessionId: 'sess-1',
            mode: 'plain',
            ctx: null,
            request: {},
        })).resolves.toEqual({
            ok: false,
            code: 'execution_run_target_unavailable',
            message: 'Execution run start unavailable',
            details: { executionRunStart: { v: 1, runCreation } },
        });
    });
});

describe('getExecutionRun', () => {
    beforeEach(() => {
        callSessionRpc.mockReset();
        listExecutionRunMarkers.mockReset();
        readRawSessionHistoryRows.mockReset();
    });

    it.each([{ waitForInputId: 'input-1' }, { waitForOutput: { kind: 'review_walkthrough', comparisonId: 'comparison-1' } }])
    ('keeps exact output/input observation under the caller lifecycle: %j', async (wait) => {
        callSessionRpc.mockResolvedValueOnce({ run: createRun({ runId: 'run-1', status: 'running', startedAtMs: 1 }) });
        const controller = new AbortController();
        await expect(getExecutionRun({ token: 'token', sessionId: 'sess-1', mode: 'plain', ctx: null,
            request: { runId: 'run-1', ...wait }, signal: controller.signal,
        })).resolves.toMatchObject({ ok: true, data: { run: { runId: 'run-1', status: 'running' } } });
        expect(callSessionRpc.mock.calls[0]?.[0]).toMatchObject({ timeoutMs: null, signal: controller.signal });
    });

    it('returns an invalid response error when a successful rpc get payload does not match the contract', async () => {
        callSessionRpc.mockResolvedValueOnce({
            run: { runId: 'missing-required-fields' },
        });
        listExecutionRunMarkers.mockResolvedValueOnce([]);

        const result = await getExecutionRun({
            token: 'token',
            sessionId: 'sess-1',
            mode: 'e2ee',
            ctx: { encryptionKey: new Uint8Array([1, 2, 3, 4]), encryptionVariant: 'legacy' },
            request: { runId: 'run-invalid' },
        });

        expect(result).toEqual({
            ok: false,
            code: 'execution_run_invalid_response',
            message: 'Invalid execution run get response',
        });
    });

    it('preserves the original rpc app-level error when transcript fallback lookup fails', async () => {
        callSessionRpc.mockResolvedValueOnce({
            ok: false,
            errorCode: 'execution_run_not_found',
            error: 'Not found',
        });
        listExecutionRunMarkers.mockResolvedValueOnce([]);
        readRawSessionHistoryRows.mockRejectedValueOnce(new Error('transcript fetch failed'));

        const result = await getExecutionRun({
            token: 'token',
            sessionId: 'sess-1',
            mode: 'e2ee',
            ctx: { encryptionKey: new Uint8Array([1, 2, 3, 4]), encryptionVariant: 'legacy' },
            request: { runId: 'run-missing' },
        });

        expect(result).toEqual({
            ok: false,
            code: 'execution_run_not_found',
            message: 'Not found',
        });
    });

    it('falls back to transcript-backed execution run state when rpc is unavailable and no markers remain', async () => {
        callSessionRpc.mockRejectedValueOnce(new Error('RPC method not available'));
        listExecutionRunMarkers.mockResolvedValueOnce([]);
        readRawSessionHistoryRows.mockResolvedValueOnce([
            {
                id: '1',
                createdAt: 10,
                role: 'agent',
                raw: {
                    role: 'agent',
                    content: {
                        type: 'acp',
                        agentId: 'claude',
                        data: {
                            type: 'tool-call',
                            callId: 'call_hist_1',
                            name: 'SubAgentRun',
                            input: {
                                runId: 'run_hist_1',
                                callId: 'call_hist_1',
                                sidechainId: 'call_hist_1',
                                intent: 'plan',
                                backendTarget: {
                                    kind: 'backend',
                                    backendId: 'claude',
                                    sourceKind: 'built_in',
                                },
                                permissionMode: 'workspace_write',
                                retentionPolicy: 'ephemeral',
                                runClass: 'bounded',
                                ioMode: 'request_response',
                            },
                        },
                    },
                },
            },
            {
                id: '2',
                createdAt: 20,
                role: 'agent',
                raw: {
                    role: 'agent',
                    content: {
                        type: 'acp',
                        agentId: 'claude',
                        data: {
                            type: 'tool-result',
                            callId: 'call_hist_1',
                            output: {
                                _happier: {
                                    canonicalToolName: 'SubAgentRun',
                                },
                                runId: 'run_hist_1',
                                callId: 'call_hist_1',
                                sidechainId: 'call_hist_1',
                                backendTarget: {
                                    kind: 'backend',
                                    backendId: 'claude',
                                    sourceKind: 'built_in',
                                },
                                intent: 'plan',
                                permissionMode: 'workspace_write',
                                retentionPolicy: 'ephemeral',
                                runClass: 'bounded',
                                ioMode: 'request_response',
                                status: 'succeeded',
                                startedAtMs: 10,
                                finishedAtMs: 20,
                            },
                        },
                    },
                },
            },
        ]);

        const result = await getExecutionRun({
            token: 'token',
            sessionId: 'sess-1',
            mode: 'e2ee',
            ctx: { encryptionKey: new Uint8Array([1, 2, 3, 4]), encryptionVariant: 'legacy' },
            request: { runId: 'run_hist_1' },
        });

        expect(result).toEqual({
            ok: true,
            data: {
                run: {
                    runId: 'run_hist_1',
                    callId: 'call_hist_1',
                    sidechainId: 'call_hist_1',
                    intent: 'plan',
                    backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
                    permissionMode: 'workspace_write',
                    retentionPolicy: 'ephemeral',
                    runClass: 'bounded',
                    ioMode: 'request_response',
                    status: 'succeeded',
                    startedAtMs: 10,
                    finishedAtMs: 20,
                },
            },
        });
    });

    it('prefers transcript-backed execution run state over stale marker state during get fallback', async () => {
        callSessionRpc.mockResolvedValueOnce({
            ok: false,
            errorCode: 'execution_run_not_found',
            error: 'Not found',
        });
        listExecutionRunMarkers.mockResolvedValueOnce([
            createMarker({ runId: 'run_hist_1', status: 'running', startedAtMs: 10 }),
        ]);
        readRawSessionHistoryRows.mockResolvedValueOnce(createTranscriptRows({
            runId: 'run_hist_1',
            callId: 'call_hist_1',
            status: 'succeeded',
            startedAtMs: 10,
        }));

        const result = await getExecutionRun({
            token: 'token',
            sessionId: 'sess-1',
            mode: 'e2ee',
            ctx: { encryptionKey: new Uint8Array([1, 2, 3, 4]), encryptionVariant: 'legacy' },
            request: { runId: 'run_hist_1' },
        });

        expect(result).toEqual({
            ok: true,
            data: {
                run: {
                    runId: 'run_hist_1',
                    callId: 'call_hist_1',
                    sidechainId: 'call_hist_1',
                    intent: 'plan',
                    backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
                    permissionMode: 'workspace_write',
                    retentionPolicy: 'ephemeral',
                    runClass: 'bounded',
                    ioMode: 'request_response',
                    status: 'succeeded',
                    startedAtMs: 10,
                    finishedAtMs: 20,
                },
            },
        });
    });

    it('falls back to marker-backed execution run state when transcript get fallback fails', async () => {
        callSessionRpc.mockResolvedValueOnce({
            ok: false,
            errorCode: 'execution_run_not_found',
            error: 'Not found',
        });
        listExecutionRunMarkers.mockResolvedValueOnce([
            createMarker({ runId: 'run-marker-only', status: 'running', startedAtMs: 20 }),
        ]);
        readRawSessionHistoryRows.mockRejectedValueOnce(new Error('transcript fetch failed'));

        const result = await getExecutionRun({
            token: 'token',
            sessionId: 'sess-1',
            mode: 'e2ee',
            ctx: { encryptionKey: new Uint8Array([1, 2, 3, 4]), encryptionVariant: 'legacy' },
            request: { runId: 'run-marker-only' },
        });

        expect(result).toEqual({
            ok: true,
            data: {
                run: createRun({ runId: 'run-marker-only', status: 'running', startedAtMs: 20 }),
            },
        });
    });

    it('reports target unavailable when the rpc target and get recovery are unavailable', async () => {
        callSessionRpc.mockRejectedValueOnce(new Error('Socket connect timeout'));
        listExecutionRunMarkers.mockResolvedValueOnce([]);
        readRawSessionHistoryRows.mockRejectedValueOnce(new Error('transcript fetch failed'));

        const result = await getExecutionRun({
            token: 'token',
            sessionId: 'sess-1',
            mode: 'e2ee',
            ctx: { encryptionKey: new Uint8Array([1, 2, 3, 4]), encryptionVariant: 'legacy' },
            request: { runId: 'run-missing' },
        });

        expect(result).toEqual({
            ok: false,
            code: 'execution_run_target_unavailable',
            message: 'Socket connect timeout',
        });
    });

    it('reports target unavailable when the get rpc method is unavailable and bounded recovery finds no run', async () => {
        callSessionRpc.mockRejectedValueOnce(new Error('RPC method not available'));
        listExecutionRunMarkers.mockResolvedValueOnce([]);
        readRawSessionHistoryRows.mockResolvedValueOnce([]);

        const result = await getExecutionRun({
            token: 'token',
            sessionId: 'sess-1',
            mode: 'e2ee',
            ctx: { encryptionKey: new Uint8Array([1, 2, 3, 4]), encryptionVariant: 'legacy' },
            request: { runId: 'run-missing' },
        });

        expect(result).toEqual({
            ok: false,
            code: 'execution_run_target_unavailable',
            message: 'RPC method not available',
        });
    });
});

describe('execution run control fallback', () => {
    beforeEach(() => {
        callSessionRpc.mockReset();
        listExecutionRunMarkers.mockReset();
        readRawSessionHistoryRows.mockReset();
    });

    it('preserves target unavailability without inferring Run absence from local history', async () => {
        callSessionRpc.mockRejectedValueOnce(new Error('RPC method not available'));
        listExecutionRunMarkers.mockResolvedValueOnce([]);
        readRawSessionHistoryRows.mockResolvedValueOnce([]);

        const result = await stopExecutionRun({
            token: 'token',
            sessionId: 'sess-1',
            mode: 'e2ee',
            ctx: { encryptionKey: new Uint8Array([1, 2, 3, 4]), encryptionVariant: 'legacy' },
            request: { runId: 'run-missing' },
        });

        expect(result).toEqual({
            ok: false,
            code: 'execution_run_target_unavailable',
            message: 'RPC method not available',
        });
        expect(listExecutionRunMarkers).not.toHaveBeenCalled();
        expect(readRawSessionHistoryRows).not.toHaveBeenCalled();
    });

    it('rejects released attached send before any RPC or history lookup', async () => {
        callSessionRpc.mockRejectedValueOnce(new Error('RPC method not available'));
        listExecutionRunMarkers.mockResolvedValueOnce([
            createMarker({ runId: 'run-marker-running', status: 'running', startedAtMs: 20 }),
        ]);
        readRawSessionHistoryRows.mockResolvedValueOnce([]);

        const result = await sendExecutionRunMessage({
            localActionContext: undefined,
            token: 'token',
            sessionId: 'sess-1',
            mode: 'e2ee',
            ctx: { encryptionKey: new Uint8Array([1, 2, 3, 4]), encryptionVariant: 'legacy' },
            request: { runId: 'run-marker-running', message: 'continue' },
        });

        expect(result).toEqual({
            ok: false,
            code: 'execution_run_invalid_action_input',
            message: expect.stringContaining('session.message.send'),
            effectAttempted: false,
        });
        expect(callSessionRpc).not.toHaveBeenCalled();
        expect(listExecutionRunMarkers).not.toHaveBeenCalled();
    });
});

describe('effectful execution-run controls', () => {
    beforeEach(() => {
        callSessionRpc.mockReset();
        callSessionRpc.mockResolvedValue({ ok: true });
    });

    it.each([['run action', executeExecutionRunAction], ['Run start', startExecutionRun]] as const)('preserves the typed start refusal from a Session %s', async (_route, send) => {
        const executionRunStart = {
            v: 1,
            runCreation: 'noRunCreated',
            refusal: { code: 'engine_unavailable', phase: 'agent_start_context' },
        } as const;
        callSessionRpc.mockResolvedValueOnce({
            ok: false,
            errorCode: 'target_unavailable',
            details: { executionRunStart, ignored: 'unrecognized detail' },
        });

        await expect(send({
            localActionContext: undefined,
            token: 'token',
            sessionId: 'sess-1',
            mode: 'plain',
            ctx: null,
            request: { runId: 'run-1' },
        })).resolves.toEqual({
            ok: false,
            code: 'target_unavailable',
            details: { executionRunStart },
        });
    });

    it('preserves the admitted child choice when rowless ensure-or-start refuses to create a run', async () => {
        const backendTarget = { kind: 'builtInAgent', agentId: 'claude' } as const;
        const childChoice = projectExecutionRunChildChoiceV1({
            agentTargetKey: buildBackendTargetKeyV2({ kind: 'backend', backendId: backendTarget.agentId }),
            parentRouteCompatibility: 'incompatible',
        });
        const executionRunStart = { v: 1, runCreation: 'noRunCreated' } as const;
        callSessionRpc.mockResolvedValueOnce({
            ok: false,
            errorCode: 'execution_run_child_choice_required',
            details: { executionRunStart, childChoice, ignored: 'unrecognized detail' },
        });

        await expect(ensureOrStartExecutionRun({
            localActionContext: undefined,
            token: 'token',
            sessionId: 'sess-1',
            mode: 'plain',
            ctx: null,
            request: {
                runId: null,
                resume: false,
                start: {
                    intent: 'delegate',
                    backendTarget,
                    instructions: 'Delegate to a different Agent.',
                    permissionMode: 'read_only',
                    retentionPolicy: 'ephemeral',
                    runClass: 'bounded',
                    ioMode: 'request_response',
                },
            },
        })).resolves.toEqual({
            ok: false,
            code: 'execution_run_child_choice_required',
            details: { executionRunStart, childChoice },
        });
    });

    it.each([
        ['execution.run.ensure', ensureExecutionRun],
        ['execution.run.ensureOrStart', ensureOrStartExecutionRun],
        ['execution.run.action', executeExecutionRunAction],
        ['execution.run.stop', stopExecutionRun],
        ['execution.run.stream.start', startExecutionRunStream],
        ['execution.run.stream.cancel', cancelExecutionRunStream],
    ] as const)('keeps %s under execution-run lifecycle ownership', async (method, invoke) => {
        await invoke({
            localActionContext: undefined,
            token: 'token',
            sessionId: 'sess-1',
            mode: 'e2ee',
            ctx: { encryptionKey: new Uint8Array([1, 2, 3, 4]), encryptionVariant: 'legacy' },
            request: { runId: 'run-1' },
        });

        expect(callSessionRpc).toHaveBeenCalledWith(expect.objectContaining({
            method: `sess-1:${method}`,
            timeoutMs: null,
        }));
    });
});

describe('waitForExecutionRun', () => {
    beforeEach(() => {
        callSessionRpc.mockReset();
        listExecutionRunMarkers.mockReset();
        readRawSessionHistoryRows.mockReset();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it.each([
        { ok: false, errorCode: 'permission_denied', error: 'Run access was refused' },
        { errorCode: 'permission_denied', error: 'Run access was refused' },
        { ok: false, code: 'permission_denied', message: 'Run access was refused' },
    ])('preserves an owner refusal instead of reporting an invalid wait result: %j', async response => {
        // Registered Action failures, RPC admission failures, and shared-observer
        // read failures use the existing transport/service envelopes respectively.
        callSessionRpc.mockResolvedValueOnce(response);
        await expect(waitForExecutionRun({ token: 'token', sessionId: 'sess-1',
            mode: 'plain', ctx: null, runId: 'run_1', timeoutMs: null,
        })).resolves.toEqual({ ok: false, code: 'permission_denied', message: 'Run access was refused' });
        expect(callSessionRpc).toHaveBeenCalledOnce();
        expect(listExecutionRunMarkers).not.toHaveBeenCalled();
        expect(readRawSessionHistoryRows).not.toHaveBeenCalled();
    });

    it('keeps the timeout disposition and refuses an unknown disposition on terminal replies', async () => {
        const runId = 'run_1';
        const timeout = { ok: true, status: 'succeeded', disposition: 'observation_timeout',
            runId, timeoutMs: 10, observedAtMs: 11, deadlineAtMs: 10,
            result: { run: createRun({ runId, status: 'succeeded', startedAtMs: 1 }) },
        };
        const observe = () => waitForExecutionRun({ token: 'token', sessionId: 'sess-1',
            mode: 'plain', ctx: null, runId, timeoutMs: null });
        callSessionRpc.mockResolvedValueOnce({ ...timeout, displayHint: 'Completed after the deadline' });
        await expect(observe()).resolves.toEqual(timeout);
        callSessionRpc.mockResolvedValueOnce({ ...timeout, disposition: 'reapproval_required' });
        await expect(observe()).resolves.toMatchObject({ ok: false, code: 'execution_run_wait_result_invalid' });
    });

    it('continues rejecting malformed successful observations', async () => {
        callSessionRpc.mockResolvedValueOnce({ ok: true, status: 'succeeded',
            result: { run: createRun({ runId: 'run_1', status: 'running', startedAtMs: 1 }) } });
        await expect(waitForExecutionRun({ token: 'token', sessionId: 'sess-1',
            mode: 'plain', ctx: null, runId: 'run_1', timeoutMs: null,
        })).resolves.toMatchObject({ ok: false, code: 'execution_run_wait_result_invalid' });
    });

    it('waits through one event-driven daemon RPC when timeoutMs is null', async () => {
        const succeededRun = createRun({ runId: 'run_1', status: 'succeeded', startedAtMs: 1 });
        const completedResult = {
            run: succeededRun,
            latestToolResult: false,
            structuredMeta: { kind: 'execution_result', payload: { accepted: false, count: 0 } },
        };
        callSessionRpc.mockResolvedValueOnce({ ok: true, status: 'succeeded', result: completedResult });

        const waitPromise = waitForExecutionRun({
            token: 'token',
            sessionId: 'sess-1',
            mode: 'e2ee',
            ctx: { encryptionKey: new Uint8Array([1, 2, 3, 4]), encryptionVariant: 'legacy' },
            runId: 'run_1',
            timeoutMs: null,
        });

        await expect(waitPromise).resolves.toEqual({
            ok: true,
            status: 'succeeded',
            result: completedResult,
        });
        expect(callSessionRpc).toHaveBeenCalledOnce();
        expect(callSessionRpc).toHaveBeenCalledWith(expect.objectContaining({
            method: 'sess-1:execution.run.wait',
            request: { runId: 'run_1' },
        }));
    });

    it('uses the daemon observation timeout without polling get repeatedly', async () => {
        callSessionRpc.mockResolvedValueOnce({
            ok: true,
            status: 'running',
            disposition: 'observation_timeout',
            runId: 'run_1',
            timeoutMs: 1_000,
            observedAtMs: 1_200,
            deadlineAtMs: 1_200,
        });

        const waitPromise = waitForExecutionRun({
            token: 'token',
            sessionId: 'sess-1',
            mode: 'e2ee',
            ctx: { encryptionKey: new Uint8Array([1, 2, 3, 4]), encryptionVariant: 'legacy' },
            runId: 'run_1',
            timeoutMs: 100,
        });

        await expect(waitPromise).resolves.toEqual({
            ok: true,
            disposition: 'observation_timeout',
            runId: 'run_1',
            status: 'running',
            timeoutMs: 1_000,
            deadlineAtMs: expect.any(Number),
            observedAtMs: expect.any(Number),
        });
        expect(callSessionRpc).toHaveBeenCalledTimes(1);
        expect(callSessionRpc).toHaveBeenCalledWith(expect.objectContaining({
            request: { runId: 'run_1', timeoutSeconds: 1 },
        }));
    });

    it('takes one compatibility snapshot then reports unsupported when an older daemon still has a running run', async () => {
        const runningRun = createRun({ runId: 'run_1', status: 'running', startedAtMs: 1 });
        callSessionRpc
            .mockRejectedValueOnce(new Error('Method not found'))
            .mockResolvedValueOnce({ run: runningRun });
        listExecutionRunMarkers.mockResolvedValueOnce([]);

        const result = await waitForExecutionRun({
            token: 'token',
            sessionId: 'sess-1',
            mode: 'e2ee',
            ctx: { encryptionKey: new Uint8Array([1, 2, 3, 4]), encryptionVariant: 'legacy' },
            runId: 'run_1',
            timeoutMs: null,
        });

        expect(result).toEqual({
            ok: false,
            code: 'execution_run_protocol_unsupported',
            message: 'Method not found',
        });
        expect(callSessionRpc).toHaveBeenCalledTimes(2);
        expect(callSessionRpc.mock.calls.map(([call]) => call.method)).toEqual([
            'sess-1:execution.run.wait',
            'sess-1:execution.run.get',
        ]);
    });
});
