// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { defineUiSurface, HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { PluginJsonValueV2Schema } from '@happier-dev/protocol/plugins/contributions/public-types';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import {
    TRIAGE_SOURCE_DETAIL_SURFACE_ROLE_V1, TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1, TriageDetailSurfaceInputV1JsonSchema, TriageSourceDescriptorV1Schema,
} from '@happier-dev/triage-protocol/v1';

import { PagePinnedBar } from '@/components/ui/layout/PagePinnedBar';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { PluginUiPresentationHostProviderInternal, useOptionalPluginUiPresentationHost } from '../../../../../../packages/plugin-ui/src/presentationHost/context';
import { HappierPageBarFrameProvider } from '../../../../../../packages/plugin-ui/src/presentation/layout/pageBarFrame';
import { TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1 } from '../../../../../../packages/plugins/triage/src/actions/entryDetailProtocol';
import { testkitEntryRef, testkitObservation, testkitPresentOutcome } from '../../../../../../packages/plugins/triage/src/corpus/testkit/observations.test-support';
import { foldTriageListWindow, TRIAGE_LIST_DEFAULT_LENS_V1 } from '../../../../../../packages/plugins/triage/src/projection/listWindow';
import { TRIAGE_DEFAULT_ACTIONS_V1 } from '../../../../../../packages/plugins/triage/src/settings/actions';
import type { TriageMountedActionsV1 } from '../../../../../../packages/plugins/triage/src/ui/actions/useTriageActions';
import { TriageDetailRegion, TRIAGE_DETAIL_FOOTER_TEST_ID_V1 } from '../../../../../../packages/plugins/triage/src/ui/detail/region';
import { projectTriageWindowRow } from '../../../../../../packages/plugins/triage/src/ui/marks/pinnedRows';
import { createTriageEphemeralSharedScopeFixture } from '../../../../../../packages/plugins/triage/src/ui/window/ephemeralSharedScope.test-support';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock(),
);
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
installWebLayoutBridge();
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const shots = process.env.HAPPIER_WEB_LAYOUT_SHOTS;
const custody = { kind: 'development' as const, registeredRootId: 'fixture' };

/** The App's pinned bar, with a refusal's opened Details of `refusal` px standing in it over the page's actions. */
function AppBar({ refusal, children }: React.PropsWithChildren<{ refusal: number }>) {
    const host = useOptionalPluginUiPresentationHost()!;
    return <PluginUiPresentationHostProviderInternal host={{ ...host,
        renderPagePinnedBar: (input) => <PagePinnedBar testID={input.testID} style={input.style as never}>
            <View testID="refusal" style={{ height: refusal }} />
            {input.children}
        </PagePinnedBar>,
    }}>{children}</PluginUiPresentationHostProviderInternal>;
}

