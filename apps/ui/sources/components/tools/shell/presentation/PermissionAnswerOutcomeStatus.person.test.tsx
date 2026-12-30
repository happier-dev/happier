import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
});

// Credentials, HTTP and the socket are the genuine boundaries; the Home authority and People read stay real.
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();

const ANOTHER_PERSON = 'detailPages.approval.requester.anotherPerson';

describe('who answered a permission request', () => {
    beforeEach(async () => { await homes.reset(); });
    afterEach(standardCleanup);

    async function answeredBy(decisionActor: React.ComponentProps<
        typeof import('./ToolOutcomeStatus').PermissionAnswerOutcomeStatus>['permission']['decisionActor'], plan = false) {
        const { PermissionAnswerOutcomeStatus, PlanAnswerWords } = await import('./ToolOutcomeStatus');
        // The Session lives on a Home that isn't the focused one, so only that Home can name its people.
        await homes.addHome({ name: 'Focused', serverUrl: 'https://answer-focused.test', accountId: 'carol', currentAccount: true });
        const serverId = await homes.addHome({ name: 'Session', serverUrl: 'https://answer-session.test', accountId: 'alex',
            currentAccount: true, active: false });
        homes.answer(serverId, '/v1/user/profiles', { select: (input) => ({ body: {
            users: (input as { ids: string[] }).ids.filter(id => id === 'sam').map(id => ({ id, name: 'Sam Rivera', firstName: 'Sam',
                lastName: null, avatar: null, username: 'sam', bio: null, badges: [], status: 'none', publicKey: null })),
        } }) });
        const permission = {
            id: 'p1', status: 'approved' as const, decisionActor,
            nativeChoices: { requirementId: 'r1', source: 'native-test', choices: [{ id: 'once', label: 'Run this command',
                decision: 'approved' as const, scope: 'once' as const, response: { approved: true as const } }] },
            nativeChoice: { requirementId: 'r1', choiceId: 'once' },
        };
        const screen = await renderScreen(plan
            ? <PlanAnswerWords serverId={serverId} permission={permission} planAnswer={{ label: 'Started', glyph: 'check', own: 'you started it' }} />
            : <PermissionAnswerOutcomeStatus serverId={serverId} permission={permission} />);
        if (plan) return () => screen.getTextContent();
        return () => screen.findByTestId('tool-timeline-row-native-answer')?.props.accessibilityLabel as string | undefined;
    }
    const settles = (label: () => string | undefined, expected: string) =>
        act(async () => { await vi.waitFor(() => expect(label()).toBe(expected)); });

    it('names a colleague the Session Home shows to the viewer', async () => {
        await settles(await answeredBy({ kind: 'accountUser', accountId: 'sam', relationship: 'sharedApprover' }), 'Run this command · Sam Rivera');
    });

    it('keeps the generic label for somebody the Home does not name', async () => {
        await settles(await answeredBy({ kind: 'accountUser', accountId: 'stranger', relationship: 'sharedApprover' }),
            `Run this command · ${ANOTHER_PERSON}`);
    });

    it('still says You for the viewer', async () => {
        await settles(await answeredBy({ kind: 'accountUser', accountId: 'alex', relationship: 'owner' }),
            'Run this command · message.accountActorYou');
    });

    it('says on a started plan that the viewer started it, and names anybody else', async () => {
        await settles(await answeredBy({ kind: 'accountUser', accountId: 'alex', relationship: 'owner' }, true), 'you started it');
        await standardCleanup();
        await homes.reset();
        await settles(await answeredBy({ kind: 'accountUser', accountId: 'sam', relationship: 'sharedApprover' }, true), 'Started · Sam Rivera');
    });
});
