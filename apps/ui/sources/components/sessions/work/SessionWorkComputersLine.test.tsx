import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { pressTestInstanceAsync, renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineFixture, createMachineMetadataFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { readSessionWorkStatusFacts } from '@/components/work/status/sessionWorkStatusFacts';
import { installSessionSubagentCommonModuleMocks } from '@/components/sessions/agents/sessionSubagentTestHelpers';

import type { SessionWorkSources } from './sessionWorkSources';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// The Home's answer to a change of the limit: held back until the test lets it through.
const front = vi.hoisted(() => ({ sent: [] as unknown[], answers: [] as (() => void)[] }));
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', () => ({
    createFrontDoorActionExecute: () => (actionId: string, input: { limit: number | null }) => {
        if (actionId === 'session.work_capacity.set') front.sent.push(input.limit);
        return new Promise(resolve => front.answers.push(() => resolve({ ok: true, result: {} })));
    },
}));
installSessionSubagentCommonModuleMocks({
    text: async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: (key, params) => `${key} ${JSON.stringify(params ?? {})}` }),
    storage: () => vi.importActual<typeof import('@/sync/domains/state/storage')>('@/sync/domains/state/storage'),
});
afterEach(standardCleanup);

const HOME = 'home-1';

describe('SessionWorkComputersLine', () => {
    it('says how many work on each computer, and of several presses sends the first and the last number', async () => {
        const { SessionWorkComputersLine } = await import('./SessionWorkComputersLine');
        const { SessionWorkSourcesProvider } = await import('./sessionWorkSources');
        const { projectWork } = await import('./workProjection');
        const { storage } = await import('@/sync/domains/state/storageStore');
        storage.getState().applyMachines(['Workshop Mini', 'Shop computer'].map((displayName, index) =>
            createMachineFixture({ id: `machine-${index}`, metadata: createMachineMetadataFixture({ host: `host-${index}`, displayName }) })), true, { sourceServerId: HOME });
        const report = (id: string, machineId: string, working: boolean) => ({
            sessionId: id, managerSessionId: 'lead', title: id, agentId: 'codex', facts: [], machineId, stalled: false, archived: false,
            statusFacts: readSessionWorkStatusFacts(createSessionListRenderableSessionFixture({ id, active: working, thinking: working,
                ...(working ? { latestTurnStatus: 'in_progress' as const } : { latestTurnStatus: 'completed' as const }) }), Date.now()),
        });
        const projection = projectWork({
            sessionId: 'lead', serverId: HOME, accountId: 'account-1', agentEntries: [], workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(),
            reportSessions: [report('a', 'machine-0', true), report('b', 'machine-1', true), report('c', 'machine-1', true), report('d', 'machine-0', false)],
            describeAgentStatus: entry => entry.status, describeProgress: () => '',
        });
        const operationBinding = { scope: { serverId: HOME, accountId: 'account-1' }, isCurrent: () => true };
        const draw = (workLimit: number | null) => (
            <SessionWorkSourcesProvider value={{ sessionId: 'lead', serverId: HOME, projection, operationBinding, workLimit } as unknown as SessionWorkSources}>
                <SessionWorkComputersLine projection={projection} size="page" />
            </SessionWorkSourcesProvider>
        );
        const screen = await renderScreen(draw(null));
        const label = (id: string) => screen.findByTestId(`session-work-computer:${id}`)!.props.accessibilityLabel;
        expect(label('machine-0')).toContain('"n":"1"');
        expect(label('machine-1')).toContain('"n":"2"');
        const limit = () => String(screen.findByTestId('session-work-computers-limit')!.props.children);
        expect(limit()).toBe('3');

        for (let press = 0; press < 3; press += 1) await pressTestInstanceAsync(screen.findByTestId('session-work-computers-more')!);
        expect(limit()).toBe('6');
        expect(front.sent).toEqual([4]);
        front.answers.shift()!();
        await vi.waitFor(() => expect(front.sent).toEqual([4, 6]));
        front.answers.shift()!();

        // The Session's own number wins once it says one.
        await screen.update(draw(5));
        expect(limit()).toBe('5');
        await screen.unmount();
    }, 180_000);
});
