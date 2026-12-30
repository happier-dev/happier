import * as React from 'react';
import { act } from 'react-test-renderer';
import { JSDOM } from 'jsdom';
import { expect, it, vi } from 'vitest';

import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { KeepStack } from './KeepStack';

// Select the browser entry point that Metro uses on web.
vi.mock('@/components/ui/storyDeck/StoryDeckKeyboardShortcuts', () =>
  import('@/components/ui/storyDeck/StoryDeckKeyboardShortcuts.web'),
);


const items = [
    { id: 'relay', title: 'Update the relay', subtitle: 'Dev machine' },
    { id: 'notes', title: 'Draft the release notes', subtitle: 'Dev machine' },
];

it.each([
    ['ArrowRight', 'keep'],
    ['Enter', 'keep'],
    ['ArrowLeft', 'letGo'],
] as const)('decides only one Session per press of %s', async (key, decision) => {
    const firstWrite = createDeferred<{ ok: true }>();
    const kept: string[] = [];
    const letGo: string[] = [];
    const { window } = new JSDOM('');
    vi.stubGlobal('window', window);
    const send = (repeat: boolean) => act(async () => {
        window.dispatchEvent(new window.KeyboardEvent('keydown', { key, repeat, cancelable: true }));
    });
    const selected = decision === 'keep' ? kept : letGo;
    const screen = await renderScreen(
        <KeepStack
            items={items}
            onKeep={(item) => { kept.push(item.id); return firstWrite.promise; }}
            onLetGo={(released) => { letGo.push(...released.map(item => item.id)); return firstWrite.promise; }}
            onComplete={() => {}}
        />,
    );
    try {
        await send(false);
        await send(true);
        expect(selected).toEqual(['relay']);
        await send(false);
        expect(selected).toEqual(['relay', 'notes']);
    } finally {
        await act(async () => { firstWrite.resolve({ ok: true }); });
        await screen.unmount();
        vi.unstubAllGlobals();
        window.close();
    }
});
