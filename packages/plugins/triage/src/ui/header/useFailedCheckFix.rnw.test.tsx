// @vitest-environment jsdom
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { buildAgentTargetKeyV2 } from '@happier-dev/plugin-sdk/agents';
import { defineUiSurface, usePluginHostApi } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { TRIAGE_READ_SOURCE_SESSION_LINKS_ACTION_LOCAL_ID_V1 } from '@happier-dev/triage-protocol/v1';
import { createTriageEntrySessionStartController } from '../../sessions/entrySessionStartController.js';
import { TESTKIT_SOURCE_INSTANCE_ID, testkitEntryRef } from '../../corpus/testkit/observations.test-support.js';
import { TriageFailedCheckFixProvider, useTriageFailedCheckFixControl, useTriageFailedCheckFixOwner } from './useFailedCheckFix.js';

const entryRef = testkitEntryRef({ kindId: 'pull-request' });
const sourceInstanceId = TESTKIT_SOURCE_INSTANCE_ID;
const maker = { kind: 'agent', identity: { pluginId: 'happier.test-backend', localId: 'maker' } } as const;
const makerKey = buildAgentTargetKeyV2(maker);
const failure = {
    repository: 'github:42', pullRequestNumber: 23, head: 'failed-head',
    checks: [
        { id: 'check-2', name: 'Checkout', link: 'https://example.test/run/2', excerpt: 'Expected one item' },
        { id: 'check-1', name: 'Compile' },
    ],
};
let fixture: PluginUiTestkit | undefined;
afterEach(async () => { await fixture?.dispose(); fixture = undefined; });

async function mount({
    linked = [], working = false, send = vi.fn(async () => ({ status: 'accepted', localId: 'message' })),
}: {
    linked?: readonly string[]; working?: boolean; send?: ReturnType<typeof vi.fn>;
} = {}) {
    const openChoice = vi.fn(async (_seed: string) => null);
    let current: ReturnType<typeof useTriageFailedCheckFixControl> = null;
    function Control() {
        current = useTriageFailedCheckFixControl();
        return null;
    }
    const surface = defineUiSurface(() => {
        const host = usePluginHostApi();
        const owner = React.useMemo(() => createTriageEntrySessionStartController(host), [host]);
        React.useEffect(() => () => owner.dispose(), [owner]);
        const control = useTriageFailedCheckFixOwner({
            failure, entryRef, sourceInstanceId, action: { profileId: null },
            resolveAndStart: owner.getSnapshot().resolveAndStart, resolveChoice: openChoice,
        });
        return <TriageFailedCheckFixProvider value={control}><Control /></TriageFailedCheckFixProvider>;
    });
    fixture = await createPluginUiTestkit({
        identity: { instanceId: 'check-fix', mountNonce: 'check-fix' },
        authorPlugin: { id: 'happier.triage', version: '0.0.0' },
        surface, surfaceContext: createSurfaceContextFixture({
            accountScope: { serverId: 'home', accountId: 'reader' },
            preferredAgent: { targetKey: 'backend:configured', label: 'Configured Agent' },
        }),
        adapter: createPluginUiRnwSemanticSurfaceAdapter(),
        handlers: { async executeAction({ action, input }) {
            if (action === TRIAGE_READ_SOURCE_SESSION_LINKS_ACTION_LOCAL_ID_V1) {
                return { kind: 'complete', links: linked.map(sessionId => ({
                    entryRef, sourceInstanceId, sessionId, linkedAtMs: 1, displayPath: 'owner/repo#23',
                })), lanes: [{ source: entryRef.source, sourceInstanceId, displayLabel: 'GitHub',
                    kindIds: [entryRef.kindId], health: { kind: 'complete' } }] } as never;
            }
            if (action === 'session.status.get') {
                return { ok: true, session: { id: linked[0], createdAt: 1, updatedAt: 2, active: true,
                    activeAt: 2, encryption: null }, agentTarget: maker,
                    ...(working ? { awareness: { v: 1, sessionId: linked[0], lifecycle: 'active', runtime: 'working',
                        freshness: 'live', operational: { primary: 'working', reasons: ['working'] },
                        encryption: 'plain', availability: 'complete' } } : {}) } as never;
            }
            if (action === 'agents.backends.list') {
                return { items: [{ targetKey: makerKey, enabled: true, label: 'Maker Agent', agentTarget: maker }] } as never;
            }
            if (action === 'session.message.send') return await send(input) as never;
            throw new Error(`Unexpected Action ${String(action)}`);
        } },
    });
    await vi.waitFor(() => expect(current).toMatchObject({ phase: { kind: 'ready' } }));
    return { get: () => current!, send, openChoice };
}

