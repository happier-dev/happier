// @vitest-environment jsdom
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { buildAgentTargetKeyV2 } from '@happier-dev/plugin-sdk/agents';
import { defineUiSurface, usePluginHostApi } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { TRIAGE_READ_SOURCE_SESSION_LINKS_ACTION_LOCAL_ID_V1 } from '@happier-dev/triage-protocol/v1';
import { TriageCommentFixProvider, useTriageCommentFix, type TriageCommentFixHostV1 } from '@happier-dev/triage-sources/ui';
import { createTriageEntrySessionStartController } from '../../sessions/entrySessionStartController.js';
import { TESTKIT_SOURCE_INSTANCE_ID, testkitEntryRef } from '../../corpus/testkit/observations.test-support.js';
import { useTriageCommentFixOwner } from './useCommentFix.js';

const entryRef = testkitEntryRef({ kindId: 'pull-request' });
const sourceInstanceId = TESTKIT_SOURCE_INSTANCE_ID;
const maker = { kind: 'agent', identity: { pluginId: 'happier.test-backend', localId: 'maker' } } as const;
const fix = {
    repository: 'github:42', pullRequestNumber: 23, head: 'commented-head', words: 'Please fix this comment.',
    comments: [{ id: 'thread-1', author: 'maya', text: 'Report bytes per file.', path: 'src/pump.ts', line: 42 }],
};
let fixture: PluginUiTestkit | undefined;
afterEach(async () => { await fixture?.dispose(); fixture = undefined; });

async function mount({ linked = [], send = vi.fn(async () => ({ status: 'accepted', localId: 'message' })) }: {
    linked?: readonly string[]; send?: ReturnType<typeof vi.fn>;
} = {}) {
    const openChoice = vi.fn(async () => null);
    const reads = vi.fn();
    let current: TriageCommentFixHostV1 | null = null;
    function Source() {
        current = useTriageCommentFix(true);
        return null;
    }
    const surface = defineUiSurface(() => {
        const host = usePluginHostApi();
        const starts = React.useMemo(() => createTriageEntrySessionStartController(host), [host]);
        React.useEffect(() => () => starts.dispose(), [starts]);
        const owner = useTriageCommentFixOwner({ entryRef, sourceInstanceId, resolveAndStart: starts.getSnapshot().resolveAndStart, resolveChoice: openChoice });
        return <TriageCommentFixProvider value={owner}><Source /></TriageCommentFixProvider>;
    });
    fixture = await createPluginUiTestkit({
        identity: { instanceId: 'comment-fix', mountNonce: 'comment-fix' },
        authorPlugin: { id: 'happier.triage', version: '0.0.0' },
        surface, surfaceContext: createSurfaceContextFixture({ accountScope: { serverId: 'home', accountId: 'reader' } }),
        adapter: createPluginUiRnwSemanticSurfaceAdapter(),
        handlers: { async executeAction({ action, input }) {
            if (action === TRIAGE_READ_SOURCE_SESSION_LINKS_ACTION_LOCAL_ID_V1) {
                reads();
                return { kind: 'complete', links: linked.map(sessionId => ({
                    entryRef, sourceInstanceId, sessionId, linkedAtMs: 1, displayPath: 'owner/repo#23',
                })), lanes: [{ source: entryRef.source, sourceInstanceId, displayLabel: 'GitHub',
                    kindIds: [entryRef.kindId], health: { kind: 'complete' } }] } as never;
            }
            if (action === 'session.status.get') {
                return { ok: true, session: { id: linked[0], createdAt: 1, updatedAt: 2, active: true, activeAt: 2, encryption: null }, agentTarget: maker } as never;
            }
            if (action === 'agents.backends.list') {
                return { items: [{ targetKey: buildAgentTargetKeyV2(maker), enabled: true, label: 'Maker Agent', agentTarget: maker }] } as never;
            }
            if (action === 'session.message.send') return await send(input) as never;
            throw new Error(`Unexpected Action ${String(action)}`);
        } },
    });
    await vi.waitFor(() => expect(reads).toHaveBeenCalled());
    return { get: () => current!, send, openChoice };
}

describe('the page\'s Fix for comments', () => {
    it('names the agent behind the pull request and sends it one message', async () => {
        const { get, send, openChoice } = await mount({ linked: ['maker'] });
        await vi.waitFor(() => expect(get().recipient?.label).toBe('Maker Agent'));
        await React.act(async () => { await expect(get().send(fix)).resolves.toEqual({ status: 'done' }); });
        expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: 'maker', message: fix.words,
            forgeEvidence: { v: 1, items: [expect.objectContaining({ text: expect.stringContaining('src/pump.ts:42') })] } }));
        expect(openChoice).not.toHaveBeenCalled();
    });

    it('opens the choice with the same words and comments while nobody is behind it', async () => {
        const { get, send, openChoice } = await mount();
        await React.act(async () => { await get().send(fix); });
        expect(openChoice).toHaveBeenCalledExactlyOnceWith(fix.words, expect.objectContaining({
            items: [expect.objectContaining({ text: expect.stringContaining('commented-head') })] }));
        expect(send).not.toHaveBeenCalled();
    });

    it('starts nobody else when a repeat is refused after an unconfirmed send', async () => {
        const send = vi.fn().mockResolvedValueOnce({ status: 'outcomeUnknown', localId: 'maybe', code: 'receipt_unavailable' })
            .mockResolvedValue({ status: 'rejected', code: 'session_input_target_unavailable' });
        const { get, openChoice } = await mount({ linked: ['maker'], send });
        for (let press = 0; press < 2; press++) {
            await React.act(async () => { await expect(get().send(fix)).resolves.toMatchObject({ status: 'uncertain', message: expect.stringMatching(/\S/) }); });
        }
        expect(send).toHaveBeenCalledTimes(2);
        expect(openChoice).not.toHaveBeenCalled();
    });
});
