import { expect, it, vi } from 'vitest';

const { createBundledPluginPublicationFsFixture } = await vi.hoisted(async () =>
    import('@/plugins/projection/registry/builtIn/locators.testkit'));
vi.mock('node:fs', async importOriginal => {
    const actual = await importOriginal<typeof import('node:fs')>();
    return createBundledPluginPublicationFsFixture(actual);
});

import { withSessionInputRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { PendingRequestedActionV1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { resolveExecutionRunInteractionAffordances, type ExecutionRunPublicState, type ExecutionRunResultContractV1 } from '@happier-dev/protocol';
import { OTHER_DEVICE_HEADER, withAdmittedSessionRun, type AdmittedSessionRunFixture } from './testkit/admittedSessionRun.composed';
import { createNativeSessionBoundary } from './testkit/nativeSessionContext';

type RequestedAction = Extract<PendingRequestedActionV1, { v: 1 }>['kind'];

/**
 * A handed-off task works on in the background of a Session while the person writes to it.
 * The message takes the person's whole way: Home's Pending queue for this Run, the Session client that
 * claims from it, the Run host and its bounded loop. Only Home's sockets and the Agent's SDK are stood in for.
 */
async function withHandedOffTask(
    options: Readonly<{ steer?: true; startedBy?: string; resultContract?: ExecutionRunResultContractV1;
        scheduleAcceptance?: Parameters<typeof createNativeSessionBoundary>[1]; onSteerRefused?: () => void }>,
    run: (task: Readonly<{
        native: ReturnType<typeof createNativeSessionBoundary>;
        fixture: AdmittedSessionRunFixture;
        runId: string;
        send(text: string, action?: RequestedAction): Promise<void>;
        /** The Run states told to every open App since the start, oldest first. */
        published: readonly ExecutionRunPublicState[];
        rows(): Promise<ReadonlyArray<Readonly<{ localId: string; deliveryStatus: Readonly<{ status: string; reason?: string }> }>>>;
        accepted(localId: string): Promise<void>;
        readRun(): ReturnType<NonNullable<AdmittedSessionRunFixture['bridge']>['getPublic']>;
        waitForEnd(): Promise<void>;
    }>) => Promise<void>,
): Promise<void> {
    const published: ExecutionRunPublicState[] = [];
    await withAdmittedSessionRun({ parentRuntime: true, directOwner: true, verifiedRunPendingSender: 'authenticatedAccount',
        observePublicRunState: state => published.push(state),
        ...(options.steer ? { steer: true } : {}), run: async fixture => {
            const bridge = fixture.bridge;
            if (!bridge) throw new Error('Expected the attached Session Run owner');
            const native = createNativeSessionBoundary(undefined, options.scheduleAcceptance);
            fixture.nativeOpen.mockImplementation(async request => {
                const runtime = await native.open(request);
                return options.onSteerRefused ? { ...runtime, async send(input) {
                    if (input.delivery.kind !== 'steer') return await runtime.send(input);
                    options.onSteerRefused?.();
                    return { status: 'rejected', retryable: false, diagnostic: { code: 'fixture_steer_refused', severity: 'warning' } };
                } } : runtime;
            });
            // The same registration the Session client makes for its Run host.
            const unsubscribe = fixture.session.subscribeExecutionRunPendingTarget(id => bridge.reconcilePendingExecutionRunTarget(id));
            const { runId } = await fixture.start({ instructions: 'Tidy the release notes.', intent: 'delegate',
                runClass: 'bounded', ioMode: 'streaming', retentionPolicy: 'ephemeral', permissionMode: 'workspace_write',
                ...(options.resultContract ? { resultContract: options.resultContract } : {}),
                actionRequestAttributionV1: { requestRef: 'start', requester: { serverId: 'srv_admitted_home', accountId: options.startedBy ?? 'alice' },
                    persona: { serverId: 'srv_admitted_home', sessionId: fixture.session.sessionId }, origin: null } });
            const pendingUrl = `${fixture.serverHttpBaseUrl}/v2/sessions/${fixture.session.sessionId}/execution-runs/${runId}/pending`;
            const headers = { authorization: `Bearer ${fixture.credentials.token}`, 'content-type': 'application/json',
                [OTHER_DEVICE_HEADER]: '1' };
            try {
                await vi.waitFor(() => expect(native.inputs).toHaveLength(1), { timeout: 30_000 });
                await run({ native, fixture, runId, published,
                    async send(text, action = 'enqueue') {
                        const response = await fetch(pendingUrl, { method: 'POST', headers, body: JSON.stringify({ v: 1, localId: text,
                            targetMachineId: fixture.requesterWorkAttributionV1.machineId, requestedAction: { v: 1, kind: action },
                            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text },
                                meta: withSessionInputRequestV1({}, { v: 1, producer: 'happierApp', caller: { kind: 'host' }, permission: {} }) } } }) });
                        expect(response.status, await response.text()).toBe(200);
                    },
                    rows: async () => (await (await fetch(pendingUrl, { headers })).json()).pending,
                    accepted: async localId => await vi.waitFor(async () => expect(
                        await fixture.session.readDurableProviderInputAcceptanceV1(localId, runId)).toBe('accepted')),
                    readRun: () => bridge.getPublic(runId),
                    waitForEnd: async () => { await bridge.waitForTerminal(runId); },
                });
            } finally {
                unsubscribe();
                await bridge.stop(runId);
            }
        } });
}

