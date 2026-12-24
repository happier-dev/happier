// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react-test-renderer';
import { createNavigatorFactory, StackRouter, useNavigationBuilder } from 'expo-router/build/react-navigation/core/index';
import { ExpoRoot } from 'expo-router/build/ExpoRoot';
import { withLayoutContext } from 'expo-router/build/layouts/withLayoutContext';
import { getMockConfig, getMockContext } from 'expo-router/build/testing-library/mock-config';
import { getPathFromState } from 'expo-router/build/fork/getPathFromState';
import { useRootNavigationState } from 'expo-router/build/hooks/useRootNavigationState';
import { router } from 'expo-router/build/imperative-api';
import { afterEach, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';

vi.mock('expo-router/build/react-navigation/native/index', async () => await vi.importActual('expo-router/build/react-navigation/native/index'));

let rootState: ReturnType<typeof useRootNavigationState> | undefined;
// A pending app layout has no child navigator registered. Expo still owns its parsed leaf.
function LazyLayoutNavigator(props: Readonly<{ children: React.ReactNode }>) {
    rootState = useRootNavigationState();
    const { state, descriptors, NavigationContent } = useNavigationBuilder(StackRouter, { children: props.children });
    return <NavigationContent>{descriptors[state.routes[state.index].key].render()}</NavigationContent>;
}
const Root = withLayoutContext(createNavigatorFactory(LazyLayoutNavigator)().Navigator);
const PendingLayout = () => null;

afterEach(() => { standardCleanup(); rootState = undefined; });

it.each([false, true])('qualifies a cold Session without losing its leaf (child navigator mounted: %s)', async (mounted) => {
    const files = {
        _layout: () => <Root />,
        'session/[id]/_layout': mounted ? () => <Root /> : PendingLayout,
        'session/[id]/index': () => React.createElement('SessionLeaf'),
    };
    const context = getMockContext(files);
    await renderScreen(<ExpoRoot context={context} location={new URL('https://happier.test/session/session-a')} />);
    await act(async () => { router.replace('/session/session-a?serverId=home-a'); });
    const session = rootState?.routes[0]?.state?.routes.find(route => route.name === 'session/[id]');
    expect(session?.params).toMatchObject({ id: 'session-a' });
    const leaf = session?.state?.routes[session.state.index ?? 0];
    expect(leaf?.name).toBe('index');
    expect(leaf?.params).toMatchObject({ id: 'session-a', serverId: 'home-a' });
    expect(getPathFromState(rootState!, getMockConfig(files, false))).toBe('/session/session-a?serverId=home-a');
});

it.each([
    ['session/[id]', '/session/session-a/info?serverId=home-a'],
    ['machine/[id]/index', '/machine/machine-a?serverId=home-a'],
    ['machine/[id]/installables', '/machine/machine-a/installables?serverId=home-a'],
])('preserves the cold parsed %s leaf and Home before its lazy navigator registers', async (_name, href) => {
    const files = {
        _layout: () => <Root />,
        '(app)/_layout': PendingLayout,
        '(app)/session/[id]/_layout': PendingLayout,
        '(app)/session/[id]/info': PendingLayout,
        '(app)/machine/[id]/index': PendingLayout,
        '(app)/machine/[id]/installables': PendingLayout,
    };
    const context = getMockContext(files);
    await renderScreen(<ExpoRoot context={context} location={new URL(href, 'https://happier.test')} />);
    expect(rootState).toBeDefined();
    expect(getPathFromState(rootState!, getMockConfig(files, false))).toBe(href);
});
