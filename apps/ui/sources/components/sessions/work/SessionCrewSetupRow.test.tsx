import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';

const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router }).module);

const { SessionCrewSetupRow } = await import('./SessionCrewSetupRow');

afterEach(() => {
    standardCleanup();
    router.push.mockClear();
});

describe('the Session Crew Setup row', () => {
    it('omits the value when the Session has no Crew or Subagents list', async () => {
        const session = createSessionFixture({ id: 'plain-session', serverId: 'work-home' });
        const screen = await renderScreen(<SessionCrewSetupRow session={session} serverId="work-home" />);
        expect(screen.findHostByTestId('session-setup-crew')).toBeNull();
    });

    it('shows the admitted Crew and opens the same Session’s Agents pane', async () => {
        const session = createSessionFixture({ id: 'release-session', serverId: 'work-home',
            metadataLayoutVersion: 1,
            ownerMetadataView: { path: '/repo', host: 'work', work: { sessionRolesV1: {
                overrides: {}, sessionRoles: {}, notes: '',
                crew: {
                    source: { kind: 'crew', crewId: 'release-id', crewName: 'Release crew', revision: { headerVersion: 1, bodyVersion: 1 } },
                    rows: [],
                },
            } } },
        });
        const screen = await renderScreen(<SessionCrewSetupRow session={session} serverId="work-home" />);
        expect(screen.getTextContent()).toContain('Release crew');
        await screen.pressByTestIdAsync('session-setup-crew');
        expect(router.push).toHaveBeenCalledOnce();
        expect(router.push.mock.calls[0]?.[0]).toMatch(/release-session.*(?:right=agents|\/agents)/u);
        expect(router.push.mock.calls[0]?.[0]).toContain('work-home');
    });
});
