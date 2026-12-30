import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HubStatusLineView } from '@/components/hub/header/HubStatusLine';
import { SettingsAboutSection } from '@/components/settings/SettingsAboutSection';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { installSignedOutAuthForTest } from '@/dev/testkit/fixtures/signedOutAuth';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { Modal } from '@/modal';
import { t } from '@/text';

import { useOnboardingTourLauncher } from './openOnboardingTour';
import { clearShowcaseSeenVersion, getShowcaseSeenVersion } from './storage';

/** The tour's own code, as the network delivers it: the next load waits for `chunk`. */
const boundary = vi.hoisted(() => ({ chunk: null as Promise<void> | null }));
vi.mock('@/components/ui/performance/retryableLazy', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/components/ui/performance/retryableLazy')>();
    const retryableLazy: typeof actual.retryableLazy = (load) => actual.retryableLazy(async () => {
        await boundary.chunk;
        return load();
    });
    return { ...actual, retryableLazy };
});
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

function StatusLine() {
    return <HubStatusLineView working={0} inbox={0} onTakeTour={useOnboardingTourLauncher()} home={() => <>Home A</>} />;
}
function About() {
    return <SettingsAboutSection appVersion="1.0.0" handleGitHub={() => {}} handleVersionClick={() => {}}
        router={{} as React.ComponentProps<typeof SettingsAboutSection>['router']} showChangelog={false} />;
}

let restoreAuth: () => void;
beforeEach(() => { restoreAuth = installSignedOutAuthForTest(); clearShowcaseSeenVersion(); });
afterEach(() => { restoreAuth(); standardCleanup(); boundary.chunk = null; vi.clearAllMocks(); });

describe('Take the tour while its code loads', () => {
    it.each([
        // Once loaded the code stays, so the case that opens the tour comes last.
        ['in Settings, then let go', <About />, false],
        ['on Home, then opens on Retry', <StatusLine />, true],
    ] as const)('is busy and says when the load failed %s', async (_place, element, retried) => {
        const held = createDeferred<void>();
        boundary.chunk = held.promise;
        const answer = createDeferred<boolean>();
        vi.mocked(Modal.confirm).mockImplementationOnce(() => answer.promise);
        const screen = await renderScreen(element);
        const busy = () => screen.findAll((node) => node.props['aria-busy'] === true || node.props.accessibilityState?.busy === true).length > 0;
        expect(busy()).toBe(false);

        // The innermost node with a press is what a finger reaches.
        const row = screen.findAll((node) => typeof node.props.onPress === 'function'
            && (node.props.testID === 'home-hub.status.tour' || node.props.title === t('settings.takeTour'))).at(-1);
        await act(async () => { void row!.props.onPress(); });
        expect(busy()).toBe(true);
        expect(Modal.show).not.toHaveBeenCalled();

        await act(async () => { held.reject(new Error('chunk refused')); });
        await vi.waitFor(() => expect(Modal.confirm).toHaveBeenCalledTimes(1));
        expect(vi.mocked(Modal.confirm).mock.calls[0]).toEqual([t('settings.takeTourFailed'),
            t('sessionConversation.discussion.errorReason'), { confirmText: t('common.retry'), cancelText: t('common.cancel') }]);
        expect(getShowcaseSeenVersion()).toBeNull();

        boundary.chunk = null;
        await act(async () => { answer.resolve(retried); });
        await vi.waitFor(() => expect(busy()).toBe(false), { timeout: 15_000 });
        expect(Modal.show).toHaveBeenCalledTimes(retried ? 1 : 0);
        expect(getShowcaseSeenVersion() !== null).toBe(retried);
    });
});
