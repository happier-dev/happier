// @vitest-environment jsdom
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createVisitorFlags } from '@/dev/testkit/fixtures/visitorVersionsFixtures';

import type { DeploymentPages } from '../useDeploymentPages';
import type { NewChangeAround, NewChangeSay } from './NewChangeView';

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
    const around: NewChangeAround[] = [];
    const nothing = () => {};
    return renderScreen(<NewChangeView kind={kind} pages={pages} outOfReach={null} ready={readyChanges(flags, 'env-production')} values={askedValues(flags, 'env-production')}
        designs={[]} onBack={nothing} onChangePage={nothing} onStartReady={nothing} onOpenValue={nothing} onBuildDesign={nothing} onTurnOnInsights={nothing} places={[]} placeId="env-production" onPlace={nothing}
        renderComposer={(say, stands) => { asked.push(say); around.push(stands); return null; }} {...props} />).then(async (screen) => { await measure(screen); return { screen, asked, around }; });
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

    it('asks for pictures of the pages on screen only, and stands their places while they come', async () => {
        const inView: (readonly string[])[] = [];
        const { screen } = await show('test', { initialStep: 'pageForVersions', onPagesInView: (paths) => inView.push(paths), pictures: { '/': null } });
        expect(inView.at(-1)).toEqual(['/newsletter', '/']);
        await act(async () => screen.changeTextByTestId('new-change.page-search', 'news'));
        expect(inView.at(-1)).toEqual(['/newsletter']);
        await screen.pressByTestIdAsync('new-change.page./newsletter');
        expect(inView.at(-1)).toEqual(['/newsletter']);
        await screen.pressByTestIdAsync('new-change.back');
        await screen.pressByTestIdAsync('new-change.back');
        expect(inView.at(-1)).toEqual([]);
    });

    it('opens the live site to point at the page', async () => {
        const opened: string[] = [];
        const { screen } = await show('test', { onChangePage: (address) => opened.push(address) });
        await screen.pressByTestIdAsync('new-change.agent');
        await measure(screen);
        await screen.pressByTestIdAsync('new-change.point');
        expect(opened).toEqual(['https://shop.example.com/']);
    });

    it('shows every picture of a finished design, and lets an agent build it', async () => {
        const built: string[] = [];
        const uris = ['data:image/svg+xml,a', 'data:image/svg+xml,b', 'data:image/svg+xml,c'];
        const { screen } = await show('test', { initialStep: 'have', onBuildDesign: (id) => built.push(id), designs: [{ id: 'spring', title: 'Sign-up page', pictureUris: uris, updatedAt: 1 }] });
        const shown = screen.findByTestId('new-change.design.spring')!.findAll((node) => typeof node.props.source?.uri === 'string').map((node) => node.props.source.uri as string);
        expect([...new Set(shown)]).toEqual(uris);
        await screen.pressByTestIdAsync('new-change.design.spring');
        expect(built).toEqual(['spring']);
    });

    it('draws as many versions as the composer says, and with whom', async () => {
        const { screen, asked, around } = await show('test', { initialStep: 'say', initialPath: '/newsletter' });
        await act(async () => { around.at(-1)?.versionsChoice?.onVersions(2); around.at(-1)?.versionsChoice?.onDrawWith({ agentId: 'codex', name: 'Codex' }); });
        expect(asked.at(-1)).toMatchObject({ versions: 2, drawWith: { agentId: 'codex' }, page: { path: '/newsletter' } });
        expect(around.at(-1)?.example).toBeTruthy();
        await screen.unmount();
    });

    it('begins a flag described in the page editor with its page and words, before the address has been read', async () => {
        const start = { pageAddress: 'https://shop.example.com/newsletter', wish: 'Ask for the address on the server.' };
        const { screen, asked } = await show('flag', { asked: start, pages: { status: 'loading', address: null, pages: [] } });
        expect(new Set(asked.map((say) => JSON.stringify([say.purpose, say.page?.address, say.wish])))).toEqual(new Set([JSON.stringify(['flag', start.pageAddress, start.wish])]));
        await screen.pressByTestIdAsync('new-change.back');
        await measure(screen);
        await screen.pressByTestIdAsync('new-change.agent');
        expect(asked.at(-1)).toMatchObject({ purpose: 'flag', page: null });
        expect(asked.at(-1)?.wish).toBeUndefined();
    });

    it('says of a flag what happens with it, and offers no versions', async () => {
        const { around } = await show('flag', { initialStep: 'say' });
        expect(around.at(-1)).toMatchObject({ versionsChoice: null, example: null, note: expect.any(String) });
    });

    it('asks once which text or number when the site asks for none yet', async () => {
        const { screen } = await show('flag', { initialStep: 'value', values: [] });
        expect(screen.findAll((node) => (node.type as unknown) === 'Text' && node.props.accessibilityRole === 'header')).toHaveLength(1);
    });

    it('opens the chosen page of the live site to be changed by hand', async () => {
        const onChangePage = vi.fn();
        const { screen } = await show('flag', { onChangePage });
        await screen.pressByTestIdAsync('new-change.self');
        await measure(screen);
        await screen.pressByTestIdAsync('new-change.page./newsletter');
        expect(onChangePage).toHaveBeenCalledWith('https://shop.example.com/newsletter');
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
        await measure(screen);
        expect(screen.findByTestId('new-change.page-search')?.props.value).toBe('/offer');

        const { screen: flag } = await show('flag');
        await flag.pressByTestIdAsync('new-change.value');
        await act(async () => flag.changeTextByTestId('new-change.value-wish', 'Free delivery from'));
        await flag.pressByTestIdAsync('new-change.value-ask');
        await flag.pressByTestIdAsync('new-change.back');
        expect(flag.findByTestId('new-change.value-wish')?.props.value).toBe('Free delivery from');
    });
});
