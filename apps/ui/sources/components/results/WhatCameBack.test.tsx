import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createSessionFixture, pressTestInstanceAsync, renderScreen, standardCleanup } from '@/dev/testkit';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { t } from '@/text';
import { WhatCameBack } from './WhatCameBack';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

const HEADER = { title: 'Help article', mime: 'text/markdown', excerpt: 'How the spring sale works' };

let scope: Awaited<ReturnType<typeof activateStorageAccountScope>> | undefined;
afterEach(async () => {
    await act(async () => { scope?.dispose(); });
    scope = undefined;
    await standardCleanup();
});

describe('WhatCameBack', () => {
    it.each([
        ['answers that it could not', async (): Promise<boolean> => false],
        ['fails', async (): Promise<boolean> => { throw new Error('PRIVATE_CAUSE'); }],
    ] as const)('says a result is unavailable when opening it %s, and opens it on the next press', async (_case, first) => {
        const onOpen = vi.fn<() => Promise<boolean>>().mockImplementationOnce(first).mockResolvedValue(true);
        const screen = await renderScreen(<WhatCameBack serverId="home" items={[{ key: 'page', testID: 'result', onOpen,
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
        const screen = await renderScreen(<WhatCameBack serverId="home" items={[0, 1].map(index => ({
            key: `result-${index}`, testID: `result-${index}`, reference: page, onOpen: () => true,
            cameBack: { at: Date.now() - 3_600_000, to: { serverId: 'home', sessionId: `lead-${index}` } },
        }))} />);

        const facts = [0, 1].map(index => screen.getTextContent(screen.findByTestId(`result-${index}:fact`)!));
        expect(facts[0]).toContain('Weekend plans');
        expect(facts[1]).toContain('Weekend work');
    });

    it('names the version a report returned, and draws a small picture from the words this device already holds', async () => {
        const { storage } = await import('@/sync/domains/state/storageStore');
        scope = await activateStorageAccountScope({ serverId: 'home', accountId: 'owner' });
        const note = { kind: 'artifact', artifactId: 'help', bodyVersion: 2, title: 'Help article', mime: 'text/markdown' } as const;
        const items = [{ key: 'help', testID: 'result', reference: note, onOpen: () => true }];
        const screen = await renderScreen(<WhatCameBack serverId="home" items={items} />);
        expect(screen.getTextContent(screen.findByTestId('result:version')!)).toContain('2');
        expect(screen.getTextContent()).not.toContain(HEADER.excerpt);

        await act(async () => storage.setState({ artifacts: { help: {
            id: 'help', title: 'Help article', header: HEADER, rawHeader: HEADER, headerVersion: 1, bodyVersion: 2, seq: 1, createdAt: 1, updatedAt: 1, isDecrypted: true,
        } satisfies DecryptedArtifact } }));
        expect(screen.getTextContent()).toContain(HEADER.excerpt);
    });

    it('says in a conversation who can see a result once its Home has said it, and what it is until then', async () => {
        const { storage } = await import('@/sync/domains/state/storageStore');
        scope = await activateStorageAccountScope({ serverId: 'home', accountId: 'owner' });
        const hold = (sharedWithOthers?: boolean) => act(async () => storage.setState({ artifacts: { sale: {
            id: 'sale', title: 'Spring sale', header: { title: 'Spring sale', mime: 'text/html' }, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, isDecrypted: true,
            ...(sharedWithOthers === undefined ? {} : { sharedWithOthers }),
        } satisfies DecryptedArtifact } }));
        await hold();
        const items = [{ key: 'sale', testID: 'result', onOpen: () => true, reference: { kind: 'artifact', artifactId: 'sale', bodyVersion: 1, title: 'Spring sale', mime: 'text/html' } as const }];
        const chat = await renderScreen(<WhatCameBack serverId="home" items={items} />);
        const overview = await renderScreen(<WhatCameBack serverId="home" items={items} layout="cards" />);
        const otherHome = await renderScreen(<WhatCameBack serverId="other-home" items={items} />);
        const says = (screen: typeof chat) => screen.getTextContent(screen.findByTestId('result:fact')!);
        const kind = t('sessionWork.cameBack.kind.page');
        expect(says(chat)).toBe(kind);

        await hold(false);
        expect(says(chat)).toBe(t('memoryContext.memory.accessPrivate'));
        await hold(true);
        expect(says(chat)).toBe(t('memoryContext.memory.accessShared'));
        expect(says(overview)).toBe(kind);
        // Another Home's result of the same id: this row says nothing about it.
        expect(says(otherHome)).toBe(kind);
        await hold();
        expect(says(chat)).toBe(kind);
    });
});
