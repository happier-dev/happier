import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createActionExecutor, listActionSpecs } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { buildAgentActivityEntryId } from '@happier-dev/protocol/sessions/work/agentActivity/agentActivityEntryId';
import { SESSION_AGENT_ACTIVITY_HEADLINE_METADATA_KEY } from '@happier-dev/protocol/sessions/work/agentActivity/agentActivityHeadlineV1';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';

const parent = 'parent-session';
const base = 'https://subagents.example.invalid';
const credentials = { token: 'session-child-test-token', encryption: null } as const;
const list = listActionSpecs().find(spec => spec.bindings?.rpcMethod === RPC_METHODS.SESSIONS_SUBAGENTS_LIST)!;
const get = listActionSpecs().find(spec => spec.bindings?.rpcMethod === RPC_METHODS.SESSIONS_SUBAGENTS_GET)!;

function callRow(id: string, seq: number, childSessionId?: string, nativeControlToolId?: string) {
    return { id: `call-${id}`, seq, createdAt: seq, messageRole: 'agent', content: { t: 'plain', v: {
        role: 'agent', content: { type: 'acp', agentId: 'muse', data: { type: 'tool-call', callId: id, name: 'Task',
            input: JSON.stringify({ name: id, nativeChild: { subagentId: id, ...(childSessionId ? { childSessionId } : {}) },
                ...(nativeControlToolId ? { nativeChildControl: { stop: true, toolId: nativeControlToolId } } : {}) }) } },
    } } };
}

function resultRow(id: string, seq: number) {
    return { id: `result-${id}`, seq, createdAt: seq, messageRole: 'agent', content: { t: 'plain', v: {
        role: 'agent', content: { type: 'acp', agentId: 'muse', data: { type: 'tool-result', callId: id, output: `result for ${id}` } },
    } } };
}

function useHome(historySize: number, readable = true, surface: 'agent' | 'cli' | 'mcp' = 'agent', nativeControlToolId?: string) {
    const requests: URL[] = [];
    let headlineHandle = 'remote';
    let headlineKind: 'workflow_agent' | 'subagent' = 'workflow_agent';
    let runIds = ['workflow'];
    const readRecord = () => createSessionRecordFixture({ id: parent, encryptionMode: 'plain', metadata: JSON.stringify({
        path: '/workspace', flavor: 'muse', machineId: 'remote-machine',
        [SESSION_AGENT_ACTIVITY_HEADLINE_METADATA_KEY]: { v: 1, backendId: 'muse', updatedAt: 99, activeEntries: runIds.flatMap(runId => [
            ...(runIds.length > 1 ? [{
                entryId: buildAgentActivityEntryId({ kind: 'workflow_run', runId }),
                kind: 'workflow_run', runId, title: runId, status: 'running', startedAt: 90, updatedAt: 99,
            }] : []),
            { entryId: buildAgentActivityEntryId({ kind: headlineKind, runId, agentId: headlineHandle }),
                kind: headlineKind, title: 'Published child', status: 'running', startedAt: 90, updatedAt: 99, sidechainId: headlineHandle,
                ...(headlineKind === 'subagent' ? { runId } : {}),
                ...(runIds.length > 1 ? { runId, parentId: buildAgentActivityEntryId({ kind: 'workflow_run', runId }) } : {}) },
        ]) },
    }) });
    vi.spyOn(axios, 'get').mockImplementation(async href => {
        const url = new URL(String(href));
        requests.push(url);
        if (url.pathname === '/v1/account/encryption/currentness') {
            return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
        }
        if (!readable) return { status: 404, data: { error: 'not_found' } };
        if (url.pathname === `/v2/sessions/${parent}`) return { status: 200, data: { session: readRecord() } };
        if (url.pathname === `/v1/sessions/${parent}/messages`) {
            const before = url.searchParams.get('beforeSeq');
            const sidechain = url.searchParams.get('sidechainId');
            if (sidechain) return { status: 200, data: { hasMore: false, messages: [{
                id: `message-${sidechain}`, seq: 3, createdAt: 3, messageRole: 'agent', sidechainId: sidechain,
                content: { t: 'plain', v: { role: 'agent', content: { type: 'acp', agentId: 'muse',
                    data: { type: 'text', text: `activity from ${sidechain}` } } } },
            }] } };
            if (before === '90') return { status: 200, data: {
                messages: [resultRow('retained', 2), callRow('retained', 1)], hasMore: false,
            } };
            return { status: 200, data: {
                messages: [callRow('local', historySize + 1, 'other-session', nativeControlToolId), callRow('remote', 90)],
                hasMore: true, nextBeforeSeq: 90,
            } };
        }
        throw new Error(`Unexpected HTTP request ${url.pathname}`);
    });
    const executor = createActionExecutor(createCliActionDeps({
        mode: 'plain', ctx: null, token: credentials.token, credentials, sessionId: 'cli-global', serverHttpBaseUrl: base,
    }));
    const execute = (id: typeof list.id, input: unknown) => runWithServerHttpBaseUrl(base,
        () => executor.execute(id, input, { surface, authority: 'account_automation', defaultSessionId: parent }));
    const query = async (beforeSeq?: number) => {
        const response = await execute(list.id, beforeSeq === undefined ? {} : { beforeSeq });
        expect(response).toMatchObject({ ok: true });
        if (!response.ok) throw new Error(response.error);
        return response.result as {
            rows: Array<{ id: string; status: string; operand: { toolId: string; beforeSeq?: number } }>;
            nextBeforeSeq: number | null;
        };
    };
    return { requests, execute, query, publishHeadline: (toolId: string, runs = ['workflow'], kind: typeof headlineKind = 'workflow_agent') => {
        headlineHandle = toolId;
        headlineKind = kind;
        runIds = runs;
    } };
}

