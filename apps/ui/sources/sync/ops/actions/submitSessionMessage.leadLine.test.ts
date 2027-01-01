import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { standardCleanup } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import type { SessionSubmitPort, SubmitSessionUserMessageOptions } from '@/sync/domains/session/input/types';
import { storage } from '@/sync/domains/state/storage';

import { submitUiSessionMessage } from './submitSessionMessage';

const boundary = vi.hoisted(() => ({ send: vi.fn(), line: vi.fn(), author: undefined as undefined | (() => unknown) }));
// The calls that leave for the Home: the message, and the line in the lead's chat.
vi.mock('./frontDoorRuntimeActionExecutor', async importOriginal => ({
    ...await importOriginal<typeof import('./frontDoorRuntimeActionExecutor')>(), createFrontDoorActionExecute: (_actions: unknown, options?: { sessionMessageAuthoringInput?: () => unknown }) => {
        boundary.author = options?.sessionMessageAuthoringInput;
        return boundary.send;
    } }));
vi.mock('@/sync/api/session/sessionMessageInvocationApi', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/api/session/sessionMessageInvocationApi')>(), persistSessionEventMessage: boundary.line }));

const initial = storage.getState();
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>>;
beforeEach(async () => {
    boundary.send.mockReset().mockResolvedValue({ ok: true, result: { status: 'accepted', localId: 'sent' } });
    boundary.line.mockReset().mockResolvedValue(undefined);
    connection = await restoreServerAccountForTest({ serverUrl: 'https://lead-line.test', serverIdentityId: 'srv_lead_line', accountId: 'account',
        request: async () => new Response(null, { status: 404 }) });
    const serverId = connection.home.id;
    storage.setState({ sessions: Object.fromEntries([
        createSessionFixture({ id: 'lead', serverId }), createSessionFixture({ id: 'checkout', serverId, manager: { sessionId: 'lead' } }),
    ].map(session => [session.id, session])) });
});
afterEach(async () => { storage.setState(initial, true); await connection.dispose(); standardCleanup(); });

const write = (sessionId: string, options: Partial<SubmitSessionUserMessageOptions> = {}) => submitUiSessionMessage({} as SessionSubmitPort, {
    sessionId, serverId: connection.home.id, session: storage.getState().sessions[sessionId]!, text: 'Put the total at the very top.',
    configuredMode: 'agent_queue', resumeCapabilityOptions: { accountSettings: storage.getState().settings }, callerSurface: 'session_composer', ...options,
} as SubmitSessionUserMessageOptions);

it('says in the lead’s chat that the person wrote to a helper, from every place that sends a message', async () => {
    expect((await write('checkout')).type).toBe('success');
    await vi.waitFor(() => expect(boundary.line).toHaveBeenCalledOnce());
    expect(boundary.line.mock.calls[0]![0]).toMatchObject({ sessionId: 'lead', data: { sessionWorkEventV1: { kind: 'wrote', helpers: [{ sessionId: 'checkout' }] } } });
});

it('says nothing for a Session without a lead, a message to one of its Runs, or one the App sends by itself', async () => {
    await write('lead');
    await write('checkout', { recipient: { kind: 'execution_run', runId: 'run' } as SubmitSessionUserMessageOptions['recipient'] });
    await write('checkout', { hostAdmissionOrigin: 'voice' } as Partial<SubmitSessionUserMessageOptions>);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(boundary.line).not.toHaveBeenCalled();
});

it('sends a message to a helper the composer knows by name', async () => {
    await write('checkout', { recipient: { kind: 'execution_run', runId: 'run', label: 'Count the cans' } });
    const sent = getActionSpec('session.message.send').inputSchema.safeParse(await boundary.author!());
    expect(sent.error?.issues).toBeUndefined();
    expect(sent.data).toMatchObject({ recipient: { kind: 'execution_run', runId: 'run' } });
});
