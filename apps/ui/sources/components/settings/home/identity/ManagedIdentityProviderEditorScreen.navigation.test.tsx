// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AlertButton } from '@/modal/types';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { homeGovernanceProjectionFixture, renderScreen, standardCleanup } from '@/dev/testkit';

const answers = vi.hoisted(() => ({ asked: 0, press: 'common.discard' }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('expo-router', async () =>
    (await import('@/dev/testkit/mocks/router')).loadActualExpoRouterModule('expo-router/build/index'));
vi.mock('expo-router/build/react-navigation/native/index', async () =>
    await vi.importActual('expo-router/build/react-navigation/native/index'));
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: (key: string) => key }));
// The native alert is the platform boundary: a person presses one of its buttons a moment later.
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ spies: {
    alert: (_title: string, _message?: string, buttons?: AlertButton[]) => {
        answers.asked += 1;
        setTimeout(() => buttons?.find(button => button.text === answers.press)?.onPress?.(), 5);
    },
} }).module);
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const restoreActionExecutorLoader = await (await import('@/dev/testkit/harness/actionHomesHttpHarness')).installRealActionExecutorModuleLoader();
afterAll(restoreActionExecutorLoader);
const { ExpoRoot, Stack, router } = await import('expo-router');
const { getMockContext } = await import('expo-router/build/testing-library/mock-config');
const { ManagedIdentityProviderEditorScreen } = await import('./ManagedIdentityProviderEditorScreen');

let serverId: string;
beforeEach(async () => {
    await harness.reset();
    serverId = await harness.addHome({ name: 'Identity Home', serverUrl: 'https://identity-home.example', accountId: 'account-1' });
    harness.answer(serverId, '/v1/home/governance/get', { body: homeGovernanceProjectionFixture() });
    answers.asked = 0;
    window.history.replaceState(null, '', '/');
});
afterEach(() => standardCleanup());

it.each([
    { press: 'common.discard', stays: false },
    { press: 'common.keepEditing', stays: true },
])('answers Back from a filled Add form with $press', async ({ press, stays }) => {
    answers.press = press;
    const context = getMockContext({
        _layout: () => <Stack screenOptions={{ headerShown: false }} />,
        index: () => React.createElement('ProvidersPage'),
        new: () => <ManagedIdentityProviderEditorScreen serverId={serverId} />,
    });
    const screen = await renderScreen(<ExpoRoot context={context} location={new URL('/', window.location.origin)} />);
    await act(async () => { router.push('/new'); });
    await waitForHomeGovernance(() => expect(screen.findByTestId('identity-provider-name')).not.toBeNull());
    await act(async () => { screen.changeTextByTestId('identity-provider-name', 'Corporate OIDC'); });

    await act(async () => { router.back(); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });

    expect(answers.asked).toBe(1);
    expect(screen.findByTestId('identity-provider-name') !== null).toBe(stays);
    expect(screen.findAllByType('ProvidersPage' as never)).toHaveLength(1);
});
