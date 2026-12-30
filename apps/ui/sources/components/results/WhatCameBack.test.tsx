import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createSessionFixture, pressTestInstanceAsync, renderScreen, standardCleanup } from '@/dev/testkit';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { t } from '@/text';
import { WhatCameBack } from './WhatCameBack';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

afterEach(standardCleanup);

describe('WhatCameBack', () => {
    it.each([
        ['answers that it could not', async (): Promise<boolean> => false],
        ['fails', async (): Promise<boolean> => { throw new Error('PRIVATE_CAUSE'); }],
    ] as const)('says a result is unavailable when opening it %s, and opens it on the next press', async (_case, first) => {
        const onOpen = vi.fn<() => Promise<boolean>>().mockImplementationOnce(first).mockResolvedValue(true);
        const screen = await renderScreen(<WhatCameBack items={[{ key: 'page', testID: 'result', onOpen,
            reference: { kind: 'preview_url', url: 'https://preview.example.test/sale' } }]} />);

        await pressTestInstanceAsync(screen.findHostByTestId('result'));
        expect(screen.getTextContent()).toContain(t('common.unavailable'));
        expect(screen.getTextContent()).not.toContain('PRIVATE_CAUSE');

        await pressTestInstanceAsync(screen.findHostByTestId('result'));
        expect(screen.getTextContent()).not.toContain(t('common.unavailable'));
        expect(onOpen).toHaveBeenCalledTimes(2);
    });

    it('tells results of one name apart by the conversation they came back to and their age', async () => {
        const page = { kind: 'artifact', artifactId: 'page', title: 'Weekend itinerary', mime: 'text/html' } as const;
        const { storage } = await import('@/sync/domains/state/storageStore');
        storage.setState({ sessionListRowsByServerId: { home: Object.fromEntries(['Weekend plans', 'Weekend work'].map((name, index) =>
            [`lead-${index}`, buildSessionListRenderableFromSession(createSessionFixture({
                id: `lead-${index}`, serverId: 'home', metadata: { path: '/repo', host: 'dev', name },
            }))])) } });
        const screen = await renderScreen(<WhatCameBack items={[0, 1].map(index => ({
            key: `result-${index}`, testID: `result-${index}`, reference: page, onOpen: () => true,
            cameBack: { at: Date.now() - 3_600_000, to: { serverId: 'home', sessionId: `lead-${index}` } },
        }))} />);

        const facts = [0, 1].map(index => screen.getTextContent(screen.findByTestId(`result-${index}:fact`)!));
        expect(facts[0]).toContain('Weekend plans');
        expect(facts[1]).toContain('Weekend work');
    });
});