const answer = (summary: string) => JSON.stringify({ summary, deliverables: [] });

it('handles waiting messages in order after the current turn, before the task counts as finished', { timeout: 90_000 }, async () => {
    await withHandedOffTask({}, async task => {
        await task.send('mention the fix');
        await task.send('keep it short');
        // Both still wait in the person's queue, where they can be read, edited or withdrawn.
        expect(await task.rows()).toMatchObject([{ localId: 'mention the fix', deliveryStatus: { status: 'queued' } },
            { localId: 'keep it short', deliveryStatus: { status: 'queued' } }]);
        expect(task.native.inputs).toHaveLength(1);

        task.native.complete(answer('First draft.'));
        await vi.waitFor(() => expect(task.native.inputs).toHaveLength(2), { timeout: 10_000 });
        expect(task.native.inputs[1]).toMatchObject({ inputIds: ['mention the fix'],
            input: { text: expect.stringContaining('mention the fix') } });
        expect(task.readRun()).toMatchObject({ status: 'running' });
        await task.accepted('mention the fix');

        task.native.complete(answer('Second draft.'));
        await vi.waitFor(() => expect(task.native.inputs).toHaveLength(3), { timeout: 10_000 });
        expect(task.native.inputs[2]).toMatchObject({ inputIds: ['keep it short'] });
        await task.accepted('keep it short');

        task.native.complete(answer('Short draft.'));
        await task.waitForEnd();
        expect(task.readRun()).toMatchObject({ status: 'succeeded' });
        expect(task.fixture.bridge!.get(task.runId)).toMatchObject({ summary: 'Short draft.' });
        // The result stays the Agent's own; no further turn was spent on repairing its form.
        expect(task.native.inputs).toHaveLength(3);
        expect(await task.rows()).toEqual([]);
    });
});

it('waits for the added turn when the Agent acknowledges delivery before emitting acceptance', { timeout: 90_000 }, async () => {
    let acceptFollowUp: (() => void) | undefined;
    await withHandedOffTask({ scheduleAcceptance: (input, accept) => {
        if (input.inputIds.includes('mention the fix')) acceptFollowUp = accept;
        else accept();
    } }, async task => {
        await task.send('mention the fix');
        task.native.complete(answer('First draft.'));
        await task.native.waitForInputs(2);
        // The Agent has acknowledged the command but has supplied no user anchor or output for it yet.
        await vi.waitFor(() => expect(task.readRun()).toMatchObject({ status: 'running', turnInFlight: true }));
        acceptFollowUp!();
        await task.accepted('mention the fix');
        task.native.complete(answer('The fix is mentioned.'));
        await task.waitForEnd();
        expect(task.fixture.bridge!.get(task.runId)).toMatchObject({ status: 'succeeded', summary: 'The fix is mentioned.' });
    });
});

