// @vitest-environment jsdom
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createVisitorFlags } from '@/dev/testkit/fixtures/visitorVersionsFixtures';

import type { DeploymentPages } from '../useDeploymentPages';
import type { NewChangeSay } from './NewChangeView';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);

const { NewChangeView } = await import('./NewChangeView');
const { askedValues, readyChanges } = await import('./ReadyChoices');

afterEach(() => { standardCleanup(); router.resetParams(); });

const pages: DeploymentPages = { status: 'ready', address: 'https://shop.example.com', pages: [
    { path: '/newsletter', title: null, visitorsPerWeek: 7400 }, { path: '/', title: null, visitorsPerWeek: 7380 },
] };
const flags = createVisitorFlags();

function show(kind: 'test' | 'flag', props: Partial<React.ComponentProps<typeof NewChangeView>> = {}) {
    const asked: NewChangeSay[] = [];
    const nothing = () => {};
    return renderScreen(<NewChangeView kind={kind} pages={pages} outOfReach={null} ready={readyChanges(flags, 'env-production')} values={askedValues(flags, 'env-production')}
        designs={[]} onBack={nothing} onStartReady={nothing} onOpenValue={nothing} onBuildDesign={nothing} onTurnOnInsights={nothing}
        renderComposer={(say) => { asked.push(say); return null; }} {...props} />).then(async (screen) => { await measure(screen); return { screen, asked }; });
}

/** jsdom lays nothing out; the cards stand once their row knows its width. */
async function measure(screen: Awaited<ReturnType<typeof renderScreen>>) {
    await act(async () => {
        for (const node of screen.root.findAll((candidate) => typeof candidate.props.onLayout === 'function')) node.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 904, height: 420 } } });
    });
}

describe('starting a test or a flag', () => {
    it('asks an agent for versions of the page that was chosen', async () => {
        const { screen, asked } = await show('test');
        await screen.pressByTestIdAsync('new-change.agent');
        await measure(screen);
        await screen.pressByTestIdAsync('new-change.page./newsletter');
        expect(asked.at(-1)).toMatchObject({ purpose: 'versions', versions: 3, page: { address: 'https://shop.example.com/newsletter', path: '/newsletter' } });
    });

    it('asks for no versions of a page in an app', async () => {
        const { screen } = await show('test', { outOfReach: 'app' });
        expect(screen.findByTestId('new-change.agent')?.props.accessibilityRole).not.toBe('button');
    });

    it('keeps the page and the value that were typed when somebody goes back', async () => {
        const { screen } = await show('test');
        await screen.pressByTestIdAsync('new-change.agent');
        await measure(screen);
        await act(async () => screen.changeTextByTestId('new-change.page-search', '/offer'));
        await screen.pressByTestIdAsync('new-change.typed');
        await screen.pressByTestIdAsync('new-change.back');
        expect(screen.findByTestId('new-change.page-search')?.props.value).toBe('/offer');

        const { screen: flag } = await show('flag');
        await flag.pressByTestIdAsync('new-change.value');
        await act(async () => flag.changeTextByTestId('new-change.value-wish', 'Free delivery from'));
        await flag.pressByTestIdAsync('new-change.value-ask');
        await flag.pressByTestIdAsync('new-change.back');
        expect(flag.findByTestId('new-change.value-wish')?.props.value).toBe('Free delivery from');
    });
});