describe('Session child Action reads', () => {
    afterEach(() => vi.restoreAllMocks());

    it.each([
        { toolId: 'local', beforeSeq: undefined, id: 'subagent_sidechain:local', status: 'running' },
        { toolId: 'retained', beforeSeq: 90, id: 'subagent_sidechain:retained', status: 'succeeded' },
        { toolId: 'remote', beforeSeq: undefined, id: 'workflow_agent:workflow:remote', status: 'running' },
    ])('gets the $toolId child displayed by the Session projection using the list operand', async ({ toolId, beforeSeq, id, status }) => {
        const { execute, query, requests } = useHome(100);
        const { rows } = await query(beforeSeq);
        const row = rows.find(candidate => candidate.operand.toolId === toolId);
        expect(row).toMatchObject({ id, status });
        expect(await execute(get.id, row!.operand)).toMatchObject({
            ok: true, result: { ...row, detail: { sidechainId: toolId, messages: [{ text: `activity from ${toolId}` }],
                tool: { name: 'Task', input: { nativeChild: { subagentId: toolId } },
                    ...(toolId === 'retained' ? { result: 'result for retained' } : {}) } } },
        });
        expect(requests.filter(url => url.searchParams.has('sidechainId')).map(url => url.searchParams.get('sidechainId')))
            .toEqual([toolId]);
    });

    it('keeps a published helper running when the CLI has no Run list observation', async () => {
        const { query, publishHeadline } = useHome(100, true, 'cli');
        publishHeadline('helper', ['execution-run'], 'subagent');
        const { rows } = await query();
        expect(rows.find(row => row.operand.toolId === 'helper')).toMatchObject({
            id: 'subagent:execution-run:helper',
            status: 'running',
        });
    });

    it('gets the listed child from the selected Run when two Runs share a handle', async () => {
        const { execute, query, publishHeadline } = useHome(100);
        publishHeadline('remote', ['workflow', 'second']);
        const { rows } = await query();
        const entryId = buildAgentActivityEntryId({ kind: 'workflow_agent', runId: 'second', agentId: 'remote' });
        const parentId = buildAgentActivityEntryId({ kind: 'workflow_run', runId: 'second' });
        const child = rows.find(row => row.id === entryId);
        if (!child) throw new Error('Expected the second Run child in the roster');
        expect(await execute(get.id, child.operand)).toMatchObject({
            ok: true, result: { id: entryId, parentId, detail: null },
        });
        expect(await execute(get.id, { ...child.operand, entryId: 'subagent_sidechain:remote' }))
            .toEqual({ ok: true, result: null });
    });

    it('gets a transcript child using its original list operand after its headline arrives', async () => {
        const { execute, query, publishHeadline } = useHome(100);
        const { rows } = await query();
        const row = rows.find(candidate => candidate.operand.toolId === 'local');
        expect(row).toMatchObject({ id: 'subagent_sidechain:local', operand: { beforeSeq: 102 } });
        if (!row) throw new Error('Expected the transcript child in the roster');

        publishHeadline('local');
        expect(await execute(get.id, { ...row.operand, entryId: 'subagent_sidechain:absent', toolId: 'absent' }))
            .toEqual({ ok: true, result: null });
        expect(await execute(get.id, row.operand)).toMatchObject({
            ok: true, result: { id: 'workflow_agent:workflow:local', operand: { toolId: 'local', beforeSeq: 102 },
                detail: { sidechainId: 'local', messages: [{ text: 'activity from local' }] } },
        });
    });

    it.each(['cli', 'mcp'] as const)('reads the same parent-scoped child transcript from the %s surface', async surface => {
        const { execute, query } = useHome(100, true, surface);
        const { rows } = await query();
        const child = rows.find(row => row.operand.toolId === 'local');
        expect(child).toBeDefined();
        if (!child) throw new Error('Expected the transcript child in the roster');
        expect(await execute(get.id, child.operand)).toMatchObject({
            ok: true,
            result: { id: 'subagent_sidechain:local', detail: { sidechainId: 'local', messages: [{ text: 'activity from local' }] } },
        });
    });

    it.each(['cli', 'mcp'] as const)('publishes the running child Stop address alongside its read operand on the %s surface', async surface => {
        const nativeControlToolId = JSON.stringify(['local', 'child-turn']);
        const { execute, query } = useHome(100, true, surface, nativeControlToolId);
        const { rows } = await query();
        const child = rows.find(row => row.operand.toolId === 'local');
        if (!child) throw new Error('Expected the transcript child in the roster');
        expect(child).toMatchObject({ nativeControlToolId, status: 'running' });
        expect(await execute(get.id, child.operand)).toMatchObject({
            ok: true,
            result: { nativeControlToolId, detail: { sidechainId: 'local', messages: [{ text: 'activity from local' }] } },
        });
        expect(rows.find(row => row.operand.toolId === 'remote')).not.toHaveProperty('nativeControlToolId');
    });

    it.each(['agent', 'cli', 'mcp'] as const)('refuses both %s reads without disclosing any child when the parent is unavailable', async surface => {
        const { execute, requests } = useHome(100, false, surface);
        const refusal = { ok: false, errorCode: 'session_not_found' };
        expect(await execute(list.id, {})).toMatchObject(refusal);
        expect(await execute(get.id, { sessionId: parent, entryId: 'subagent_sidechain:retained', toolId: 'retained', beforeSeq: 90 })).toMatchObject(refusal);
        expect(requests.some(url => url.pathname.endsWith('/messages'))).toBe(false);
    });

    it.each([100, 100_000])('reads one transcript page for a roster over %i messages', async historySize => {
        const { requests, query } = useHome(historySize);
        expect(await query()).toMatchObject({ nextBeforeSeq: 90 });
        expect(requests.filter(url => url.pathname === `/v2/sessions/${parent}`)).toHaveLength(1);
        expect(requests.filter(url => url.pathname === `/v1/sessions/${parent}/messages`)).toHaveLength(1);
    });
});