it.each(['steer_if_active', 'steer_now'] as const)('gives an added message to the working Agent (%s)', { timeout: 90_000 }, async action => {
    await withHandedOffTask({ steer: true }, async task => {
        await task.send('also check the links', action);
        await vi.waitFor(() => expect(task.native.inputs).toHaveLength(2), { timeout: 10_000 });
        expect(task.native.inputs[1]).toMatchObject({ inputIds: ['also check the links'], delivery: { kind: 'steer' } });
        await task.accepted('also check the links');
        task.native.complete(answer('Links checked.'));
        await task.waitForEnd();
        expect(task.readRun()).toMatchObject({ status: 'succeeded' });
        expect(task.native.inputs).toHaveLength(2);
    });
});

it('lets an added message wait when the Agent cannot take it while working', { timeout: 90_000 }, async () => {
    await withHandedOffTask({}, async task => {
        await task.send('also check the links', 'steer_if_active');
        expect(await task.rows()).toMatchObject([{ deliveryStatus: { status: 'queued' } }]);
        task.native.complete(answer('First draft.'));
        await vi.waitFor(() => expect(task.native.inputs).toHaveLength(2), { timeout: 10_000 });
        expect(task.native.inputs[1]).toMatchObject({ inputIds: ['also check the links'], delivery: { kind: 'newTurn' } });
        await task.accepted('also check the links');
        task.native.complete(answer('Links checked.'));
        await task.waitForEnd();
        expect(task.readRun()).toMatchObject({ status: 'succeeded' });
    });
});

it('refuses "Steer now" with its reason when the Agent cannot take it while working', { timeout: 90_000 }, async () => {
    await withHandedOffTask({}, async task => {
        await task.send('also check the links', 'steer_now');
        await vi.waitFor(async () => expect(await task.rows()).toMatchObject([{ localId: 'also check the links',
            deliveryStatus: { status: 'blocked', reason: 'steering_unavailable' } }]), { timeout: 10_000 });
        task.native.complete(answer('First draft.'));
        await task.waitForEnd();
        expect(task.readRun()).toMatchObject({ status: 'succeeded' });
        expect(task.native.inputs).toHaveLength(1);
    });
});

it('gives an added message its own turn when the Agent works for somebody else', { timeout: 90_000 }, async () => {
    await withHandedOffTask({ steer: true, startedBy: 'bob' }, async task => {
        await task.send('also check the links', 'steer_if_active');
        await vi.waitFor(async () => expect(await task.rows()).toMatchObject([{ deliveryStatus: { status: 'delivering' } }]));
        expect(task.native.inputs).toHaveLength(1);
        task.native.complete(answer('First draft.'));
        await vi.waitFor(() => expect(task.native.inputs).toHaveLength(2), { timeout: 10_000 });
        expect(task.native.inputs[1]).toMatchObject({ inputIds: ['also check the links'], delivery: { kind: 'newTurn' } });
        await task.accepted('also check the links');
        task.native.complete(answer('Links checked.'));
        await task.waitForEnd();
        expect(task.readRun()).toMatchObject({ status: 'succeeded' });
        expect(await task.rows()).toEqual([]);
    });
});

it('refuses an explicit steer when the working turn belongs to somebody else', { timeout: 90_000 }, async () => {
    await withHandedOffTask({ steer: true, startedBy: 'bob' }, async task => {
        await task.send('also check the links', 'steer_now');
        await vi.waitFor(async () => expect(await task.rows()).toMatchObject([{ localId: 'also check the links',
            deliveryStatus: { status: 'blocked' } }]), { timeout: 10_000 });
        task.native.complete(answer('First draft.'));
        await task.waitForEnd();
        expect(task.readRun()).toMatchObject({ status: 'succeeded' });
        expect(task.native.inputs).toHaveLength(1);
    });
});

