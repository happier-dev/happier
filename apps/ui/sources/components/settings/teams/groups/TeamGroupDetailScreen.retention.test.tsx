// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { teamCapabilitiesFixture, teamGroupFixture, teamGroupMemberFixture, teamSummaryFixture } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createWebListDomHarness } from '@/dev/testkit/legend/webListDomHarness';

import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';

installSettingsViewCommonModuleMocks({
    storage: 'real',
    reactNative: () => vi.importActual('react-native-web'),
    modal: async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module,
});

vi.mock('expo-router/build/react-navigation/native/index', async () => {
    const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
    return createReactNavigationNativeMock();
});

// The test runner does not bundle plugin artwork.
vi.mock('@/sync/domains/plugins/availability/generatedBundledPluginUiArtifacts', () => ({
    BUNDLED_PLUGIN_UI_APP_ARTIFACTS: Object.freeze([]),
    BUNDLED_PLUGIN_UI_APP_DECLARATIONS: Object.freeze([]),
    BUNDLED_PLUGIN_BRAND_MARKS: Object.freeze([]),
    BUNDLED_PLUGIN_PACKAGED_RESOURCES: Object.freeze([]),
}));

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
vi.doUnmock('@/sync/domains/state/storage');
const { TeamGroupDetailScreen } = await import('./TeamGroupDetailScreen');
const { runGuardedNavigation } = await import('@/utils/navigation/runGuardedNavigation');
const { Modal } = await import('@/modal');
const list = createWebListDomHarness({ rowSelector: '[data-testid^="team-group-member:"], [data-testid="team-group-description"]', rowHeight: 100 });
let locks: ReturnType<typeof installWebLockManagerMock>;
beforeEach(() => {
    locks = installWebLockManagerMock();
    // jsdom omits the browser API Legend uses to preserve the viewport during measurement.
    Object.defineProperty(HTMLElement.prototype, 'scrollBy', {
        configurable: true,
        value(this: HTMLElement, { top = 0 }: ScrollToOptions) {
            const position = Math.max(0, Math.min(this.scrollTop + top, this.scrollHeight - this.clientHeight));
            if (position === this.scrollTop) return;
            this.scrollTop = position;
            queueMicrotask(() => this.dispatchEvent(new Event('scroll')));
        },
    });
});
afterEach(async () => { await harness.reset(); locks.restore(); });

it('keeps the blurred Group description and its discard prompt through recycler reuse', async () => {
    const serverId = await harness.addHome({ name: 'Home', serverUrl: 'https://groups.test', accountId: 'account-ada', teamsEnabled: true });
    await harness.selectHomes([serverId]);
    harness.answer(serverId, '/v1/teams/get', { body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({ manageGroups: true }) }) });
    harness.answer(serverId, '/v1/teams/groups/get', { body: teamGroupFixture({ memberCount: 480,
        capabilities: { updateMetadata: true, archive: true, restore: true, manageNativeMembers: true },
    }) });
    harness.answer(serverId, '/v1/teams/groups/members/list', { body: {
        items: Array.from({ length: 480 }, (_, index) => teamGroupMemberFixture({
            accountId: `account-${index}`, membershipId: `membership-${index}`,
        })),
        nextCursor: null,
    } });
    await act(async () => list.root.render(<div id="virtualized-list-host" style={{ height: 400, display: 'flex', flexDirection: 'column' }}>
        <React.Suspense fallback={<div data-testid="group-loading-code" />}>
            <TeamGroupDetailScreen serverId={serverId} teamId="team-1" groupId="group-1" />
        </React.Suspense>
    </div>));
    const description = () => list.container.querySelector<HTMLTextAreaElement>('[data-testid="team-group-description"]');
    const rosterMember = () => list.container.querySelector('[data-testid="team-group-member:account-0"]');
    await waitForHomeGovernance(async () => {
        await list.flush();
        expect(rosterMember()).not.toBeNull();
    });
    const scroller = list.container.querySelector<HTMLElement>('[data-testid="team-group-detail-virtualized-list"]')!;
    const scrollTo = async (top: number) => {
        await act(async () => {
            scroller.scrollTop = top;
            scroller.dispatchEvent(new Event('scroll'));
        });
        await list.flush();
    };
    const scrollToMetadata = async () => {
        await scrollTo(scroller.scrollHeight - scroller.clientHeight);
        // Measuring the cells near the end can move the size estimate.
        await waitForHomeGovernance(async () => {
            if (!description()) await scrollTo(scroller.scrollHeight - scroller.clientHeight);
            expect(description()).not.toBeNull();
        });
    };
    await scrollToMetadata();
    expect(rosterMember()).toBeNull();
    const input = description()!;
    await act(async () => {
        input.focus();
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Unfinished description');
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const save = () => list.container.querySelector('button[data-testid="team-group-save"], [role="button"][data-testid="team-group-save"]');
    expect(save()).not.toBeNull();
    expect(save()?.getAttribute('aria-disabled')).not.toBe('true');
    expect(save()?.hasAttribute('disabled')).toBe(false);
    await act(async () => { input.blur(); });
    expect(input.value).toBe('Unfinished description');
    await scrollTo(0);
    expect(rosterMember()).not.toBeNull();
    await scrollToMetadata();
    expect(description()?.value).toBe('Unfinished description');
    vi.mocked(Modal.alert).mockImplementation((_title, _message, buttons) => {
        buttons?.find((button) => button.style === 'cancel')?.onPress?.();
    });
    const leave = vi.fn();
    await act(async () => { expect(await runGuardedNavigation(leave)).toBe(false); });
    expect(leave).not.toHaveBeenCalled();
    expect(description()?.value).toBe('Unfinished description');
});
