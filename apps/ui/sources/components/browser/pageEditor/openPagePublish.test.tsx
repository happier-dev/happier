import { DEPLOYMENT_VERSION_TEST_RUNNING_REASON_V1 } from '@happier-dev/protocol/deployments/deploymentVersionRefusalsV1';
import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import type { PageEditorOperationResult, PageEditorPublishInput, PageEditorPublishState } from '@/sync/domains/browser/pageEdits/types';
import { t } from '@/text';

const modal = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }));
vi.mock('@/modal', () => modal.module);

const { openPagePublish } = await import('./openPagePublish');

afterEach(standardCleanup);

async function open(publishState: PageEditorPublishState, answer: PageEditorOperationResult = { kind: 'ok' }, onCheckAddress = () => {}, address = 'https://littlekiln.example/shop/teapot') {
    const published: PageEditorPublishInput[] = [];
    const screen = await renderScreen(<modal.module.ModalProvider><></></modal.module.ModalProvider>);
    await act(async () => {
        void openPagePublish({ editor: { where: 'thisPage', whereChoices: [{ where: 'thisPage', visitorsPerWeek: null }], setWhere: () => {}, publishState, draft: { entries: [] }, preview: {}, change: () => {} },
            pictures: Promise.resolve({ today: null, next: null }), path: '/shop/teapot', address, onCheckAddress, name: 'Teapot', flag: false,
            publish: async (input) => { published.push(input); return answer; }, onPublished: () => {}, onOpenApproval: () => {}, onStartTest: () => {} });
    });
    return { screen, published };
}
const live = { audience: 'share', share: 50, named: [], revision: 3, key: 'teapot', changedSince: true } as const;

it('publishes again to whoever gets the page now, until another share is chosen', async () => {
    const { screen, published } = await open(live);
    expect(screen.findByTestId('page-publish.share')?.props.value).toBe('50');
    await screen.pressByTestIdAsync('page-publish.go');
    expect(published[0]).toMatchObject({ audience: 'unchanged', share: null, compareWithToday: false });
    await screen.unmount();

    const next = await open(live);
    await act(async () => next.screen.changeTextByTestId('page-publish.share', '80'));
    await next.screen.pressByTestIdAsync('page-publish.go');
    expect(next.published[0]).toMatchObject({ audience: 'share', share: 80 });
});

it('says that a running test keeps the page as it is', async () => {
    const { screen } = await open(live, { kind: 'changed', failure: { ok: false, error: 'deployment_conflict', errorCode: 'deployment_conflict',
        details: { reason: DEPLOYMENT_VERSION_TEST_RUNNING_REASON_V1 } } });
    await screen.pressByTestIdAsync('page-publish.go');
    expect(screen.findByTestId('page-publish.note')).not.toBeNull();
    expect(screen.getTextContent()).toContain(t('experimentVisitors.start.problems.test_running'));
});

it('says who was chosen by name and keeps them', async () => {
    const { screen, published } = await open({ ...live, audience: null, share: null, named: ['Jo Park', 'Testers'] });
    expect(screen.getTextContent()).toContain('Jo Park, Testers');
    await screen.pressByTestIdAsync('page-publish.go');
    expect(published[0]).toMatchObject({ audience: 'unchanged' });
});

it('leaves the sheet for the check when nobody checked the address yet', async () => {
    const onCheckAddress = vi.fn();
    const { screen } = await open('never', { kind: 'refused', reason: 'addressNotChecked' }, onCheckAddress);
    await screen.pressByTestIdAsync('page-publish.go');
    expect(screen.getTextContent()).toContain('littlekiln.example');
    await screen.pressByTestIdAsync('page-publish.unchecked.check');
    expect(onCheckAddress).toHaveBeenCalledOnce();
    expect(screen.findByTestId('page-publish.unchecked')).toBeNull();
});

it('offers no check for an address that only this computer can open', async () => {
    const { screen } = await open('never', { kind: 'refused', reason: 'addressNotChecked' }, undefined, 'http://localhost:3000/shop/teapot');
    await screen.pressByTestIdAsync('page-publish.go');
    expect(screen.findByTestId('page-publish.unchecked')).not.toBeNull();
    expect(screen.getTextContent()).toContain('http://localhost:3000');
    expect(screen.findByTestId('page-publish.unchecked.check')).toBeNull();
});