// Phone walkthrough on the 12-28 App: a refused Send opened its Details in the pinned actions, and the linked Session's
// card at the end of the task lay under them with no way to scroll it clear. On 12-30 the story was cut 12 px above the
// actions' line, a row ending in an empty strip: it runs up to the line, and only its end stands clear of it.
it.each([
    { story: 'whole', refusal: 0 }, { story: 'whole', refusal: 260 }, { story: 'tabbed', refusal: 0 },
] as const)("runs a phone task's $story story up to its pinned actions and ends it clear of them ($refusal px of details)", async ({ story, refusal }) => {
    const width = 390;
    const height = 760;
    const triage = createTriageSourceV1Fixture();
    const source = triage.configuredInstance.instance.source;
    const sourceInstanceId = triage.configuredInstance.instance.sourceInstanceId;
    const entryRef = testkitEntryRef({ source, kindId: 'issue' });
    const observation = testkitObservation({ sourceInstanceId, observedAtMs: 1_760_000_100_000, outcome: testkitPresentOutcome({}) });
    const row = foldTriageListWindow({
        observations: [{ ...observation, entryRef }], lanes: [], configuredSourcesStatus: 'complete',
        activeSourceInstanceIds: [sourceInstanceId], lens: TRIAGE_LIST_DEFAULT_LENS_V1, assembledAtMs: 1_760_000_100_000,
    }).rows[0]!;
    const actions: TriageMountedActionsV1 = {
        read: { kind: 'parsed', value: { v: 1, actions: TRIAGE_DEFAULT_ACTIONS_V1 } }, revision: 'rev-1',
        actions: TRIAGE_DEFAULT_ACTIONS_V1, loaded: true, busy: false, notice: null, unavailableReason: null, retry() {},
        resolveForExecution: async () => ({ status: 'missing' }),
        prepareAdminister: () => null, settleAdminister: async () => null, administer: async () => null,
    };
    const protocol = { id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1, version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1 };
    const target = { pluginId: 'happier.triage', occurrenceId: 'triage-task', sourceCustody: custody };
    const contributor = { pluginId: source.pluginId, contributionId: source.localId, occurrenceId: 'source-task', sourceCustody: custody };
    const point = { pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, protocol };
    const identity = { pluginId: source.pluginId, localId: 'source-detail' };
    const mount = {
        kind: 'targetedSurface', target, point, contributor, role: TRIAGE_SOURCE_DETAIL_SURFACE_ROLE_V1, presentation: 'content',
        inputSchema: TriageDetailSurfaceInputV1JsonSchema, rendererChain: [identity],
        selectedRenderer: { identity, renderer: { kind: 'declarative', contributionId: identity.localId, model: {
            identity: { ...identity, qualifiedId: `${source.pluginId}/${identity.localId}`, occurrenceId: contributor.occurrenceId },
            visible: true, requiredHostMethods: [], declarativeInventory: { actions: [], destinations: [], settings: [], uiQueries: [] },
            root: { kind: 'text', path: 'root', order: 0, text: 'Task notes' } } },
            availability: { state: 'available', reason: 'available', diagnostics: [] } },
        executionOrigin: { serverIdentityId: 'srv_test', materializationRef: { machineId: 'machine-test', materializationId: 'source-task', pluginId: source.pluginId } },
        resourceCapability: { readable: true, dynamic: true },
        contributorTargetedContributions: { target: { pluginId: source.pluginId, occurrenceId: contributor.occurrenceId, sourceCustody: custody }, points: [] },
    } as const;
    const contributorManifest = definePlugin({ id: source.pluginId, version: '1.0.0',
        ui: { renderers: [{ id: identity.localId, kind: 'declarative', root: { kind: 'text', text: 'Task notes' } }] } }).manifest;
    const descriptor = TriageSourceDescriptorV1Schema.parse({ ...triage.descriptor,
        kinds: [{ id: 'issue', task: true, workflowSubject: 'issue', displayName: 'Issue',
            ...(story === 'tabbed' ? { detailTabs: [{ kind: 'shared', id: 'overview' }] } : {}) }] });
    let fixture!: PluginUiTestkit;
    await act(async () => {
        fixture = await createPluginUiTestkit({
            identity: { instanceId: 'task-detail-footer', mountNonce: 'task-detail-footer' },
            authorPlugin: { id: 'happier.triage', version: '0.0.0' },
            surface: defineUiSurface(() => <AppBar refusal={refusal}><HappierPageBarFrameProvider>
                <View testID="page" style={{ width, height, overflow: 'hidden' }}>
                    <TriageDetailRegion row={row} pushed rows={[row]} lanes={[]} completePostMutation={async () => {}} exactRead={{}}
                        connectionLabel="Fixture" target={{ kind: 'entry', sectionId: null, entryRef, sourceInstanceId }} actions={actions}
                        admittedInstance={triage.configuredInstance} originComposer={null}
                        pin={{ row: projectTriageWindowRow(row, new Map()), handlers: { busyKey: null, unavailableReason: null, onSetPinned() {} } }}
                        tabSelection={{ value: story === 'tabbed' ? 'overview' : 'details', onChange() {} }}
                        sessionSelection={{ value: null, onChange() {}, onAvailableSessionsChange() {}, onLoadMore() {} }} />
                </View>
            </HappierPageBarFrameProvider></AppBar>),
            surfaceContext: createSurfaceContextFixture({ targetedContributions: { target, points: [{ pointId: point.pointId,
                protocols: [{ protocol, contributions: [{ contributor, protocol, descriptor: PluginJsonValueV2Schema.parse(descriptor), operations: [],
                    surfaces: [{ point, contributor, role: TRIAGE_SOURCE_DETAIL_SURFACE_ROLE_V1, presentation: 'content' }] }] }] }] } }),
            adapter: createPluginUiRnwSemanticSurfaceAdapter({
                ephemeralSharedScope: createTriageEphemeralSharedScopeFixture(), sessions: true, overlays: true,
                targetedSurfaces: { readCurrentMounts: () => [mount], readContributorManifest: () => contributorManifest,
                    renderAdmittedContent: () => <View>
                        <View style={{ height: 900 }} />
                        <View testID="task-last-line" style={{ height: 40 }} />
                    </View> },
            }),
            handlers: { executeAction: async ({ action }) => {
                const id = typeof action === 'string' ? action : action.localId;
                if (id === TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1) {
                    return PluginJsonValueV2Schema.parse({ kind: 'read', instance: triage.configuredInstance, linkedSessions: [] });
                }
                throw new Error(`Action not offered here: ${id}`);
            } },
        });
    });
    try {
        await vi.waitFor(() => expect(document.querySelector('[data-testid="task-last-line"]')).not.toBeNull());
        // Whatever scrolls the story: the nearest scroller around its last line, where there is one.
        let scroller = document.querySelector<HTMLElement>('[data-testid="task-last-line"]')!.parentElement;
        while (scroller !== null && !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
        scroller?.setAttribute('data-testid', 'task-scroller');
        // The end of what scrolls, whatever chapter stands last.
        scroller?.firstElementChild?.lastElementChild?.setAttribute('data-testid', 'story-end');
        const layout = await measureWebLayout(document.body, {
            viewport: { width, height }, settle: (replay) => act(replay),
            ...(scroller === null ? {} : { scrollToEndTestId: 'task-scroller' }),
            ...(shots ? { screenshotPath: `${shots}/detail-${story}-${refusal}.png` } : {}),
        });
        const footer = layout.rect(TRIAGE_DETAIL_FOOTER_TEST_ID_V1);
        const last = layout.rect('task-last-line');
        expect(footer.height).toBeGreaterThan(refusal);
        expect(footer.bottom).toBeLessThanOrEqual(height + 1);
        expect(last.bottom, 'the last line ends above the actions').toBeLessThanOrEqual(footer.top + 1);
        expect(Math.abs(layout.rect('task-scroller').bottom - footer.top), 'the story is cut at the actions, not above them').toBeLessThanOrEqual(1);
        expect(footer.top - layout.rect('story-end').bottom, 'the end of the story keeps the page’s room').toBeCloseTo(HAPPIER_PAGE_METRICS.groupSeparatorGapPx, 0);
        // A tabbed story has Triage's own chapters after the source's.
        if (story === 'whole') expect(last.receivesPointer).toBe(true);
    } finally {
        await fixture.dispose();
    }
});