it.each(['Stop', 'turn failure'] as const)('returns a refused implicit steer as not sent after %s', { timeout: 90_000 }, async end => {
    let reportRefusal!: () => void;
    const refused = new Promise<void>(resolve => { reportRefusal = resolve; });
    await withHandedOffTask({ steer: true, onSteerRefused: reportRefusal }, async task => {
        await task.send('also check the links', 'steer_if_active');
        await refused;
        expect(await task.rows()).toMatchObject([{ localId: 'also check the links', deliveryStatus: { status: 'delivering' } }]);
        if (end === 'Stop') await task.fixture.bridge!.stop(task.runId);
        else task.native.fail();
        await task.waitForEnd();
        expect(task.readRun()).toMatchObject({ status: end === 'Stop' ? 'cancelled' : 'failed' });
        await vi.waitFor(async () => expect(await task.rows()).toMatchObject([{ localId: 'also check the links',
            deliveryStatus: { status: 'blocked', reason: 'provider_rejected_before_acceptance' } }]), { timeout: 10_000 });
        expect(task.native.inputs).toHaveLength(1);
    });
});

it('stops the turn for a message that must go now', { timeout: 90_000 }, async () => {
    await withHandedOffTask({}, async task => {
        await task.send('later please');
        await task.send('wrong file, use the changelog', 'send_now');
        await vi.waitFor(() => expect(task.native.inputs).toHaveLength(2), { timeout: 10_000 });
        expect(task.native.inputs[1]).toMatchObject({ inputIds: ['wrong file, use the changelog'], delivery: { kind: 'newTurn' },
            input: { text: expect.stringContaining('wrong file, use the changelog') } });
        await task.accepted('wrong file, use the changelog');
        expect(await task.rows()).toMatchObject([{ localId: 'later please', deliveryStatus: { status: 'queued' } }]);
        task.native.complete(answer('Changelog done.'));
        await vi.waitFor(() => expect(task.native.inputs).toHaveLength(3), { timeout: 10_000 });
        expect(task.native.inputs[2]).toMatchObject({ inputIds: ['later please'] });
        await task.accepted('later please');
        task.native.complete(answer('All done.'));
        await task.waitForEnd();
        expect(task.readRun()).toMatchObject({ status: 'succeeded' });
    });
});

it('refuses a message to a finished task where the person sees it', { timeout: 90_000 }, async () => {
    await withHandedOffTask({}, async task => {
        task.native.complete(answer('Done.'));
        await task.waitForEnd();
        await task.send('one more thing');
        await vi.waitFor(async () => expect(await task.rows()).toMatchObject([{ localId: 'one more thing',
            deliveryStatus: { status: 'blocked', reason: 'session_input_target_unavailable' } }]), { timeout: 10_000 });
        expect(task.native.inputs).toHaveLength(1);
        expect(resolveExecutionRunInteractionAffordances(task.readRun())).toMatchObject({ canSend: false });
    });
});

it('tells an App that is already open that the started task takes messages', { timeout: 90_000 }, async () => {
    await withHandedOffTask({}, async task => {
        await vi.waitFor(() => expect(resolveExecutionRunInteractionAffordances(task.readRun())).toMatchObject({ canSend: true }));
        expect(resolveExecutionRunInteractionAffordances(task.published.at(-1)!)).toMatchObject({ canSend: true });
    });
});

it.each(['before', 'while'] as const)('answers a message sent %s the computer has lost its Home, though the first answer ends meanwhile', { timeout: 180_000 }, async sent => {
    await withHandedOffTask({}, async task => {
        if (sent === 'before') await task.send('also check the links');
        const reconnect = task.fixture.loseHome();
        if (sent === 'while') await task.send('also check the links');
        task.native.complete(answer('First draft.'));
        await new Promise(resolve => setTimeout(resolve, 3_000));
        expect(task.readRun()).toMatchObject({ status: 'running' });
        expect(task.native.inputs).toHaveLength(1);
        reconnect();
        await vi.waitFor(() => expect(task.native.inputs).toHaveLength(2), { timeout: 90_000 });
        expect(task.native.inputs[1]).toMatchObject({ inputIds: ['also check the links'] });
        // The Run is not over while the Agent works on the message.
        await new Promise(resolve => setTimeout(resolve, 2_000));
        expect(task.readRun()).toMatchObject({ status: 'running' });
        await task.accepted('also check the links');
        task.native.complete(answer('Links checked.'));
        await task.waitForEnd();
        expect(task.fixture.bridge!.get(task.runId)).toMatchObject({ status: 'succeeded', summary: 'Links checked.' });
        expect(await task.rows()).toEqual([]);
    });
});

