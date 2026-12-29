import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { pressTestInstanceAsync, renderScreen, standardCleanup } from '@/dev/testkit';
import { installSessionSubagentCommonModuleMocks } from '@/components/sessions/agents/sessionSubagentTestHelpers';
import { NO_SESSION_AGENT_ACTIVITY_ATTENTION, type AgentActivityEntry } from '@/sync/domains/session/agentActivity';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

installSessionSubagentCommonModuleMocks({
    storage: () => vi.importActual<typeof import('@/sync/domains/state/storage')>('@/sync/domains/state/storage'),
});
afterEach(standardCleanup);

const agent = (id: string, status: AgentActivityEntry['status']): AgentActivityEntry => ({
    id, status, title: id, kind: 'subagent', metaDetail: null, startedAtMs: null, endedAtMs: null,
    provenance: 'local', detailState: 'loaded', parentId: null, runId: null, sidechainId: null,
    subagentId: id, attentionKinds: NO_SESSION_AGENT_ACTIVITY_ATTENTION,
});

describe('SessionWorkBoard', () => {
    it('stacks only the groups that hold work, keeps the lasting columns on a wide page, and opens the pressed work', async () => {
        const { SessionWorkBoard } = await import('./SessionWorkBoard');
        const { projectWork } = await import('./workProjection');
        const projection = projectWork({
            sessionId: 'lead', reportSessions: [], workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(),
            agentEntries: [agent('live', 'running'), agent('asks', 'waiting'), agent('broke', 'failed')],
            describeAgentStatus: entry => entry.status, describeProgress: () => '',
        });
        const onOpenItem = vi.fn();
        const screen = await renderScreen(<SessionWorkBoard projection={projection} layout="stacked" onOpenItem={onOpenItem} />);
        const text = () => screen.getTextContent();
        expect(['needs_you', 'working', 'stopped'].map(group => text().indexOf(`workStatus.pieces.${group}`)).every(index => index >= 0)).toBe(true);
        expect(text()).not.toContain('workStatus.pieces.done');

        const asks = projection.agents.find(item => item.title === 'asks')!;
        await pressTestInstanceAsync(screen.findByTestId(`session-work-board-card:${asks.key}`)!);
        expect(onOpenItem).toHaveBeenCalledWith(asks);

        await screen.update(<SessionWorkBoard projection={projection} layout="columns" onOpenItem={onOpenItem} />);
        expect(text()).toContain('workStatus.pieces.done');
        expect(text()).not.toContain('workStatus.pieces.can_start');
        await screen.unmount();
    }, 180_000);
});
