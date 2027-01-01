import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { publishMachineActivityForTest, publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { storage } from '@/sync/domains/state/storageStore';
import { t } from '@/text';

vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock());

import { DiscussionComposerCrew } from './DiscussionComposerCrew';

afterEach(standardCleanup);

const CREW = { crewId: 'shop', name: 'Shop crew', members: [
    { id: 'model:reader', sessionId: null, mark: null },
    { id: 'model:lead', sessionId: null, mark: null },
] };
const FACES = 'session-discussion-composer-crew:shop';

describe('a Crew behind the message field', () => {
    it('sleeps until it is asked, says so, and is asked with a press', async () => {
        const pressed: (readonly string[])[] = [];
        const onToggle = (ids: readonly string[]) => { pressed.push(ids); };
        const view = (askedIds: readonly string[], over: Partial<React.ComponentProps<typeof DiscussionComposerCrew>> = {}) => (
            <DiscussionComposerCrew crews={[CREW]} serverId="home" phone={false} askedIds={askedIds}
                answerableIds={new Set(['model:lead'])} onToggle={onToggle} {...over} />);
        const asleep = t('session.collaboration.discussion.controls.crewAsleep', { name: 'Shop crew' });
        const screen = await renderScreen(view([]));
        expect(screen.getTextContent()).toContain(asleep);
        await screen.pressByTestIdAsync(FACES);
        expect(pressed).toEqual([['model:reader', 'model:lead']]);
        // Asked, it has nothing left to say; To names who answers.
        await screen.update(view(['model:lead']));
        expect(screen.getTextContent()).not.toContain(asleep);
        expect(screen.findByTestId(FACES)?.props.accessibilityState).toMatchObject({ selected: true });
        // The message itself says whom it asks, or nobody in the Crew may answer.
        await screen.update(view([], { onToggle: undefined }));
        expect(screen.findByTestId(FACES)?.props.disabled).toBe(true);
        await screen.update(view([], { answerableIds: new Set() }));
        expect(screen.findByTestId(FACES)?.props.disabled).toBe(true);
    });
    it('says when it works and when its computer is off, and is asked again only while a computer answers', async () => {
        const now = Date.now();
        const machine = createMachineFixture({ id: 'mac', active: true, activeAt: now, presenceProtocolVersion: 1 });
        const session = createSessionFixture({ id: 'lead', serverId: 'home', active: true, activeAt: now, presence: 'online', thinking: true, thinkingAt: now,
            metadata: { machineId: 'mac', path: '/work', host: 'mac' } });
        const home = { serverId: 'home', accountId: 'me' };
        await publishMachineInventoryForTest(home, [machine]);
        storage.setState({ sessions: { lead: session } });
        const crew = { ...CREW, members: [{ id: 'session:lead', sessionId: 'lead', mark: null }, { id: 'model:not-started', sessionId: null, mark: null }] };
        const screen = await renderScreen(<DiscussionComposerCrew crews={[crew]} serverId="home" phone={false}
            askedIds={['session:lead']} answerableIds={new Set(['session:lead', 'model:not-started'])} onToggle={() => undefined} />);
        expect(screen.getTextContent()).toContain(t('session.collaboration.discussion.controls.crewWorking', { name: 'Shop crew' }));
        expect(screen.findByTestId(FACES)?.props.disabled).toBe(false);
        await act(async () => {
            storage.setState({ sessions: { lead: { ...session, active: false, thinking: false, presence: now } } });
            publishMachineActivityForTest(storage.getState().machineListByServerId.home ?? [], { active: false, activeAt: now });
        });
        expect(screen.getTextContent()).toContain(t('session.collaboration.discussion.controls.crewComputerOff'));
        expect(screen.findByTestId(FACES)?.props.disabled).toBe(true);
    });
});