it('answers a message when the connection broke while the Home handed it out, though the first answer had ended', { timeout: 180_000 }, async () => {
    await withHandedOffTask({}, async task => {
        await task.send('also check the links');
        const reconnect = task.fixture.loseHome('onClaim');
        task.native.complete(answer('First draft.'));
        await vi.waitFor(async () => expect(await task.rows()).toMatchObject([{ deliveryStatus: { status: 'delivering' } }]));
        reconnect();
        // The Home hands the same message out again.
        await vi.waitFor(() => expect(task.native.inputs).toHaveLength(2), { timeout: 90_000 });
        expect(task.native.inputs[1]).toMatchObject({ inputIds: ['also check the links'] });
        await task.accepted('also check the links');
        task.native.complete(answer('Links checked.'));
        await task.waitForEnd();
        expect(task.fixture.bridge!.get(task.runId)).toMatchObject({ status: 'succeeded', summary: 'Links checked.' });
        expect(await task.rows()).toEqual([]);
    });
});

it.each([
    { cut: 'before the Home handed it out', when: undefined },
    { cut: 'while the Home handed it out', when: 'onClaim' as const },
])('gives a message back once the Home answers again, when the task was stopped meanwhile (cut $cut)', { timeout: 180_000 }, async ({ when }) => {
    await withHandedOffTask({}, async task => {
        await task.send('also check the links');
        const reconnect = task.fixture.loseHome(when);
        if (when) {
            task.native.complete(answer('First draft.'));
            await vi.waitFor(async () => expect(await task.rows()).toMatchObject([{ deliveryStatus: { status: 'delivering' } }]));
        }
        await task.fixture.bridge!.stop(task.runId);
        await vi.waitFor(() => expect(task.readRun()).toMatchObject({ status: 'cancelled' }), { timeout: 30_000 });
        reconnect();
        await vi.waitFor(async () => expect(await task.rows()).toMatchObject([{ localId: 'also check the links',
            deliveryStatus: { status: 'blocked', reason: 'session_input_target_unavailable' } }]), { timeout: 90_000 });
        expect(task.native.inputs).toHaveLength(1);
    });
});

it('offers no message box for a task that owes one fixed answer, and refuses a message at once', { timeout: 90_000 }, async () => {
    await withHandedOffTask({ resultContract: { kind: 'text' } }, async task => {
        expect(resolveExecutionRunInteractionAffordances(task.readRun())).toMatchObject({ canSend: false, canSteer: false });
        await task.send('one more thing');
        await vi.waitFor(async () => expect(await task.rows()).toMatchObject([{ localId: 'one more thing',
            deliveryStatus: { status: 'blocked', reason: 'session_input_target_unavailable' } }]), { timeout: 10_000 });
        expect(task.readRun()).toMatchObject({ status: 'running' });
        expect(task.native.inputs).toHaveLength(1);
    });
});

it('refuses messages still waiting when the person stops the task', { timeout: 90_000 }, async () => {
    await withHandedOffTask({}, async task => {
        await task.send('never read');
        expect(await task.rows()).toMatchObject([{ deliveryStatus: { status: 'queued' } }]);
        await task.fixture.bridge!.stop(task.runId);
        await vi.waitFor(async () => expect(await task.rows()).toMatchObject([{ localId: 'never read',
            deliveryStatus: { status: 'blocked', reason: 'session_input_target_unavailable' } }]), { timeout: 10_000 });
        expect(task.native.inputs).toHaveLength(1);
    });
});
