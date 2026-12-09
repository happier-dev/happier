import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createSessionFixture, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';
import { markChangedStorageKeys } from '@/sync/domains/state/storageSubscriptions';
import { DEFAULT_PENDING_REQUESTED_ACTION_V1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import * as permissionModeOptions from '@/sync/domains/permissions/permissionModeOptions';
import * as scmDiffSummaryGenerate from '@/sync/ops/scmDiffSummary/generate';

import { readComposerSuggestionCatalogs } from '@/components/autocomplete/composerSuggestionCatalogs';
import { useActiveSuggestions } from '@/components/autocomplete/useActiveSuggestions';
import { useSessionAgentInputRoutingControls } from './routing/useSessionAgentInputRoutingControls';
import { AgentInputOverlayLayer } from './components/AgentInputOverlayLayer';
import { buildOverlayLayerFixture } from './components/__tests__/buildOverlayLayerFixture';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});

afterEach(async () => {
    await standardCleanup();
    storage.setState(storage.getInitialState(), true);
    vi.restoreAllMocks();
});

describe('W26-U Composer & Autocomplete Cost Contracts', () => {
    it('reuses normalized skill & vendor-plugin catalogs across repeated keystrokes when metadata catalogs are unchanged', () => {
        const skills = Array.from({ length: 80 }, (_, index) => ({
            id: `skill-${index}`,
            name: `skill-${index}`,
            displayName: `Skill ${index}`,
            origin: 'user',
            path: `/skills/skill-${index}`,
        }));
        const vendorPlugins = Array.from({ length: 40 }, (_, index) => ({
            name: `plugin-${index}`,
            vendorPluginRef: `plugin://plugin-${index}@market`,
            installed: true,
            enabled: true,
        }));
        const session = createSessionFixture({
            id: 'catalog-perf-session',
            metadata: {
                name: 'Catalog Perf',
                path: '/repo',
                host: 'devbox',
                sessionSkillCatalogV1: { catalog: { items: skills } },
                sessionVendorPluginCatalogV1: { catalog: { items: vendorPlugins } },
            } as unknown as ReturnType<typeof createSessionFixture>['metadata'],
        });
        storage.setState({ sessions: { [session.id]: session } });

        const first = readComposerSuggestionCatalogs(session.id);
        const second = readComposerSuggestionCatalogs(session.id);

        expect(first.skills).toHaveLength(80);
        expect(first.vendorPlugins).toHaveLength(40);
        // Same raw catalog objects => identical normalized arrays (0 re-normalizations per keystroke).
        expect(second.skills).toBe(first.skills);
        expect(second.vendorPlugins).toBe(first.vendorPlugins);

        // Changing only the skill catalog refreshes skills while keeping vendorPlugins cached.
        const updatedSession = {
            ...session,
            metadata: {
                ...session.metadata!,
                sessionSkillCatalogV1: { catalog: { items: [...skills, { id: 'skill-new', name: 'skill-new', origin: 'user' }] } },
            },
        };
        storage.setState({ sessions: { [session.id]: updatedSession } });

        const third = readComposerSuggestionCatalogs(session.id);
        expect(third.skills).toHaveLength(81);
        expect(third.skills).not.toBe(first.skills);
        expect(third.vendorPlugins).toBe(first.vendorPlugins);
    });

    it('keeps idle useActiveSuggestions array identity stable across ordinary composer renders', async () => {
        const handler = vi.fn(async () => []);
        const hook = await renderHook(
            (props: { query: string | null }) => useActiveSuggestions(props.query, handler),
            { initialProps: { query: null as string | null } },
        );
        try {
            const firstSuggestions = hook.getCurrent()[0];
            await hook.rerender({ query: null });
            const secondSuggestions = hook.getCurrent()[0];
            await hook.rerender({ query: null });
            const thirdSuggestions = hook.getCurrent()[0];

            expect(firstSuggestions).toEqual([]);
            expect(secondSuggestions).toBe(firstSuggestions);
            expect(thirdSuggestions).toBe(firstSuggestions);
        } finally {
            await hook.unmount();
        }
    });

    it('avoids subscribing to diff-summary and session/machine storage in useSessionAgentInputRoutingControls for ordinary non-walkthrough sessions', async () => {
        const subscribeDiffSpy = vi.spyOn(scmDiffSummaryGenerate, 'subscribeScmDiffSummaryState');
        const session = createSessionFixture({ id: 'ordinary-session', serverId: 'home-1' });
        const otherSession = createSessionFixture({ id: 'other-session', serverId: 'home-1' });
        storage.setState({
            sessions: { [session.id]: session, [otherSession.id]: otherSession },
        });

        const recipientState = {
            recipient: null,
            setManualRecipient: () => undefined,
            executionRunRequestedAction: DEFAULT_PENDING_REQUESTED_ACTION_V1,
            setExecutionRunRequestedAction: () => undefined,
            scmDiffSummaryDiscussion: null,
        };
        let renderCount = 0;
        const hook = await renderHook(() => {
            renderCount += 1;
            return useSessionAgentInputRoutingControls({
                isReadOnly: false,
                participantTargets: [],
                recipientState,
                sessionId: session.id,
                serverId: 'home-1',
            });
        });

        try {
            expect(subscribeDiffSpy).toHaveBeenCalledTimes(0);
            const initialResult = hook.getCurrent();
            const countAfterMount = renderCount;

            // Updating the session metadata or another session should not wake the routing hook
            // when the session is not targeting a walkthrough run.
            await act(async () => {
                const prev = storage.getState().sessions;
                const next = markChangedStorageKeys(
                    { ...prev, [session.id]: { ...session, updatedAt: session.updatedAt + 1000, metadata: { ...session.metadata!, name: 'Renamed' } } },
                    prev,
                    [session.id],
                );
                storage.setState({ sessions: next });
            });

            expect(renderCount).toBe(countAfterMount);

            // Re-rendering with unchanged inputs keeps the returned routing controls identity stable.
            await hook.rerender();
            expect(hook.getCurrent()).toBe(initialResult);
        } finally {
            await hook.unmount();
        }
    });

    it('does zero closed-popover permission title / element construction in AgentInputOverlayLayer while all popovers are closed', async () => {
        const titleSpy = vi.spyOn(permissionModeOptions, 'getPermissionModeTitleForAgentType');
        const props = buildOverlayLayerFixture();

        const screen = await renderScreen(<AgentInputOverlayLayer {...props} />);
        try {
            // All popovers closed => 0 calls to getPermissionModeTitleForAgentType!
            expect(titleSpy).toHaveBeenCalledTimes(0);

            // Re-rendering with identical props keeps memo hit (0 additional calls).
            await screen.update(<AgentInputOverlayLayer {...props} />);
            expect(titleSpy).toHaveBeenCalledTimes(0);

            // Opening the permission popover calls it once.
            await screen.update(<AgentInputOverlayLayer {...props} showPermissionPopover />);
            expect(titleSpy).toHaveBeenCalledTimes(1);
        } finally {
            await screen.unmount();
        }
    });
});