describe('the mounted failed-check Fix control', () => {
    it('sends one grouped message on repeated presses and says the target is at work', async () => {
        const { get, send, openChoice } = await mount({ linked: ['maker'], working: true });
        await React.act(async () => { await Promise.all([get().run(), get().run()]); });
        expect(get().phase).toEqual({ kind: 'atWork' });
        await React.act(async () => { await get().run(); });
        expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            sessionId: 'maker',
            message: 'Fix these failed pull request checks.',
            forgeEvidence: {
                v: 1,
                items: [{
                    source: { kind: 'pullRequest', label: 'Failed pull request checks' },
                    author: { kind: 'unknown' },
                    text: expect.stringMatching(/failed-head[\s\S]*Compile[\s\S]*Checkout/),
                }],
            },
        }));
        expect(openChoice).not.toHaveBeenCalled();
    });

    it('names the Session agent and reports a send to an idle Session', async () => {
        const { get } = await mount({ linked: ['maker'] });
        expect(get().agentLabel).toBe('Maker Agent');
        await React.act(async () => { await get().run(); });
        expect(get().phase).toEqual({ kind: 'sent' });
    });

    it('uses the general Fix choice when several links have no proof and preserves the exact seed', async () => {
        const { get, send, openChoice } = await mount({ linked: ['first', 'second'] });
        expect(get().agentLabel).toBe('Configured Agent');
        await React.act(async () => { await get().run(); });
        expect(get().phase).toEqual({ kind: 'choiceNeeded', reason: 'maker_unread' });
        expect(openChoice).toHaveBeenCalledWith(expect.stringMatching(/failed-head[\s\S]*Expected one item/), expect.any(AbortSignal));
        expect(send).not.toHaveBeenCalled();
    });

    it('has a deliberate alternative for a resolved maker', async () => {
        const { get, send, openChoice } = await mount({ linked: ['maker'] });
        await React.act(async () => { await get().chooseAnother?.(); });
        expect(get().phase).toEqual({ kind: 'ready' });
        expect(openChoice).toHaveBeenCalledOnce();
        expect(send).not.toHaveBeenCalled();
    });

    it.each([
        ['runs on a computer that is not shared with the reader', async () => { throw new PluginError({ code: 'session_machine_not_shared', message: 'Not shared' }); }, 'session_machine_not_shared'],
        ['was archived after it was read', async () => ({ status: 'rejected', code: 'session_input_archived' }), 'session_input_archived'],
    ])('opens the general Fix choice when the maker %s', async (_case, refuse, reason) => {
        const { get, openChoice } = await mount({ linked: ['maker'], send: vi.fn(refuse) });
        await React.act(async () => { await get().run(); });
        expect(get().phase).toEqual({ kind: 'choiceNeeded', reason });
        expect(openChoice).toHaveBeenCalledOnce();
        expect(get().chooseAnother).toBeTypeOf('function');
    });

    it('starts nobody else when a retry is refused after an unconfirmed send', async () => {
        const send = vi.fn().mockResolvedValueOnce({ status: 'outcomeUnknown', localId: 'maybe', code: 'receipt_unavailable' })
            .mockResolvedValue({ status: 'rejected', code: 'session_input_target_unavailable' });
        const { get, openChoice } = await mount({ linked: ['maker'], send });
        await React.act(async () => { await get().run(); });
        await React.act(async () => { await get().run(); });
        expect(openChoice).not.toHaveBeenCalled();
        expect(get().phase).toEqual({ kind: 'failed', reason: 'session_input_target_unavailable', delivery: 'unknown' });
    });

    it('preserves an uncertain refusal and retries the same message in the same Session', async () => {
        const send = vi.fn().mockResolvedValue({ status: 'outcomeUnknown', localId: 'maybe', code: 'receipt_unavailable' });
        const { get, openChoice } = await mount({ linked: ['maker'], send });
        expect(get().chooseAnother).toBeTypeOf('function');
        await React.act(async () => { await get().run(); });
        expect(get().phase).toEqual({ kind: 'failed', reason: 'receipt_unavailable', delivery: 'unknown' });
        expect(get().chooseAnother).toBeUndefined();
        await React.act(async () => { await get().run(); });
        expect(send).toHaveBeenCalledTimes(2);
        expect(send.mock.calls[0]?.[0]).toEqual(send.mock.calls[1]?.[0]);
        expect(openChoice).not.toHaveBeenCalled();
    });
});
