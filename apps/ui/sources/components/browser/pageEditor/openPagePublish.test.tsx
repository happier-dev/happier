import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import type { PageEditorPublishInput, PageEditorPublishState } from '@/sync/domains/browser/pageEdits/types';

const modal = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }));
vi.mock('@/modal', () => modal.module);

const { openPagePublish } = await import('./openPagePublish');

afterEach(standardCleanup);

async function open(publishState: PageEditorPublishState) {
    const published: PageEditorPublishInput[] = [];
    const screen = await renderScreen(<modal.module.ModalProvider><></></modal.module.ModalProvider>);
    await act(async () => {
        void openPagePublish({ editor: { where: 'thisPage', whereChoices: [{ where: 'thisPage', visitorsPerWeek: null }], setWhere: () => {}, publishState, draft: { entries: [] }, preview: {}, change: () => {} },
            pictures: Promise.resolve({ today: null, next: null }), path: '/shop/teapot', name: 'Teapot', flag: false,
            publish: async (input) => { published.push(input); return { kind: 'ok' }; }, onPublished: () => {}, onOpenApproval: () => {}, onStartTest: () => {} });
    });
    return { screen, published };
}
const live = { audience: 'share', share: 50, named: [], revision: 3, key: 'teapot', changedSince: true } as const;

it('publishes again to whoever gets the page now, until another share is chosen', async () => {
    const { screen, published } = await open(live);
    expect(screen.findByTestId('page-publish.share')?.props.value).toBe('50');
    await screen.pressByTestIdAsync('page-publish.go');
    expect(published[0]).toMatchObject({ audience: 'unchanged', compareWithToday: false });
    await screen.unmount();

    const next = await open(live);
    await act(async () => next.screen.changeTextByTestId('page-publish.share', '80'));
    await next.screen.pressByTestIdAsync('page-publish.go');
    expect(next.published[0]).toMatchObject({ audience: 'share', share: 80 });
});

it('says who was chosen by name and keeps them', async () => {
    const { screen, published } = await open({ ...live, audience: null, share: null, named: ['Jo Park', 'Testers'] });
    expect(screen.getTextContent()).toContain('Jo Park, Testers');
    await screen.pressByTestIdAsync('page-publish.go');
    expect(published[0]).toMatchObject({ audience: 'unchanged' });
});
