import * as React from 'react';
import * as ReactNative from 'react-native';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { projectWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import type { ArtifactAcceptedVersionsV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { ArtifactBodyEnvelopeV1Schema, type ArtifactRevisionProvenanceV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import type { ArtifactReturnedV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { REVIEW_LIST_ROUND_EVIDENCE_QUERY_V1, ReviewGetHttpBodyV1Schema, ReviewListHttpBodyV1Schema, type ReviewListRequestV1 } from '@happier-dev/protocol/reviews/reviewListV1';
import { createReviewListResponseFixture } from '@/dev/testkit/fixtures/reviewListFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createWorkflowDefinitionFixture, createWorkflowRunListStorageFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { RETURNED_ITEM_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/returnedItemArtifactV1';
import { decodePlainArtifactStoredContent, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import type { ChangeEntry } from '@happier-dev/protocol/changes';
import { INTERNAL_TASK_TRANSITION_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { PluginContributesV2Schema } from '@happier-dev/protocol/plugins/contributions/v2';
import type { PluginWorkItemV1 } from '@happier-dev/protocol/plugins/contributions/workItems';
import { INTERNAL_TASK_SOURCE_V1 } from '@happier-dev/triage-protocol/v1';
import { TaskResourceV1Schema } from '@happier-dev/protocol/todos/taskResourceV1';

import { createDeferred, invokeTestInstanceHandler, pressTestInstanceAsync, renderScreen } from '@/dev/testkit';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionAccessFixture, createSessionFixture, createSessionOwnerViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createArtifactInventoryDemandHarness, initializeArtifactInventoryDemandHarness } from '@/dev/testkit/harness/artifactInventoryDemandHarness';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createCompactSessionListFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createExternalWorkItemsPluginFixture } from '@/dev/testkit/fixtures/workItemsPlugin';
import { encodeBase64 } from '@/encryption/base64';
import { SUPPORTED_LANGUAGE_CODES, t } from '@/text';
import { allResultsTranslations } from '@/text/translations/allResultsTranslations';
import { formatShortRelativeTime } from '@/utils/time/formatShortRelativeTime';

// The native list draws nothing in this renderer; the shared stand-in draws every row it is given.
// As the real list does, a row already drawn is drawn again only for a new item or new `extraData`.
vi.mock('react-native', async importOriginal => ({
    ...await importOriginal<typeof import('react-native')>(),
    ...(await import('@/dev/testkit/mocks/virtualizedList')).createCapturingFlatListMock().module,
}));

vi.mock('@/components/ui/lists/virtualized', async importOriginal => ({
    ...await importOriginal<typeof import('@/components/ui/lists/virtualized')>(),
    VirtualizedList: (await import('@/dev/testkit/mocks/virtualizedList')).createRowKeepingListMock(),
}));

// A Task change leaves for its Home here where a test answers it; every other Action runs as it does in the App.
const changeTask = vi.hoisted(() => vi.fn());
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => {
    const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
    return { ...original, createFrontDoorActionExecute: (...args: Parameters<typeof original.createFrontDoorActionExecute>) => {
        const execute = original.createFrontDoorActionExecute(...args);
        const route = (run: typeof execute.confirmed): typeof execute.confirmed => async (actionId, input, context) =>
            actionId === INTERNAL_TASK_TRANSITION_ACTION_ID_V1 && changeTask.getMockImplementation() ? changeTask(input) : run(actionId, input, context);
        return Object.assign(route(execute), execute, { confirmed: route(execute.confirmed) });
    } };
});

await initializeArtifactInventoryDemandHarness();
const { WorkspaceRouteBody } = await import('@/app/(app)/projects/results');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { AppShellPluginUiProjectionValueProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
const { createPluginReactNativeBundleCache } = await import('@/components/plugins/reactNative/bundleCache');
const { getInstalledPluginUiClientExecutableComposition } = await import('@/components/plugins/reactNative/clientExecutableContributions');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { EMPTY_PLUGIN_UI_PROJECTION, resolvePluginUiClientExecutablePlatform } = await import('@/sync/domains/plugins/ui/projection');
const { sessionListRuntimeClock } = await import('@/hooks/session/sessionListRuntimeClock');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { DestinationInstanceContext } = await import('@/components/appShell/workspace/destinationInstanceContext');
const { matchWorkspaceDestinationRoute } = await import('@/components/appShell/workspace/workspaceRoutes');
const resultPictureType = Reflect.get((await import('@/components/results/ResultPicture')).ResultPicture, 'type');
const { artifactViewRoute, reviewViewRoute } = await import('@/components/artifacts/artifactViewRoute');
const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { storage } = await import('@/sync/domains/state/storage');
const { sealArtifactPrivateRevisionMetadata } = await import('@/sync/domains/artifacts/accountArtifactEnvelope');
const { resolveUniqueServerProfileByUrl, resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');

const sessionId = 'result-session';
const workspaceRefId = 'edb34bcd-e344-4538-a6f9-cfc430b61b8f';
const pathname = '/projects/results';
const returned = { v: 1, at: 20, by: { kind: 'session', id: sessionId } } satisfies ArtifactReturnedV1;
const id = (index: number) => `11111111-1111-4111-8111-${String(index).padStart(12, '0')}`;
const row = (index: number) => `results:row:${id(index)}`;
const textOf = (node: ReactTestInstance | string): string => typeof node === 'string'
    ? node : node.children.map(textOf).join(' ');

type Harness = Awaited<ReturnType<typeof createArtifactInventoryDemandHarness>>;
type Screen = Awaited<ReturnType<typeof renderScreen>>;

function checkout(serverId: string) {
    return { id: workspaceRefId, serverId, machineId: 'results-machine', rootPath: '/repo/results',
        label: 'Results project', createdAtMs: 1 } as const;
}

describe('/projects/results', () => {
    let fixture: Harness;
    let screen: Screen | undefined;
    let updatedAt: number;
    let answer: NonNullable<Parameters<typeof createArtifactInventoryDemandHarness>[0]>['handleRequest'];
    const navigation = { push: vi.fn(), pushRetainingCurrent: vi.fn(), replace: vi.fn(), back: vi.fn() };

    beforeEach(async () => {
        navigation.push.mockClear();
        navigation.pushRetainingCurrent.mockClear();
        updatedAt = Date.now() - 3.5 * 60 * 60 * 1000;
        fixture = await createArtifactInventoryDemandHarness({ handleRequest: async (url, init) => {
            const response = await answer?.(url, init);
            if (response) return response;
            if (url.pathname === '/v1/reviews/list') return Response.json(createReviewListResponseFixture([], fixture.accountId));
            if (url.pathname === '/v1/account/project-rows/list') {
                const profile = resolveUniqueServerProfileByUrl(url.origin);
                if (profile) {
                    const homeId = resolveServerProfileScopeIdForIdentifier(profile.id);
                    return Response.json(createPlainProjectAccountRowListFixture({ workspaceRefs: [checkout(homeId)] }));
                }
            }
            return null;
        } });
        fixture.inventory = [];
    });

    afterEach(async () => {
        try {
            await screen?.unmount();
            await fixture?.dispose();
        } finally {
            screen = undefined;
            answer = undefined;
            vi.restoreAllMocks();
        }
    });

    const serverId = () => storage.getState().settingsScope!.serverId;
    const artifactRequests = () => fixture.network.httpRequests
        .map(request => new URL(request.url))
        .filter(url => url.pathname === '/v1/artifacts' || url.pathname.startsWith('/v1/artifacts/'));
    /** The list of Documents; the items of other sources are one list of their own beside it. */
    const listRequests = () => artifactRequests().filter(url => url.pathname === '/v1/artifacts' && url.searchParams.get('browserListed') === 'true');
    const documentPages = () => fixture.pages.filter(page => page.kinds === null).map(page => page.headers);

    function document(index: number, title: string,
        { returned: result, projectKey, ...header }: Readonly<Record<string, unknown>> & ArtifactRevisionProvenanceV1 = { returned },
        bodyVersion = 3, body = `Saved text for ${title}`, access: 'owner' | 'view' = 'owner') {
        return createPlainArtifactHttpFixture({
            id: id(index), rawHeader: { kind: 'markdown', title, ...header },
            provenance: { returned: result, projectKey }, access,
            ownerAccountId: access === 'view' ? 'return-owner' : fixture.accountId,
            title, isDecrypted: true, headerVersion: 1, bodyVersion, body,
            seq: index, createdAt: updatedAt - 1000, updatedAt,
        }, fixture.accountId);
    }

    async function openPage(params: Record<string, string>, width = 1440, settle = true, Shell: React.ComponentType<React.PropsWithChildren> = React.Fragment) {
        const viewport = { width, height: 900, scale: 1, fontScale: 1 };
        vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue(viewport);
        vi.spyOn(ReactNative.Dimensions, 'get').mockReturnValue(viewport);
        const route = matchWorkspaceDestinationRoute(pathname);
        expect(route?.routeKey).toBe('projects/results');
        screen = await renderScreen(
            <DestinationInstanceContext.Provider value={{ tabId: 'all-results', ref: { kind: 'projects', params },
                pathname, focused: true, visible: true, isFocused: () => true, navigation }}>
                <InjectedAuthProvider credentials={null}>
                    <AppPaneProvider><Shell><WorkspaceRouteBody /></Shell></AppPaneProvider>
                </InjectedAuthProvider>
            </DestinationInstanceContext.Provider>,
        );
        const page = screen;
        await act(async () => {
            const stage = page.findHostByTestId('results:collection:stage');
            if (stage) invokeTestInstanceHandler(stage, 'onLayout', {
                nativeEvent: { layout: { x: 0, y: 0, width, height: viewport.height } },
            });
            if (settle) await fixture.settleInventory();
        });
        return page;
    }

    function pressRetry(page: Screen) {
        const button = page.findAll(node => typeof node.type === 'string'
            && node.props.accessibilityLabel === t('common.retry') && typeof node.props.onPress === 'function')[0];
        expect(button).toBeDefined();
        return pressTestInstanceAsync(button!);
    }

    it.each(['project', 'session'] as const)('shows only the addressed %s returns with their title, version and time', async address => {
        const projectKey = projectWorkspaceRefV1(checkout(serverId())).projectKey;
        if (address === 'session') {
            storage.getState().applySessions([createSessionFixture({ id: sessionId, serverId: serverId(),
                access: createSessionAccessFixture('view') })]);
        }
        fixture.inventory = [
            document(1, 'Matched return', { returned, projectKey }, 3, undefined, address === 'session' ? 'view' : 'owner'),
            document(2, 'Plain document', { projectKey }),
            document(3, 'Unrelated return', { projectKey: 'other-project', returned: { ...returned, by: { kind: 'session', id: 'other-session' } } }),
            document(4, 'Project only', { projectKey, returned: { ...returned, by: { kind: 'session', id: 'other-session' } } }),
            document(5, 'Session only', { returned, projectKey: 'other-project' }),
        ];
        const page = await openPage(address === 'project' ? { serverId: serverId(), workspaceRefId } : { serverId: serverId(), sessionId });
        await vi.waitFor(() => {
            const visible = page.findHostByTestId(row(1));
            expect(visible).not.toBeNull();
            expect(textOf(visible!)).toContain('Matched return');
            expect(textOf(visible!)).toContain(t('artifacts.browser.history.version', { n: 1 }));
            expect(textOf(visible!)).toContain(t('sessionWork.allResults.latest', { n: 3 }));
            expect(textOf(visible!)).toContain(formatShortRelativeTime(updatedAt));
        });
        expect(page.findHostByTestId(row(address === 'project' ? 4 : 5))).not.toBeNull();
        for (const index of [2, 3, address === 'project' ? 5 : 4]) {
            expect(page.findHostByTestId(row(index))).toBeNull();
        }
    });

    it.each([1440, 390])('lets the age of a result grow while the page stays open, at width %i', async width => {
        fixture.inventory = [document(1, 'Matched return')];
        const page = await openPage({ serverId: serverId(), sessionId }, width);
        await vi.waitFor(() => expect(textOf(page.findHostByTestId(row(1))!)).toContain(formatShortRelativeTime(updatedAt)));
        const before = formatShortRelativeTime(updatedAt);
        const requests = artifactRequests().length;
        vi.useFakeTimers({ now: Date.now(), toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        try {
            // The App's one clock takes up the timers of this test.
            await act(async () => { sessionListRuntimeClock.requestWake({}, Date.now() + 1); vi.advanceTimersByTime(1); });
            await act(async () => { vi.advanceTimersByTime(60 * 60 * 1000); });
            const after = formatShortRelativeTime(updatedAt);
            expect(after).not.toBe(before);
            expect(textOf(page.findHostByTestId(row(1))!)).toContain(after);
        } finally {
            vi.useRealTimers();
        }
        expect(artifactRequests()).toHaveLength(requests);
    });

    const person = (bodyVersion: number, displayName: string | null) => ({ bodyVersion, acceptedAt: 30, acceptedBy: { bodyVersion, displayName }, actor: { kind: 'person' as const } });
    it.each([1440, 390])('says beside each result whether somebody accepted it, and who, at width %i', async width => {
        const standing = (index: number) => page.findHostByTestId(`${row(index)}:standing`);
        const accepted: ReadonlyArray<readonly [ArtifactAcceptedVersionsV1 | undefined, string | null, number?, number?]> = [
            [[person(1, null)], 'You accepted it'],
            [[person(1, 'Sam')], 'Sam accepted it'],
            [[{ ...person(1, null), actor: { kind: 'session', sessionId } }], 'Accepted by an agent'],
            [[{ ...person(1, 'Sam'), actor: { kind: 'workflowRun' } }], 'Accepted in a workflow'],
            [[{ bodyVersion: 1, acceptedAt: 30 }], 'It was accepted'],
            [[], 'Not accepted yet'],
            [undefined, null],
            // Version 2 came back after version 1 was accepted, and somebody saved version 3 after an accepted one.
            [[person(1, null)], 'You accepted version 1', 2, 2],
            [[person(2, 'Sam'), person(1, null)], 'Sam accepted version 2', 2, 3],
        ];
        const documents = accepted.map(([, , back = 1, saved = 1], index) =>
            document(index + 1, `Result ${index + 1}`, { returned: { ...returned, bodyVersion: back } }, saved));
        fixture.inventory = documents.map((item, index) => ({ ...item, ...(accepted[index]![0] ? { acceptedVersions: accepted[index]![0] } : {}) }));
        const page = await openPage({ serverId: serverId(), sessionId }, width);
        await vi.waitFor(() => expect(page.findHostByTestId(row(1))).not.toBeNull());
        const expectStandings = () => accepted.forEach(([, words], index) => {
            const said = standing(index + 1);
            expect(said === null ? '' : textOf(said), `result ${index + 1}`).toBe(words ?? '');
        });
        expectStandings();
        expect(listRequests().map(url => url.searchParams.get('includeAcceptedVersions'))).toEqual(['true']);
        expect(page.getTextContent().includes('Where it stands')).toBe(width === 1440);

        // Opening a result, its picture and a change on the Home read rows without their acceptance.
        fixture.inventory = documents;
        await act(async () => { await (await import('@/sync/sync')).sync.refreshArtifactsByIds(documents.map(item => item.id)); });
        await page.pressByTestIdAsync(row(1));
        if (width === 1440) await vi.waitFor(() => expect(page.getTextContent()).toContain('Saved text for Result 1'));
        expectStandings();
        expect(listRequests()).toHaveLength(1);
    });

    it('fits every column beside the sidebar of a 1440 window', async () => {
        fixture.inventory = [{ ...document(1, 'Sale page'), acceptedVersions: [],
            provenance: await sealArtifactPrivateRevisionMetadata({ mode: 'plain', artifactId: id(1), bodyVersion: 3,
                provenance: { returned, savedBy: { kind: 'agent', accountId: fixture.accountId, sessionId }, source: { sessionId, machineId: 'results-machine', path: 'sale/index.html', sha: 'a'.repeat(64) } } }) }];
        const page = await openPage({ serverId: serverId(), sessionId }, 928);
        await vi.waitFor(() => expect(page.findHostByTestId(row(1))).not.toBeNull());
        const heading = page.getTextContent();
        for (const column of ['result', 'version', 'whereItStands', 'madeBy', 'changed'] as const) {
            expect(heading).toContain(t(`sessionWork.allResults.${column}`));
        }
    });

    it('knows who made a result when only the chat asked for it', async () => {
        const { RepeatResultLine } = await import('@/components/workflows/repeat/RepeatResultButton');
        fixture.inventory = [document(1, 'Marketing in February')];
        screen = await renderScreen(<RepeatResultLine artifactId={id(1)} bodyVersion={3} serverId={serverId()} />);
        await vi.waitFor(() => expect(storage.getState().artifacts[id(1)]?.provenance).toMatchObject({ returned }));
    });

    it('says nothing about acceptance on a Home that does not tell it', async () => {
        fixture.inventory = [document(1, 'From an older Home')];
        const page = await openPage({ serverId: serverId(), sessionId });
        await vi.waitFor(() => expect(page.findHostByTestId(row(1))).not.toBeNull());
        expect(page.getTextContent()).not.toContain('Where it stands');
        expect(page.getTextContent()).not.toContain('Not accepted yet');
    });

    it.each(['session', 'execution_run', 'workflow_run'] as const)('names the Session a %s worked in, and leaves the place empty while its name is not known', async kind => {
        const details: ArtifactRevisionProvenanceV1 = { returned: { ...returned, by: { kind, id: kind === 'session' ? sessionId : 'worker-1', ...(kind === 'session' ? {} : { sessionId }) } } };
        fixture.inventory = [{ ...document(1, 'Spring sale page'),
            provenance: await sealArtifactPrivateRevisionMetadata({ mode: 'plain', artifactId: id(1), bodyVersion: 3,
                provenance: { ...details, savedBy: { kind: 'agent', accountId: fixture.accountId, sessionId }, source: { sessionId, machineId: 'results-machine', path: 'sale/index.html', sha: 'a'.repeat(64) } } }) }];
        const page = await openPage({ serverId: serverId(), sessionId });
        await vi.waitFor(() => expect(page.findHostByTestId(row(1))).not.toBeNull());
        expect(page.findHostByTestId(`${row(1)}:by`)).toBeNull();
        expect(textOf(page.findHostByTestId(row(1))!)).not.toContain('index.html');
        await act(async () => { storage.getState().applySessions([createSessionFixture({ id: sessionId, serverId: serverId(),
            metadata: { path: '/repo/results', host: 'runner', summary: { text: 'Sale page', updatedAt: 1 } } as never })]); });
        await vi.waitFor(() => expect(textOf(page.findHostByTestId(`${row(1)}:by`)!)).toContain('Sale page'));
    });

    it('names the Automation that made a result instead of the conversation its step worked in', async () => {
        fixture.inventory = [{ ...document(1, 'Stock list'),
            provenance: await sealArtifactPrivateRevisionMetadata({ mode: 'plain', artifactId: id(1), bodyVersion: 3,
                provenance: { returned: { ...returned, by: { kind: 'workflow_run', id: 'stock-run', sessionId } },
                    savedBy: { kind: 'agent', accountId: fixture.accountId, sessionId }, source: { sessionId, machineId: 'results-machine', path: 'stock-list.html', sha: 'a'.repeat(64) } } }) }];
        const page = await openPage({ serverId: serverId(), sessionId });
        await act(async () => { storage.getState().applySessions([createSessionFixture({ id: sessionId, serverId: serverId(),
            metadata: { path: '/repo/results', host: 'runner', summary: { text: 'Step one', updatedAt: 1 } } as never })]); });
        await vi.waitFor(() => expect(textOf(page.findHostByTestId(`${row(1)}:by`)!)).toContain('Step one'));
        await act(async () => { storage.getState().upsertWorkflowRuns([{ id: 'stock-run', revision: 1, updatedAt: 1, summary: null, automation: null,
            metadata: { kind: 'available', value: { title: 'Weekly stock list' } } }], storage.getState().profileScope); });
        await vi.waitFor(() => expect(textOf(page.findHostByTestId(`${row(1)}:by`)!)).toContain('Weekly stock list'));
        expect(textOf(page.findHostByTestId(`${row(1)}:by`)!)).not.toContain('Step one');
    });

    it.each([2, 20])('names all %i listed Workflow results, including the end of the list', async count => {
        const ids = Array.from({ length: count }, (_, index) => `returned-run-${index + 1}`);
        const exactReads: string[][] = [];
        const runs = await Promise.all(ids.map((id, index) => createWorkflowRunListStorageFixture({
            runs: [createWorkflowRunSummaryFixture({ id, ownerAccountId: fixture.accountId, origin: { kind: 'direct' }, state: 'succeeded' })],
            definition: createWorkflowDefinitionFixture({
                blocks: [{ kind: 'wait', id: 'confirm', name: 'Confirm the result',
                    document: { text: 'Ready to continue?', references: [], attachments: [] } }],
            }),
            metadata: { title: `Workflow name ${index + 1}` },
        })));
        answer = async (url, init) => {
            if (url.pathname === '/v1/features' || url.pathname === '/v1/features/authenticated') {
                return Response.json(createRootLayoutFeaturesResponse({ features: { workflows: { enabled: true } } }));
            }
            if (url.pathname !== WORKFLOW_RUN_STORAGE_HTTP_PATH) return null;
            const request = JSON.parse(String(init?.body)) as { request?: { runIds?: string[] } };
            const requested = request.request?.runIds;
            if (requested) exactReads.push(requested);
            const selected = runs.filter(run => requested?.includes(run.runs[0]!.id));
            return Response.json({ runs: selected.flatMap(run => run.runs),
                displayEnvelopesByRunId: Object.assign({}, ...selected.map(run => run.displayEnvelopesByRunId)),
                keyCensusByRunId: Object.assign({}, ...selected.map(run => run.keyCensusByRunId)) });
        };
        fixture.inventory = await Promise.all(ids.map(async (runId, index) => {
            const number = index + 1;
            return { ...document(number, `Listed result ${number}`),
                provenance: await sealArtifactPrivateRevisionMetadata({ mode: 'plain', artifactId: id(number), bodyVersion: 3,
                    provenance: { returned: { ...returned, bodyVersion: 3, by: { kind: 'workflow_run', id: runId, sessionId } },
                        savedBy: { kind: 'agent', accountId: fixture.accountId, sessionId }, source: { sessionId, machineId: 'results-machine', path: 'report.md', sha: 'a'.repeat(64) } } }) };
        }));
        const page = await openPage({ serverId: serverId(), sessionId });
        await vi.waitFor(() => expect(exactReads).toHaveLength(1));
        expect(exactReads).toEqual([[...ids].sort()]);
        await vi.waitFor(() => {
            for (const index of [1, count]) {
                const name = page.findHostByTestId(`${row(index)}:by`);
                expect(name === null ? '' : textOf(name)).toContain(`Workflow name ${index}`);
            }
        });
        await page.pressByTestIdAsync('results:search:toggle');
        await act(async () => {
            invokeTestInstanceHandler(page.findHostByTestId('results:search'), 'onChangeText', `result ${count}`);
        });
        await vi.waitFor(() => expect(exactReads).toHaveLength(2));
        expect(exactReads[1]).toEqual([ids.at(-1)]);
        expect(page.findHostByTestId(row(1))).toBeNull();
        await act(async () => {
            invokeTestInstanceHandler(page.findHostByTestId('results:search'), 'onChangeText', '');
        });
        await vi.waitFor(() => expect(page.findHostByTestId(`${row(1)}:by`)).not.toBeNull());
    });

    it.each([1440, 390])('keeps the title and the search in place while the rows scroll, at width %i', async width => {
        fixture.inventory = [document(1, 'Release notes'), document(2, 'Checklist')];
        const page = await openPage({ serverId: serverId(), sessionId }, width);
        await vi.waitFor(() => expect(page.findHostByTestId(row(1))).not.toBeNull());
        const [rows, ...others] = page.findAll(node => String(node.type) === 'FlatList');
        expect(others).toEqual([]);
        expect(rows!.findAll(node => node.props.testID === row(1))).not.toHaveLength(0);
        expect(rows!.findAll(node => node.props.testID === 'results:search:toggle')).toHaveLength(0);
    });

    it('pushes the returned version as a page on a phone, also after later edits', async () => {
        fixture.inventory = [document(1, 'Phone return', { returned }, 7)];
        const page = await openPage({ serverId: serverId(), sessionId }, 390);
        await vi.waitFor(() => expect(page.findHostByTestId(row(1))).not.toBeNull());
        await page.pressByTestIdAsync(row(1));
        // Opened over the list, so Back finds the search and the place in it.
        expect(navigation.pushRetainingCurrent).toHaveBeenCalledExactlyOnceWith(artifactViewRoute(id(1), { serverId: serverId(), bodyVersion: 1 }));
        expect(navigation.push).not.toHaveBeenCalled();
        expect(page.findHostByTestId('results:detail')).toBeNull();
    });

    it('opens the returned version beside the table after later edits, and the latest only by its own press', async () => {
        const pinnedBody = 'Text from the returned revision';
        const newerBody = 'Text from the newer revision';
        const checklist = document(2, 'Checklist');
        fixture.inventory = [document(1, 'Release notes', { returned }, 1, pinnedBody), checklist];
        answer = async url => url.pathname === `/v1/artifacts/${id(1)}/revisions/1`
            ? Response.json({ bodyVersion: 1, body: encodePlainArtifactStoredContent({ body: pinnedBody }),
                createdAt: updatedAt, sizeBytes: pinnedBody.length }) : null;
        const page = await openPage({ serverId: serverId(), sessionId });
        await vi.waitFor(() => expect(page.findHostByTestId(row(2))).not.toBeNull());
        await page.pressByTestIdAsync('results:search:toggle');
        await act(async () => {
            invokeTestInstanceHandler(page.findHostByTestId('results:search'), 'onChangeText', 'release');
        });
        expect(page.findHostByTestId(row(2))).toBeNull();
        // Somebody has saved versions 2 and 3 on the Home meanwhile.
        fixture.inventory = [document(1, 'Release notes', { returned }, 3, newerBody), checklist];
        await page.pressByTestIdAsync(row(1));
        await vi.waitFor(() => expect(page.getTextContent()).toContain(pinnedBody));
        expect(page.findHostByTestId(row(1))).not.toBeNull();
        expect(page.findHostByTestId('results:detail')).not.toBeNull();
        expect(navigation.pushRetainingCurrent).not.toHaveBeenCalled();
        expect(page.findHostByTestId('results:search')?.props.value).toBe('release');

        await act(async () => {
            const owner = storage.getState();
            const held = owner.artifacts[id(1)];
            if (!held?.isDecrypted) throw new Error('The opened result is not held');
            owner.updateArtifact({ ...held, bodyVersion: 3, body: newerBody });
        });
        expect(textOf(page.findHostByTestId(row(1))!)).toContain(t('sessionWork.allResults.latest', { n: 3 }));
        expect(textOf(page.findHostByTestId('results:detail')!)).toContain(pinnedBody);
        expect(page.getTextContent()).not.toContain(newerBody);
        await vi.waitFor(() => expect(page.findHostByTestId('artifact:viewLatest')).not.toBeNull());
        await page.pressByTestIdAsync('artifact:viewLatest');
        // In the same place: the table, its search and the open pane stay.
        await vi.waitFor(() => expect(textOf(page.findHostByTestId('results:detail')!)).toContain(newerBody));
        expect(textOf(page.findHostByTestId('artifact:version')!)).toContain(t('artifacts.browser.history.version', { n: 3 }));
        expect(page.findHostByTestId('artifact:viewLatest')).toBeNull();
        expect(navigation.pushRetainingCurrent).not.toHaveBeenCalled();
        expect(navigation.push).not.toHaveBeenCalled();
        await page.pressByTestIdAsync('results:detail.header.close');
        expect(page.findHostByTestId('results:detail')).toBeNull();
        expect(page.findHostByTestId('results:search')?.props.value).toBe('release');
        expect(page.findHostByTestId(row(2))).toBeNull();
    });

    it('shows the results the App already holds and says that the rest is still being read', async () => {
        const list = createDeferred<void>();
        fixture.inventory = [document(1, 'Held return'), document(2, 'Later return')];
        fixture.holdList = () => list.promise;
        act(() => storage.getState().addArtifact({ id: id(1), title: 'Held return', isDecrypted: true, sourceServerId: serverId(),
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: updatedAt, updatedAt, header: { kind: 'markdown', title: 'Held return' },
            rawHeader: { kind: 'markdown', title: 'Held return' }, provenance: { returned } }));
        const page = await openPage({ serverId: serverId(), sessionId }, 1440, false);
        try {
            expect(page.findHostByTestId(row(1))).not.toBeNull();
            expect(page.findHostByTestId('results:pending')).not.toBeNull();
        } finally { list.resolve(); }
        await vi.waitFor(() => expect(page.findHostByTestId(row(2))).not.toBeNull());
        expect(page.findHostByTestId('results:pending')).toBeNull();
    });

    it('keeps the list ready when an updated document cannot be opened', async () => {
        const first = document(1, 'Changing return');
        fixture.inventory = [first, document(2, 'Other return')];
        const page = await openPage({ serverId: serverId(), sessionId });
        expect(page.findHostByTestId(row(1))).not.toBeNull();
        expect(page.findHostByTestId(row(2))).not.toBeNull();
        expect(page.findHostByTestId('results:pending')).toBeNull();

        const socket = fixture.network.socketBoundaries.find(boundary => boundary.socket.onAny.mock.calls.length > 0);
        expect(socket).toBeDefined();
        await act(async () => {
            socket!.trigger('update', { id: 'document-update', seq: 1, createdAt: updatedAt + 1,
                body: { t: 'update-artifact', artifactId: first.id,
                    header: { version: first.headerVersion + 1, value: 'unreadable-header' } } });
        });
        await vi.waitFor(() => expect(storage.getState().artifacts[first.id]?.availability)
            .toMatchObject({ kind: 'locked', reason: 'invalid_stored_content' }));
        expect(page.findHostByTestId(row(2))).not.toBeNull();
        expect(page.findHostByTestId('results:pending')).toBeNull();
    });

    it('keeps held results ready while a new encrypted Inbox notice opens', async () => {
        const { ArtifactEncryption } = await import('@/sync/encryption/artifactEncryption');
        const { Encryption } = await import('@/sync/encryption/encryption');
        const { sealArtifactHeader } = await import('@/sync/domains/artifacts/artifactSealedHeader');
        const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
        const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
        const { sync, syncSwitchServer } = await import('@/sync/sync');
        const secret = new Uint8Array(32).fill(11);
        const accountId = 'encrypted-round-results-account';
        const credentials = { token: createAccountTokenForTests(accountId), secret: encodeBase64(secret, 'base64url') };
        const home = await fixture.network.addHome('https://encrypted-round-results.example.test', accountId, { credentials, encryptionMode: 'e2ee' });
        const encryption = await Encryption.create(secret);
        const docKey = new Uint8Array(32).fill(21);
        const reviewKey = new Uint8Array(32).fill(31);
        const reviewId = id(2);
        const wrap = async (key: Uint8Array, purpose: 'artifact' | 'review') =>
            encodeBase64(await encryption.encryptEncryptionKey(key, { suite: 'legacy', purpose }));
        const artifact = document(1, 'Letter', { returned }, 1);
        fixture.inventory = [{ ...artifact, encryptionMode: 'e2ee',
            ownerAccountId: accountId, header: await sealArtifactHeader(new ArtifactEncryption(docKey), artifact.id, { kind: 'markdown', title: 'Letter' }, { ownerAccountId: accountId }),
            provenance: await sealArtifactPrivateRevisionMetadata({ mode: 'e2ee', artifactId: artifact.id, bodyVersion: 1,
                provenance: { returned }, contentDataKey: docKey }),
            dataEncryptionKey: await wrap(docKey, 'artifact'), body: undefined }];
        const { createAccountNoticeArtifactFixture } = await import('@/dev/testkit/fixtures/usageNoticeFixtures');
        const noticeId = id(3);
        const noticeFixture = createAccountNoticeArtifactFixture({ id: noticeId, ownerAccountId: accountId, headerVersion: 1, bodyVersion: 1 });
        const noticeKey = new Uint8Array(32).fill(41);
        const noticeCodec = new ArtifactEncryption(noticeKey);
        const noticeHeader = await sealArtifactHeader(noticeCodec, noticeId, noticeFixture.header, { ownerAccountId: accountId });
        if (typeof noticeFixture.body !== 'string') throw new Error('Expected the stored notice content');
        const noticeBody = await noticeCodec.encryptBody({ body: noticeFixture.body });
        const { sealEncryptedDataKeyEnvelopeV1 } = await import('@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1');
        const { loadXWingDraft11 } = await import('@happier-dev/protocol/crypto/xWingDraft11');
        const recipientPublicKey = await encryption.readOwnAccountXWingPublicKey();
        if (!recipientPublicKey) throw new Error('Expected the encrypted Account’s recipient key');
        const noticeEnvelope = encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'other', purpose: 'account-notice',
            dataKey: noticeKey, recipientPublicKey, kem: await loadXWingDraft11(), randomBytes: length => new Uint8Array(length).fill(51) }));
        const notice = { ...createPlainArtifactHttpFixture(noticeFixture, accountId), encryptionMode: 'e2ee' as const,
            header: noticeHeader, body: noticeBody, dataEncryptionKey: noticeEnvelope, createdAt: updatedAt + 3, updatedAt: updatedAt + 3 };
        const changes: ChangeEntry[] = [];
        const queries: ReviewListRequestV1[] = [];
        const snapshots: { pending: boolean; browserLoaded: boolean; kindsLoaded: readonly string[] }[] = [];
        const { getReviewListSnapshot, reviewListKey } = await import('@/sync/store/domains/reviews/list');
        let listed: HeldReview | null = null;
        type StoredContent = NonNullable<NonNullable<ReturnType<typeof createReviewListResponseFixture>['items'][number]['roundEvidence']>['contentArtifact']>;
        let stored: StoredContent | null = null;
        answer = async (url, init) => {
            if (url.origin !== home.serverUrl) return null;
            if (url.pathname === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 1 });
            if (url.pathname === '/v1/account/encryption/currentness') return Response.json(createLegacyAccountEncryptionCurrentnessFixture({ secret }));
            if (url.pathname === '/v1/account/project-rows/list') return Response.json({ status: 'listed', coverage: 'complete', rows: [] });
            if (url.pathname === '/v2/account/settings') return Response.json({ content: null, version: 0 });
            if (url.pathname === '/v1/account/profile') return Response.json({ ...(await import('@/sync/domains/profiles/profile')).profileDefaults, id: accountId });
            if (url.pathname === '/v2/changes') {
                return Response.json({ changes: changes.filter(change => change.cursor > Number(url.searchParams.get('after'))),
                    nextCursor: fixture.currentCursor });
            }
            if (url.pathname === '/v1/reviews/list') {
                const request = ReviewListHttpBodyV1Schema.parse(JSON.parse(String(init?.body)));
                const query: ReviewListRequestV1 = { ...request, includeRoundEvidence: request.includeRoundEvidence
                    ?? (url.searchParams.get(REVIEW_LIST_ROUND_EVIDENCE_QUERY_V1) === 'true' ? true : undefined) };
                queries.push(query);
                const matches = query.reviewIds ? query.reviewIds.includes(reviewId) : query.subjectKind === 'document';
                const result = createReviewListResponseFixture(matches && listed ? [listed] : [], accountId, null,
                    Array.isArray(query.includeRoundEvidence) ? query.includeRoundEvidence : undefined);
                return Response.json({ ...result, items: result.items.map(item => ({
                    ...item, roundEvidence: query.includeRoundEvidence && item.roundEvidence && stored
                        ? { ...item.roundEvidence, contentArtifact: stored } : undefined,
                })) });
            }
            return null;
        };
        await syncSwitchServer(null);
        await upsertAndActivateServer({ serverUrl: home.serverUrl });
        await restoreConnectionToActiveServer(credentials);
        expect(await sync.awaitBootstrapForegroundAcquisition()).toBe(true);
        const page = await openPage({ serverId: serverId(), sessionId });
        await vi.waitFor(() => expect(page.findHostByTestId(row(1))).not.toBeNull());
        expect(page.findHostByTestId('results:pending')).toBeNull();
        expect(storage.getState().artifactBrowserLoaded).toBe(true);
        const socket = fixture.network.socketBoundaries.filter(boundary => boundary.serverUrl === home.serverUrl
            && boundary.socket.onAny.mock.calls.length > 0).at(-1);
        if (!socket) throw new Error('Expected the encrypted Account socket');
        const browserTransitions: boolean[] = [];
        const unsubscribe = storage.subscribe((state, previous) => {
            if (state.artifactBrowserLoaded !== previous.artifactBrowserLoaded) browserTransitions.push(state.artifactBrowserLoaded);
        });
        const setRound = async (round: HeldReview, bodyVersion: number) => {
            listed = round;
            const { ReviewArtifactHeaderV1Schema } = await import('@happier-dev/protocol/reviews/reviewArtifactV1');
            const source = createReviewListResponseFixture([round], accountId).items[0]?.roundEvidence?.contentArtifact;
            if (!source?.body) throw new Error('Expected stored round content');
            const header = ReviewArtifactHeaderV1Schema.parse(decodePlainArtifactStoredContent(source.header));
            const codec = new ArtifactEncryption(reviewKey);
            const content: StoredContent = { ...source, encryptionMode: 'e2ee', bodyVersion, updatedAt: round.updatedAt!,
                owner: { kind: 'account', accountId },
                header: await sealArtifactHeader(codec, reviewId, header, { ownerAccountId: accountId }),
                body: await codec.encryptBody(ArtifactBodyEnvelopeV1Schema.parse(decodePlainArtifactStoredContent(source.body))),
                dataEncryptionKey: await wrap(reviewKey, 'review') };
            stored = content;
            fixture.inventory = [fixture.inventory[0]!, content];
            return deriveArtifactStoredKindV1(header);
        };
        const publish = async (storedKind: ReturnType<typeof deriveArtifactStoredKindV1>, addsFinding = false) => {
            const cursor = ++fixture.currentCursor;
            changes.splice(0, changes.length, { cursor, changedAt: updatedAt + cursor, kind: 'artifact', entityId: reviewId,
                hint: { artifactKinds: [storedKind], ...(addsFinding ? {
                    reviewScope: { v: 1, projectSourceId: null, workflowId: null },
                    reviewComments: { v: 1, changes: [{ commentId: 'finding-1', serverRevision: 1, state: 'open' }] },
                } : {}) } });
            await act(async () => {
                socket.trigger('update', { id: `round-change-${cursor}`, createdAt: updatedAt + cursor, seq: cursor,
                    body: { t: 'account-change', changeKinds: ['artifact'], entityIds: [reviewId], artifactKinds: [storedKind] } });
                await vi.waitFor(async () => expect((await fixture.readChangesCursorState()).live).toBe(String(cursor)));
            });
            expect.soft(page.findHostByTestId(row(1))).not.toBeNull();
            snapshots.push({ pending: page.findHostByTestId('results:pending') !== null,
                browserLoaded: storage.getState().artifactBrowserLoaded,
                kindsLoaded: storage.getState().artifactInventoryKindsLoaded });
        };
        try {
            const running = ofDocument(reviewId, artifact.id, 1, updatedAt + 1, { state: 'running', finishedAt: null, startedAt: updatedAt + 1 });
            const kind = await setRound(running, 1);
            await publish(kind);
            const scope = storage.getState().settingsScope!;
            const docsRequest = { subjectKind: 'document', includeRoundEvidence: true, limit: 50 } as const;
            const reviewList = () => getReviewListSnapshot(reviewListKey(scope, docsRequest));
            await vi.waitFor(() => expect(reviewList().items?.[0]?.rounds?.[0]?.state).toBe('running'));
            listed = { ...running, rounds: [{ ...running.rounds[0]!, toDecide: 1 }] };
            await publish(kind, true);
            await vi.waitFor(() => expect(reviewList().items?.[0]?.counts.needsDecision).toBe(1));
            await publish(await setRound(ofDocument(reviewId, artifact.id, 1, updatedAt + 3, {
                startedAt: updatedAt + 1, toDecide: 1,
            }), 2));
            const noticeCursor = fixture.currentCursor + 1;
            await act(async () => {
                socket.trigger('update', { id: 'notice-created', createdAt: notice.createdAt, seq: 100 + noticeCursor,
                    body: { t: 'new-artifact', artifactId: noticeId, seq: notice.seq,
                        header: noticeHeader, headerVersion: notice.headerVersion, body: noticeBody, bodyVersion: notice.bodyVersion,
                        dataEncryptionKey: noticeEnvelope, createdAt: notice.createdAt, updatedAt: notice.updatedAt } });
                await vi.waitFor(() => expect(storage.getState().artifacts[noticeId]?.availability)
                    .toEqual({ kind: 'locked', reason: 'decryption_failed' }));
            });
            expect(storage.getState().artifactBrowserArtifacts[noticeId]).toBeDefined();
            expect.soft(page.findHostByTestId('results:pending') !== null).toBe(false);

            const noticeKind = deriveArtifactStoredKindV1(noticeFixture.header);
            fixture.inventory.push(notice);
            fixture.currentCursor = noticeCursor;
            changes.splice(0, changes.length, { cursor: noticeCursor, changedAt: notice.updatedAt, kind: 'artifact', entityId: noticeId,
                hint: { artifactKinds: [noticeKind] } });
            await act(async () => {
                socket.trigger('update', { id: 'notice-change', createdAt: notice.updatedAt, seq: noticeCursor,
                    body: { t: 'account-change', changeKinds: ['artifact'], entityIds: [noticeId], artifactKinds: [noticeKind] } });
                await vi.waitFor(() => expect(storage.getState().artifacts[noticeId]).toMatchObject({
                    isDecrypted: true, kindHint: 'account_notice.v1',
                }));
            });
            expect(fixture.headerReads).toContainEqual([noticeId]);
            expect(storage.getState().artifactBrowserArtifacts[noticeId]).toBeUndefined();
            expect.soft(page.findHostByTestId('results:pending') !== null).toBe(false);
            const finding = t('reviewWalkthrough.detail.glanceToDecide', { count: 1 });
            const header = () => {
                const value = storage.getState().artifacts[reviewId];
                return value ? { isDecrypted: value.isDecrypted, kindHint: value.kindHint, bodyVersion: value.bodyVersion } : null;
            };
            await vi.waitFor(() => expect(
                reviewList().items?.map(({ reviewId, state }) => ({ reviewId, state })),
            ).toEqual([{ reviewId, state: 'completed' }]));
            expect.soft(fixture.headerReads.filter(ids => ids.includes(reviewId))).toEqual([[reviewId], [reviewId], [reviewId]]);
            expect.soft(header()).toEqual({ isDecrypted: true, kindHint: 'review.v1', bodyVersion: 2 });
            expect.soft(snapshots.map(({ pending, browserLoaded, kindsLoaded }) => ({
                pending, browserLoaded, returnedItemsLoaded: kindsLoaded.includes(RETURNED_ITEM_ARTIFACT_KIND_V1),
            }))).toEqual(Array.from({ length: 3 }, () => ({
                pending: false, browserLoaded: true, returnedItemsLoaded: true,
            })));
            expect.soft(browserTransitions).toEqual([]);

            await vi.waitFor(() => expect({
                rounds: reviewList().items?.[0]?.rounds,
                addressedRead: queries.some(query => Array.isArray(query.includeRoundEvidence)
                    && query.includeRoundEvidence.some(address => address.reviewId === reviewId && address.roundOrdinal === 1)),
                didRenderFinding: page.getTextContent().includes(finding),
            }).toMatchObject({
                rounds: [{ subject: { artifactId: artifact.id, bodyVersion: 1 } }],
                didRenderFinding: true, addressedRead: true,
            }));
            expect(page.findHostByTestId('results:pending')).toBeNull();
        } finally {
            unsubscribe();
        }
    });

    it('shows the empty state after a successful read', async () => {
        const page = await openPage({ serverId: serverId(), sessionId });
        await vi.waitFor(() => expect(page.findHostByTestId('results:empty')).not.toBeNull());
        expect(listRequests()).toHaveLength(1);
        expect(page.getTextContent()).toContain(t('sessionWork.allResults.emptyTitle'));
    });

    it('retries the first failure and keeps rows under the stale line after a later failure', async () => {
        fixture.listFailure = 403;
        const page = await openPage({ serverId: serverId(), sessionId });
        await vi.waitFor(() => expect(page.findHostByTestId('results:failed')).not.toBeNull());
        const beforeRetry = listRequests().length;
        fixture.listFailure = null;
        fixture.inventory = [document(1, 'Retained return')];
        await pressRetry(page);
        await vi.waitFor(() => expect(page.findHostByTestId(row(1))).not.toBeNull());
        expect(listRequests()).toHaveLength(beforeRetry + 1);
        expect(page.findHostByTestId('results:failed')).toBeNull();

        fixture.listFailure = 403;
        const beforeRefresh = listRequests().length;
        await act(async () => {
            await expect(fixture.recoverSnapshot()).rejects.toMatchObject({ code: 'artifact_access_forbidden' });
        });
        await vi.waitFor(() => expect(page.findHostByTestId('results:stale')).not.toBeNull());
        expect(page.findHostByTestId(row(1))).not.toBeNull();
        expect(listRequests()).toHaveLength(beforeRefresh + 1);
        const content = page.getTextContent();
        expect(content).toContain(t('sessionWork.allResults.stale'));
        expect(content.indexOf(t('sessionWork.allResults.stale'))).toBeLessThan(content.indexOf('Retained return'));
    });

    it.each(['project', 'session'] as const)('explains that an address for another Home cannot show %s results here', async address => {
        const other = await fixture.network.addHome('https://other-results.example.test', 'other-results-account');
        answer = async url => url.origin === other.serverUrl && url.pathname === '/v1/account/project-rows/list'
            ? Response.json({ error: 'forbidden' }, { status: 403 }) : null;
        const page = await openPage(address === 'project' ? { serverId: other.id, workspaceRefId } : { serverId: other.id, sessionId });
        expect(page.getTextContent()).toContain(t('sessionWork.allResults.otherHomeBody'));
        expect(listRequests()).toHaveLength(0);
        expect(fixture.network.httpRequests.map(request => new URL(request.url))
            .filter(url => url.origin === other.serverUrl && url.pathname === '/v1/account/project-rows/list')).toEqual([]);
    });

    it.each([
        ['names no project', () => ({ serverId: serverId() })],
        ['names a project this Home does not know', () => ({ serverId: serverId(), workspaceRefId: 'gone-checkout' })],
    ])('says that the project is missing and leads back to Projects when the address %s', async (_case, address) => {
        const page = await openPage(address());
        await vi.waitFor(() => expect(page.getTextContent()).toContain(t('projects.identity.openMissingTitle')));
        await page.pressByTestIdAsync('project-open-resolution-action');
        expect(navigation.push).toHaveBeenCalledExactlyOnceWith('/projects');
        expect(listRequests()).toHaveLength(0);
    });

    it.each([['desk', 1440], ['phone', 390]] as const)('lists a posted snapshot as a snapshot of its conversation, never as an agent\'s work (%s)', async (_, width) => {
        fixture.inventory = [document(1, 'Sales board', { mime: 'text/html',
            returned: { v: 1, at: 30, by: { kind: 'account', id: fixture.accountId, sessionId }, source: { itemId: 'kept-page', revision: '3' } } }, 1)];
        const page = await openPage({ serverId: serverId(), sessionId }, width);
        await vi.waitFor(() => expect(page.findHostByTestId(row(1))).not.toBeNull());
        const said = textOf(page.findHostByTestId(row(1))!);
        expect(said).toContain('Sales board');
        expect(said).toContain(t('sessionWork.allResults.snapshot'));
        expect(page.findHostByTestId(`${row(1)}:by`)).not.toBeNull();
        expect(said).not.toContain(t('artifacts.browser.provenance.agentWork'));
    });

    const itemUrl = 'https://tasks.example.test/garden/42';
    function sourceItem(index: number, title: string, item: Readonly<Record<string, unknown>> = { kind: 'source_item', title, address: { kind: 'url', url: itemUrl } }) {
        return createPlainArtifactHttpFixture({
            id: id(index), rawHeader: { kind: RETURNED_ITEM_ARTIFACT_KIND_V1, title, item },
            provenance: { returned }, access: 'owner', ownerAccountId: fixture.accountId,
            title, isDecrypted: true, headerVersion: 1, bodyVersion: 1, body: null,
            seq: index, createdAt: updatedAt - 1000, updatedAt,
        }, fixture.accountId);
    }

    it.each([1440, 390])('lists an item of another source by its name and place, and opens it there, at width %i', async width => {
        const pullRequestUrl = 'https://github.com/example/garden/pull/12';
        fixture.inventory = [sourceItem(1, 'Plant the cedar'), document(2, 'Checklist'), sourceItem(3, pullRequestUrl, { kind: 'pull_request', url: pullRequestUrl })];
        const page = await openPage({ serverId: serverId(), sessionId }, width);
        await vi.waitFor(() => expect(page.findHostByTestId(row(1))).not.toBeNull());
        const said = () => textOf(page.findHostByTestId(row(1))!);
        expect(said()).toContain('Plant the cedar');
        expect(said()).toContain('tasks.example.test');
        expect(said().split(t('sessionInstructions.currentVersion'))).toHaveLength(2);
        expect(said()).not.toContain(t('artifacts.browser.history.version', { n: 1 }));
        expect(page.findHostByTestId(`${row(1)}:standing`)).toBeNull();
        expect(textOf(page.findHostByTestId(row(2))!)).toContain(t('artifacts.browser.history.version', { n: 1 }));

        const open = vi.spyOn(ReactNative.Linking, 'openURL').mockRejectedValueOnce(new Error('No browser')).mockResolvedValue(true);
        await page.pressByTestIdAsync(row(1));
        await vi.waitFor(() => expect(said()).toContain(t('common.unavailable')));
        await page.pressByTestIdAsync(row(1));
        await vi.waitFor(() => expect(open.mock.calls).toEqual([[itemUrl], [itemUrl]]));
        await vi.waitFor(() => expect(said()).not.toContain(t('common.unavailable')));
        expect(textOf(page.findHostByTestId(row(3))!)).toContain('example/garden');
        expect(textOf(page.findHostByTestId(row(3))!)).not.toContain(pullRequestUrl);
        await page.pressByTestIdAsync(row(3));
        await vi.waitFor(() => expect(open).toHaveBeenLastCalledWith(pullRequestUrl));
        expect(navigation.pushRetainingCurrent).not.toHaveBeenCalled();
        expect(navigation.push).not.toHaveBeenCalled();
        expect(page.findHostByTestId('results:detail')).toBeNull();
    });

    it.each([1440, 390])('offers only to take an item of another source out of the list, at width %i', async width => {
        fixture.inventory = [sourceItem(1, 'Plant the cedar'), document(2, 'Checklist')];
        const deleted: string[] = [];
        answer = async (url, init) => {
            if (init?.method !== 'DELETE' || !url.pathname.startsWith('/v1/artifacts/')) return null;
            deleted.push(url.pathname);
            return Response.json({ success: true });
        };
        const { Modal } = await import('@/modal');
        vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
        const page = await openPage({ serverId: serverId(), sessionId }, width);
        await vi.waitFor(() => expect(page.findHostByTestId(row(1))).not.toBeNull());
        if (width === 390) {
            expect(page.findHostByTestId(`${row(2)}:menu`)).toBeNull();
            await page.pressByTestIdAsync(`${row(1)}:menu`);
            await page.pressByTestIdAsync(`${row(1)}:menu.delete`);
        } else {
            const menus = page.findAll(node => node.props.testID === `${row(1)}:menu` || Array.isArray(node.props.secondaryActions) && node.props.secondaryActions.length > 0);
            expect(menus).not.toHaveLength(0);
            const actions = menus.find(node => Array.isArray(node.props.secondaryActions))!;
            expect(actions.props.secondaryActions.map((action: { id: string }) => action.id)).toEqual(['delete']);
            await act(async () => { await actions.props.onSecondaryAction('delete'); });
        }
        await vi.waitFor(() => expect(deleted).toEqual([expect.stringContaining(id(1))]));
        await vi.waitFor(() => expect(page.findHostByTestId(row(1))).toBeNull());
        expect(page.findHostByTestId(row(2))).not.toBeNull();
        expect(navigation.replace).not.toHaveBeenCalled();
    });

    it('closes a withdrawn result beside the table and leaves the other row', async () => {
        fixture.inventory = [document(1, 'Withdrawn return', { returned }, 1), document(2, 'Kept return')];
        const page = await openPage({ serverId: serverId(), sessionId });
        await vi.waitFor(() => expect(page.findHostByTestId(row(1))).not.toBeNull());
        await page.pressByTestIdAsync(row(1));
        await vi.waitFor(() => expect(page.getTextContent()).toContain('Saved text for Withdrawn return'));
        await act(async () => { storage.getState().deleteArtifact(id(1), 'unavailable'); });
        expect(page.findHostByTestId('results:detail')).toBeNull();
        expect(page.findHostByTestId(row(1))).toBeNull();
        expect(page.findHostByTestId(row(2))).not.toBeNull();
    });

    it('shows a readable encrypted return while leaving a locked one out', async () => {
        const { ArtifactEncryption } = await import('@/sync/encryption/artifactEncryption');
        const { Encryption } = await import('@/sync/encryption/encryption');
        const { sealArtifactHeader } = await import('@/sync/domains/artifacts/artifactSealedHeader');
        const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
        const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
        const { sync, syncSwitchServer } = await import('@/sync/sync');
        const secret = new Uint8Array(32).fill(11);
        const key = new Uint8Array(32).fill(21);
        const accountId = 'encrypted-results-account';
        const credentials = { token: createAccountTokenForTests(accountId), secret: encodeBase64(secret, 'base64url') };
        const home = await fixture.network.addHome('https://encrypted-results.example.test', accountId, { credentials, encryptionMode: 'e2ee' });
        const codec = new ArtifactEncryption(key);
        const wrap = async (seed: Uint8Array) => encodeBase64(await (await Encryption.create(seed))
            .encryptEncryptionKey(key, { suite: 'legacy', purpose: 'artifact' }));
        answer = async url => {
            if (url.origin !== home.serverUrl) return null;
            if (url.pathname === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 1 });
            if (url.pathname === '/v1/account/encryption/currentness') return Response.json(createLegacyAccountEncryptionCurrentnessFixture({ secret }));
            if (url.pathname === '/v1/account/project-rows/list') return Response.json({ status: 'listed', coverage: 'complete', rows: [] });
            if (url.pathname === '/v2/account/settings') return Response.json({ content: null, version: 0 });
            if (url.pathname === '/v1/account/profile') return Response.json({ ...(await import('@/sync/domains/profiles/profile')).profileDefaults, id: accountId });
            return null;
        };
        fixture.inventory = await Promise.all(['Readable encrypted return', 'Locked encrypted return'].map(async (title, index) => {
            const artifact = document(index + 1, title);
            return { ...artifact, ownerAccountId: accountId, encryptionMode: 'e2ee' as const,
                header: await sealArtifactHeader(codec, artifact.id, { kind: 'markdown', title }, { ownerAccountId: accountId }),
                provenance: await sealArtifactPrivateRevisionMetadata({ mode: 'e2ee', artifactId: artifact.id, bodyVersion: 3,
                    provenance: { returned: { ...returned, bodyVersion: 2 } }, contentDataKey: key }),
                dataEncryptionKey: await wrap(index === 0 ? secret : new Uint8Array(32).fill(31)), body: undefined };
        }));
        await syncSwitchServer(null);
        await upsertAndActivateServer({ serverUrl: home.serverUrl });
        await restoreConnectionToActiveServer(credentials);
        expect(await sync.awaitBootstrapForegroundAcquisition()).toBe(true);
        expect(storage.getState().settingsScope).toMatchObject({ serverId: resolveServerProfileScopeIdForIdentifier(home.id), accountId });
        const page = await openPage({ serverId: serverId(), sessionId });
        await vi.waitFor(() => expect(page.getTextContent()).toContain('Readable encrypted return'));
        expect(documentPages()).toEqual([2]);
        expect(page.findHostByTestId(row(2))).toBeNull();
        expect(page.getTextContent()).not.toContain('Locked encrypted return');
        // It came back again in version 2, and somebody has edited it since.
        expect(textOf(page.findHostByTestId(row(1))!)).toContain(t('artifacts.browser.history.version', { n: 2 }));
        expect(textOf(page.findHostByTestId(row(1))!)).toContain(t('sessionWork.allResults.latest', { n: 3 }));
    });

    it('opens a 200-return inventory in one list request beside the one for items, and reads nothing for a row that is not on screen', async () => {
        fixture.inventory = Array.from({ length: 200 }, (_, index) => document(index + 1, `Return ${index + 1}`));
        const page = await openPage({ serverId: serverId(), sessionId });
        await vi.waitFor(() => expect(page.findHostByTestId(row(200))).not.toBeNull());
        expect(documentPages()).toEqual([200]);
        // One list of results, one of items of other sources and, once, the person's own list of kept live pages.
        expect(artifactRequests().map(url => url.pathname).sort()).toEqual(['/v1/artifacts', '/v1/artifacts', expect.stringMatching(/^\/v1\/artifacts\/(?!11111111)/u)]);
    });

    type HeldReview = Parameters<typeof createReviewListResponseFixture>[0][number];
    /** The Home's list: newest change first, a page at a time, for the asked conversations or for every document. */
    function holdReviews(reviews: readonly HeldReview[]) {
        const asked: ReviewListRequestV1[] = [];
        const newest = [...reviews].sort((left, right) => (right.updatedAt ?? 2) - (left.updatedAt ?? 2));
        answer = async (url, init) => {
            if (url.pathname !== '/v1/reviews/list' || !init?.body) return null;
            const query = ReviewListHttpBodyV1Schema.parse(JSON.parse(String(init.body)));
            asked.push(query);
            const matching = newest.filter(({ reviewId, sourceSessionId, rounds }) => query.reviewIds ? query.reviewIds.includes(reviewId)
                : query.subjectKind === 'document' ? rounds.at(-1)?.subject
                    : sourceSessionId !== null && query.sourceSessionIds?.includes(sourceSessionId));
            const from = Number(query.cursor ?? 0);
            const next = from + query.limit!;
            return Response.json(createReviewListResponseFixture(matching.slice(from, next), fixture.accountId, next < matching.length ? String(next) : null, query.includeRoundEvidence));
        };
        return asked;
    }
    const code = (reviewId: string, at: number, more: Partial<HeldReview['rounds'][number]> = {}): HeldReview =>
        ({ reviewId, sourceSessionId: sessionId, updatedAt: at, rounds: [{ state: 'completed', finishedAt: at, ...more }] });
    const ofDocument = (reviewId: string, artifactId: string, bodyVersion: number, at: number, more: Partial<HeldReview['rounds'][number]> = {}): HeldReview =>
        ({ reviewId, sourceSessionId: null, updatedAt: at, rounds: [{ state: 'completed', finishedAt: at, subject: { artifactId, bodyVersion }, ...more }] });
    const reviewRow = (reviewId: string, ordinal = 1) => `results:row:review:${reviewId}:${ordinal}`;
    const nameConversation = () => act(async () => { storage.getState().applySessions([createSessionFixture({ id: sessionId, serverId: serverId(),
        metadata: { path: '/repo/results', host: 'runner', summary: { text: 'Count the teapots', updatedAt: 1 } } as never })]); });

    it.each([
        { scenario: 'competing Reviews', width: 1440, running: false, withdrawn: false },
        { scenario: 'a running round', width: 390, running: true, withdrawn: false },
        { scenario: 'withdrawn access', width: 390, running: false, withdrawn: true },
    ])('opens the Document Review named by the real results row with $scenario', async ({ width, running, withdrawn }) => {
        const { ArtifactDetailScreen } = await import('@/app/(app)/artifacts/[id]');
        const { hrefForDestinationRef, resolveCompactAppDestinations, resolveDestinationRefFromHref } =
            await import('@/components/appShell/destinations/compactAppDestinationCatalog');
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            search: true, externalSessions: false, inbox: false, workflows: false, friends: false,
        } });
        const subject = { artifactId: id(1), bodyVersion: 1 };
        const finished = ofDocument('finished-reading', id(1), 1, updatedAt + 30, {
            state: 'partial', startedAt: updatedAt + 1, hasFinding: false,
        });
        const reviews = running
            ? [{ ...finished, updatedAt: updatedAt + 40, rounds: [
                ...finished.rounds, { state: 'running' as const, finishedAt: null, startedAt: updatedAt + 40, subject },
            ] }]
            : [finished, ofDocument('earlier-finish', id(1), 1, updatedAt + 20, { startedAt: updatedAt + 10 })];
        fixture.inventory = [document(1, 'Letter', { returned }, 1)];
        holdReviews(reviews);
        const list = answer!;
        let canOpen = true;
        answer = async (url, init) => {
            if (url.pathname === '/v1/reviews/comments') return Response.json({ items: [], cursor: null });
            if (url.pathname !== '/v1/reviews/get') return list(url, init);
            const { reviewId } = ReviewGetHttpBodyV1Schema.parse(JSON.parse(String(init?.body)));
            const stored = createReviewListResponseFixture(reviews.filter(review => review.reviewId === reviewId), fixture.accountId).items[0];
            if (!stored || (!canOpen && reviewId === finished.reviewId)) return Response.json({ error: 'review_not_found' }, { status: 404 });
            const { needsYou, roundEvidence, ...review } = stored;
            return Response.json({ review, contentArtifact: roundEvidence!.contentArtifact,
                human: { reviewId, roundOrdinal: review.currentRoundOrdinal, requests: [], verdicts: [], needsYou } });
        };
        async function openDocument(href: string) {
            const ref = resolveDestinationRefFromHref(catalog, href);
            if (!ref) throw new Error(`No workspace destination for ${href}`);
            return renderScreen(<DestinationInstanceContext.Provider value={{
                tabId: 'results-document', ref, pathname: new URL(href, 'https://app.test').pathname,
                focused: true, visible: true, isFocused: () => true, navigation,
            }}><InjectedAuthProvider credentials={null}>
                <AppPaneProvider><ArtifactDetailScreen /></AppPaneProvider>
            </InjectedAuthProvider></DestinationInstanceContext.Provider>);
        }
        /** The row names its newest round; the document's page opens that one. */
        async function expectNamedRound(view: Screen) {
            if (running) {
                await vi.waitFor(() => expect(view.getTextContent()).toContain(t('documentReview.readingHint')));
                await view.pressByTestIdAsync('document-review:open');
                expect(navigation.push).toHaveBeenLastCalledWith(reviewViewRoute(finished.reviewId, { serverId: serverId(), roundOrdinal: 2 }));
                return;
            }
            await vi.waitFor(() => {
                const details = view.findHostByTestId('document-review.detail');
                expect(details ? textOf(details) : '').toContain(t('reviewWalkthrough.collection.statePartial'));
            });
            await view.pressByTestIdAsync('document-review:open');
            expect(navigation.push).toHaveBeenLastCalledWith(reviewViewRoute(finished.reviewId, { serverId: serverId(), roundOrdinal: 1 }));
        }
        const page = await openPage({ serverId: serverId(), sessionId }, width);
        const standing = t(running ? 'reviewWalkthrough.collection.stateRunning' : 'reviewWalkthrough.detail.glancePartialNoFindings');
        await vi.waitFor(() => expect(page.getTextContent()).toContain(standing));
        canOpen = !withdrawn;
        await page.pressByTestIdAsync(row(1));
        if (width === 1440) {
            await expectNamedRound(page);
            await page.pressByTestIdAsync('results:detail:openAsPage');
        }
        const href = String(navigation.pushRetainingCurrent.mock.lastCall?.[0]);
        const documentPage = await openDocument(href);
        try {
            if (withdrawn) {
                await vi.waitFor(() => expect(documentPage.getTextContent()).toContain(t('artifacts.notFoundReason')));
                expect(documentPage.findHostByTestId('document-review:open')).toBeNull();
            } else {
                await expectNamedRound(documentPage);
            }
        } finally { await documentPage.unmount(); }

        if (running) {
            const { createWorkspaceNavigationHistory, recordWorkspaceNavigation, stepWorkspaceNavigation } =
                await import('@/components/appShell/workspace/workspaceNavigationHistory');
            const documentRef = resolveDestinationRefFromHref(catalog, href)!;
            const reloaded = hrefForDestinationRef(catalog, documentRef);
            expect(reloaded).not.toBeNull();
            const reopened = await openDocument(reloaded!);
            try { await expectNamedRound(reopened); } finally { await reopened.unmount(); }

            const resultsHref = `${pathname}?${new URLSearchParams({ serverId: serverId(), sessionId })}`;
            const history = [
                { tabId: 'all-results', href: resultsHref },
                { tabId: 'results-document', href: reloaded! },
                { tabId: 'review-round', href: String(navigation.push.mock.lastCall?.[0]) },
            ].reduce((history, entry) => recordWorkspaceNavigation(history, {
                tabId: entry.tabId, groupId: 'main', target: resolveDestinationRefFromHref(catalog, entry.href)!,
            }), createWorkspaceNavigationHistory());
            const backToDocument = stepWorkspaceNavigation(history, -1);
            const restored = await openDocument(hrefForDestinationRef(catalog, backToDocument.entry!.target)!);
            try { await expectNamedRound(restored); } finally { await restored.unmount(); }
            const backToResults = stepWorkspaceNavigation(backToDocument.history, -1);
            expect(hrefForDestinationRef(catalog, backToResults.entry!.target)).toBe(resultsHref);
            expect(page.getTextContent()).toContain(standing);
            await page.pressByTestIdAsync(row(1));
            expect(navigation.pushRetainingCurrent).toHaveBeenLastCalledWith(href);

            const plain = await openDocument(artifactViewRoute(id(1), { serverId: serverId(), bodyVersion: 1 }));
            try {
                await vi.waitFor(() => expect(plain.getTextContent()).toContain(t('documentReview.readingHint')));
                await plain.pressByTestIdAsync('document-review:open');
                expect(navigation.push).toHaveBeenLastCalledWith(reviewViewRoute(finished.reviewId, { serverId: serverId(), roundOrdinal: 2 }));
            } finally { await plain.unmount(); }
        }
    });

    it.each([1440, 390])('lists the finished Reviews of a conversation that gave nothing else back, at width %i', async width => {
        holdReviews([
            { ...code('prices', 50), rounds: [
                { state: 'completed', finishedAt: 20 },
                { state: 'completed', finishedAt: 50, toDecide: 1 },
            ] },
            { ...code('letter', 40), rounds: [{ state: 'completed', finishedAt: 30 }, { state: 'completed', finishedAt: 40 }] },
            { ...code('labels', 60), rounds: [{ state: 'running', finishedAt: null }] },
            code('boxes', 70, { asksYou: true }),
            { ...code('foreign', 90), sourceSessionId: 'other-session' },
        ]);
        const page = await openPage({ serverId: serverId(), sessionId }, width);
        await nameConversation();
        await vi.waitFor(() => expect(page.findHostByTestId(reviewRow('letter', 2))).not.toBeNull());
        const letter = textOf(page.findHostByTestId(reviewRow('letter', 2))!);
        for (const words of ['Look at letter', 'Review', 'Count the teapots', 'Round 2', 'Nothing to fix']) expect(letter).toContain(words);
        const prices = page.findHostByTestId(`${reviewRow('prices', 2)}:standing`);
        expect(prices ? textOf(prices) : null).toBe(t('reviewWalkthrough.detail.glanceToDecide', { count: 1 }));
        const boxes = page.findHostByTestId(`${reviewRow('boxes')}:standing`);
        expect(boxes ? textOf(boxes) : null).toBe(t('reviewWalkthrough.detail.requestedFromYou'));
        for (const other of [reviewRow('letter'), reviewRow('prices'), reviewRow('labels'), reviewRow('foreign')]) {
            expect(page.findHostByTestId(other)).toBeNull();
        }
        await page.pressByTestIdAsync(reviewRow('prices', 2));
        expect(navigation.pushRetainingCurrent).toHaveBeenLastCalledWith(reviewViewRoute('prices', { serverId: serverId(), roundOrdinal: 2 }));
        expect(page.findHostByTestId('results:empty')).toBeNull();
        // The conversation whose work was reviewed didn't make the Review.
        expect(page.getTextContent()).not.toContain(t('sessionWork.allResults.madeBy'));
        await page.pressByTestIdAsync(reviewRow('letter', 2));
        expect(navigation.pushRetainingCurrent).toHaveBeenLastCalledWith(reviewViewRoute('letter', { serverId: serverId(), roundOrdinal: 2 }));
    });

    it('shows an older finished code Review verdict and reads it with the returned Document’s Review', async () => {
        fixture.inventory = [document(1, 'Letter', { returned }, 1)];
        const asked = holdReviews([
            { ...code('checks', updatedAt + 3), rounds: [
                { state: 'completed', changesRequested: true, finishedAt: updatedAt + 1 },
                { state: 'running', finishedAt: null },
            ] },
            ofDocument('letter', id(1), 1, updatedAt + 2),
        ]);
        const page = await openPage({ serverId: serverId(), sessionId });
        const standing = (key: string) => {
            const node = page.findHostByTestId(`${key}:standing`);
            return node ? textOf(node) : null;
        };
        await vi.waitFor(() => expect(standing(reviewRow('checks'))).toBe(t('reviewWalkthrough.detail.verdictChangesRequested')));
        expect(standing(row(1))).toContain(t('reviewWalkthrough.detail.glanceNoFindings'));
        expect(asked.filter(query => query.reviewIds)).toMatchObject([{
            reviewIds: ['checks', 'letter'],
            includeRoundEvidence: [{ reviewId: 'checks', roundOrdinal: 1 }, { reviewId: 'letter', roundOrdinal: 1 }],
        }]);
        await page.pressByTestIdAsync(reviewRow('checks'));
        expect(navigation.pushRetainingCurrent).toHaveBeenLastCalledWith(reviewViewRoute('checks', { serverId: serverId(), roundOrdinal: 1 }));
    });

    it.each([1440, 390])('says how a listed document was reviewed in its own row, by version, at width %i', async width => {
        const saved = updatedAt;
        fixture.inventory = [
            { ...document(1, 'Letter', { returned }, 1), acceptedVersions: [person(1, null)] },
            { ...document(2, 'Prices', { returned: { ...returned, bodyVersion: 2 } }, 2), acceptedVersions: [] },
            { ...document(3, 'Labels', { returned }, 1), acceptedVersions: [] },
            { ...document(4, 'Budget', { returned }, 1), acceptedVersions: [] },
            { ...document(5, 'Notice', { returned }, 2), acceptedVersions: [] },
        ];
        const asked = holdReviews([
            ofDocument('r-letter', id(1), 1, saved + 10), ofDocument('r-letter-before', id(1), 1, saved + 5, { toDecide: 3 }),
            { ...ofDocument('r-prices', id(2), 1, saved + 20), sourceSessionId: sessionId },
            ofDocument('r-other', id(9), 1, saved + 30),
            { ...ofDocument('r-budget', id(4), 1, saved + 40), canReadEvidence: false },
            { ...ofDocument('r-notice', id(5), 1, saved + 50, { toDecide: 1 }), sourceSessionId: sessionId },
        ]);
        const page = await openPage({ serverId: serverId(), sessionId }, width);
        const standing = (index: number) => page.findHostByTestId(`${row(index)}:standing`)!.findAll(node => typeof node.type === 'string'
            && node.children.length > 0 && node.children.every(child => typeof child === 'string')).map(textOf);
        await vi.waitFor(() => expect(standing(1)).toEqual(['You accepted it', 'Review: Nothing to fix']));
        expect(standing(2)).toEqual(['Not accepted yet']);
        // Nobody reviewed it, or this reader may not know: the page says neither.
        expect(standing(3)).toEqual(['Not accepted yet']);
        expect(standing(4)).toEqual(['Not accepted yet']);
        const finding = t('reviewWalkthrough.detail.glanceToDecide', { count: 1 });
        expect(standing(5)).toEqual(['Not accepted yet', t('sessionWork.allResults.reviewed', { version: 1, outcome: finding })]);
        for (const reviewId of ['r-letter', 'r-prices', 'r-other', 'r-notice']) expect(page.findHostByTestId(reviewRow(reviewId))).toBeNull();
        expect(asked).toHaveLength(3);
        expect(asked.find(query => query.reviewIds)?.includeRoundEvidence).toContainEqual({ reviewId: 'r-notice', roundOrdinal: 1 });
    });

    it('says beside a finished Review that an earlier one still reads the same version', async () => {
        fixture.inventory = [{ ...document(1, 'Letter', { returned }, 1), acceptedVersions: [] }];
        holdReviews([
            ofDocument('slow', id(1), 1, updatedAt + 1, { state: 'running', finishedAt: null, startedAt: updatedAt + 1, reviewers: ['claude'] }),
            ofDocument('quick', id(1), 1, updatedAt + 9, { startedAt: updatedAt + 2, reviewers: ['codex'] }),
        ]);
        const page = await openPage({ serverId: serverId(), sessionId });
        const standing = () => textOf(page.findHostByTestId(`${row(1)}:standing`)!);
        await vi.waitFor(() => expect(standing()).toContain(t('reviewWalkthrough.detail.glanceNoFindings')));
        expect(standing()).toContain(t('sessionWork.allResults.reviewed', { version: null, outcome: t('reviewWalkthrough.collection.stateRunning') }));
    });

    it.each([
        { change: 'a new round', sameReview: true, reply: 'outcome' },
        { change: 'a new Review', sameReview: false, reply: 'outcome' },
        { change: 'a new Review', sameReview: false, reply: 'absence' },
        { change: 'a new Review', sameReview: false, reply: 'failure' },
    ] as const)('keeps the document outcome for $change until the addressed read settles with $reply', async ({ sameReview, reply }) => {
        const { deriveArtifactStoredKindV1, REVIEW_ARTIFACT_KIND_V1 } = await import('@happier-dev/protocol/artifacts/artifactKindV1');
        const { REVIEW_LIST_ROUND_EVIDENCE_QUERY_V1 } = await import('@happier-dev/protocol/reviews/reviewListV1');
        const artifact = document(1, 'Letter', { returned }, 1);
        fixture.inventory = [artifact];
        const first = ofDocument('letter-checks', artifact.id, 1, updatedAt + 1);
        const later = ofDocument(sameReview ? first.reviewId : 'letter-checks-again', artifact.id, 1, updatedAt + 3,
            { startedAt: updatedAt + 2, toDecide: 1 });
        const laterOrdinal = sameReview ? 2 : 1;
        let listed = [first];
        let requested = false;
        const changes: import('@happier-dev/protocol/changes').ChangeEntry[] = [];
        const release = createDeferred<void>();
        answer = async (url, init) => {
            if (url.pathname === '/v2/changes') {
                return Response.json({ changes: changes.filter(change => change.cursor > Number(url.searchParams.get('after'))),
                    nextCursor: fixture.currentCursor });
            }
            if (url.pathname !== '/v1/reviews/list' || !init?.body) return null;
            const query = ReviewListHttpBodyV1Schema.parse(JSON.parse(String(init.body)));
            let selected = query.reviewIds ? listed.filter(row => query.reviewIds?.includes(row.reviewId))
                : query.subjectKind === 'document' ? listed : [];
            if (query.includeRoundEvidence?.some(address => address.reviewId === later.reviewId && address.roundOrdinal === laterOrdinal)) {
                requested = true;
                await release.promise;
                if (reply === 'failure') return Response.json({ error: 'forbidden' }, { status: 403 });
                if (reply === 'absence') selected = [];
            }
            const result = createReviewListResponseFixture(selected, fixture.accountId, null, query.includeRoundEvidence);
            const includeEvidence = query.includeRoundEvidence || url.searchParams.get(REVIEW_LIST_ROUND_EVIDENCE_QUERY_V1) === 'true';
            return Response.json({ ...result, items: result.items.map(item => ({
                ...item, roundEvidence: includeEvidence ? item.roundEvidence : undefined,
            })) });
        };
        const page = await openPage({ serverId: serverId(), sessionId }, 390);
        const standing = () => {
            const node = page.findHostByTestId(`${row(1)}:standing`);
            return node ? textOf(node) : '';
        };
        const previous = t('sessionWork.allResults.reviewed', {
            version: null, outcome: t('reviewWalkthrough.detail.glanceNoFindings'),
        });
        const replacement = t('sessionWork.allResults.reviewed', {
            version: null, outcome: t('reviewWalkthrough.detail.glanceToDecide', { count: 1 }),
        });
        try {
            await vi.waitFor(() => expect(standing()).toContain(previous));
            listed = sameReview ? [{ ...later, rounds: [...first.rounds, ...later.rounds] }] : [later, first];
            const socket = fixture.network.socketBoundaries.filter(boundary => boundary.socket.onAny.mock.calls.length > 0).at(-1);
            if (!socket) throw new Error('Expected the Account socket');
            const cursor = ++fixture.currentCursor;
            const kind = deriveArtifactStoredKindV1({ kind: REVIEW_ARTIFACT_KIND_V1 });
            changes.push({ cursor, changedAt: updatedAt + 3, kind: 'artifact', entityId: later.reviewId,
                hint: { artifactKinds: [kind], reviewScope: { v: 1, projectSourceId: null, workflowId: null } } });
            await act(async () => {
                socket.trigger('update', { id: 'letter-checks-change', seq: cursor, createdAt: updatedAt + 3,
                    body: { t: 'account-change', changeKinds: ['artifact'], entityIds: [later.reviewId],
                        artifactKinds: [kind] } });
            });
            await vi.waitFor(() => expect(requested).toBe(true));
            expect.soft(standing()).toContain(previous);
            expect(standing()).not.toContain(replacement);
            await page.pressByTestIdAsync(row(1));
            expect.soft(navigation.pushRetainingCurrent).toHaveBeenLastCalledWith(artifactViewRoute(artifact.id, {
                serverId: serverId(), bodyVersion: 1, reviewAddress: { reviewId: first.reviewId, roundOrdinal: 1 },
            }));

            release.resolve();
            if (reply === 'outcome') {
                await vi.waitFor(() => expect(standing()).toContain(replacement));
            } else if (reply === 'absence') {
                await vi.waitFor(() => expect(standing()).toContain(t('runs.runDetails.savedReviewUnavailable')));
            } else {
                await vi.waitFor(() => expect(page.findHostByTestId('results:stale')).not.toBeNull());
            }
            expect(standing()).not.toContain(previous);
            await page.pressByTestIdAsync(row(1));
            expect(navigation.pushRetainingCurrent).toHaveBeenLastCalledWith(artifactViewRoute(artifact.id, {
                serverId: serverId(), bodyVersion: 1,
                reviewAddress: reply === 'failure' ? undefined : { reviewId: later.reviewId, roundOrdinal: laterOrdinal },
            }));
        } finally { release.resolve(); }
    });

    it.each([
        ['running', null, 'reviewWalkthrough.collection.stateRunning'], ['failed', 30, 'reviewWalkthrough.collection.stateFailed'],
        ['cancelled', 30, 'reviewWalkthrough.collection.stateCancelled'],
    ] as const)('says that the newest round is %s instead of how the one before came out', async (state, finished, says) => {
        fixture.inventory = [document(1, 'Letter', { returned }, 1)];
        const subject = { artifactId: id(1), bodyVersion: 1 };
        const before = ofDocument('r-letter', id(1), 1, updatedAt + 10, { hasFinding: false });
        const held = (rounds: HeldReview['rounds']): HeldReview[] => [{ ...before, updatedAt: updatedAt + 30, rounds: [...before.rounds, ...rounds] }];
        holdReviews(held([{ state, finishedAt: finished && updatedAt + finished, startedAt: updatedAt + 20, subject }]));
        const page = await openPage({ serverId: serverId(), sessionId }, 1440);
        await vi.waitFor(() => expect(textOf(page.findHostByTestId(`${row(1)}:standing`)!)).toContain(t(says)));
        expect(textOf(page.findHostByTestId(`${row(1)}:standing`)!)).not.toContain(t('reviewWalkthrough.detail.glanceNoFindings'));
    });

    it('shows the returned edition’s own Review when later editions have been reviewed', async () => {
        fixture.inventory = [document(1, 'Letter', { returned }, 2), document(2, 'Memo', { returned }, 2),
            document(3, 'Notes', { returned }, 1)];
        const asked = holdReviews([
            ofDocument('letter-v1', id(1), 1, updatedAt + 1, { state: 'partial' }),
            ofDocument('letter-v2', id(1), 2, updatedAt + 2),
            { ...ofDocument('memo', id(2), 2, updatedAt + 3), rounds: [
                { state: 'completed', changesRequested: true, finishedAt: updatedAt + 2, subject: { artifactId: id(2), bodyVersion: 1 } },
                { state: 'completed', finishedAt: updatedAt + 3, subject: { artifactId: id(2), bodyVersion: 2 } },
            ] },
            { ...ofDocument('notes', id(3), 1, updatedAt + 4), cannotReadAddressedEvidence: true },
        ]);
        const page = await openPage({ serverId: serverId(), sessionId });
        const standing = (index: number) => textOf(page.findHostByTestId(`${row(index)}:standing`)!);
        await vi.waitFor(() => expect(standing(1)).toContain(t('sessionWork.allResults.reviewed', {
            version: 1, outcome: t('reviewWalkthrough.detail.glancePartialNoFindings'),
        })));
        expect(standing(2)).toContain(t('sessionWork.allResults.reviewed', {
            version: 1, outcome: t('reviewWalkthrough.detail.verdictChangesRequested'),
        }));
        expect(page.findHostByTestId(row(3))).not.toBeNull();
        const unreadable = page.findHostByTestId(`${row(3)}:standing`);
        expect(unreadable ? textOf(unreadable) : '').toContain(t('runs.runDetails.savedReviewUnavailable'));
        expect(page.findHostByTestId(reviewRow('notes'))).toBeNull();
        expect(asked.filter(query => query.includeRoundEvidence)).toMatchObject([{
            reviewIds: ['letter-v1', 'memo', 'notes'],
            includeRoundEvidence: [
                { reviewId: 'letter-v1', roundOrdinal: 1 },
                { reviewId: 'memo', roundOrdinal: 1 },
                { reviewId: 'notes', roundOrdinal: 1 },
            ],
        }]);
    });

    it('shows each returned edition’s own findings when a later round has a finding to decide', async () => {
        fixture.inventory = [document(1, 'Notice', { returned }, 2), document(2, 'Schedule', { returned }, 2)];
        const at = updatedAt + 1;
        holdReviews([false, true].map((hasFinding, index) => {
            const artifactId = id(index + 1);
            return { ...ofDocument(`review-${index}`, artifactId, 2, at + 1), rounds: [
                { state: 'completed', finishedAt: at, subject: { artifactId, bodyVersion: 1 }, hasFinding },
                { state: 'completed', finishedAt: at + 1, subject: { artifactId, bodyVersion: 2 }, hasFinding: true, toDecide: 1 },
            ] };
        }));
        const page = await openPage({ serverId: serverId(), sessionId });
        const standing = (index: number) => textOf(page.findHostByTestId(`${row(index)}:standing`)!);
        await vi.waitFor(() => {
            expect(standing(1)).toContain(t('sessionWork.allResults.reviewed', {
                version: 1, outcome: t('reviewWalkthrough.detail.glanceNoFindings'),
            }));
            expect(standing(2)).toContain(t('sessionWork.allResults.reviewed', {
                version: 1, outcome: t('reviewWalkthrough.detail.glanceAllDecided'),
            }));
        });
    });

    it('finds the Review of an old document behind sixty newer ones, and stops there', async () => {
        fixture.inventory = [document(1, 'Letter', { returned }, 1)];
        const asked = holdReviews([
            ofDocument('wanted', id(1), 1, updatedAt),
            ...Array.from({ length: 59 }, (_, index) => ofDocument(`newer-${index}`, id(100 + index), 1, updatedAt + 1000 + index)),
            ...Array.from({ length: 60 }, (_, index) => ofDocument(`older-${index}`, id(200 + index), 1, updatedAt - 5000 - index)),
        ]);
        const page = await openPage({ serverId: serverId(), sessionId });
        await vi.waitFor(() => expect(page.getTextContent()).toContain('Review: Nothing to fix'));
        expect(asked.filter(query => query.subjectKind === 'document').map(query => query.cursor ?? null)).toEqual([null, '50']);
    });

    it.each([0, 50, 200])('asks once for %i Reviews beside 200 results, and for the next only when the person reads on', async count => {
        fixture.inventory = Array.from({ length: 200 }, (_, index) => ({ ...document(index + 1, `Return ${index + 1}`), updatedAt: updatedAt - index * 1000 }));
        const asked = holdReviews(Array.from({ length: count }, (_, index) => code(`code-${index}`, updatedAt - index * 1000 - 500)));
        const page = await openPage({ serverId: serverId(), sessionId }, 390);
        const byConversation = () => asked.filter(query => query.sourceSessionIds);
        await vi.waitFor(() => expect(page.findHostByTestId(count > 0 ? reviewRow('code-49') : row(200))).not.toBeNull());
        expect(asked).toHaveLength(2);
        expect(byConversation()).toMatchObject([{ sourceSessionIds: [sessionId] }]);
        const order = () => page.findAll(node => typeof node.type === 'string' && /^results:row:[^:]+(:[^:]+:\d+)?$/u.test(node.props.testID ?? '')).map(node => node.props.testID as string);
        if (count < 200) { expect(order()).toHaveLength(200 + count); return; }
        // What is older than the Reviews read so far waits, so the next ones come in below.
        const before = order();
        expect(before).toHaveLength(100);
        const list = page.findAll(node => typeof node.props.onEndReached === 'function')[0]!;
        await act(async () => { list.props.onEndReached({ distanceFromEnd: 0 }); });
        await vi.waitFor(() => expect(order()).toHaveLength(200));
        expect(order().slice(0, before.length)).toEqual(before);
        expect(byConversation().map(query => query.cursor ?? null)).toEqual([null, '50']);
    });

    it('lists the Reviews of a Project whose conversations nothing else has read, the later pages as the person reads on', async () => {
        const asked = holdReviews([...Array.from({ length: 60 }, (_, index) => code(`code-${index}`, updatedAt - index * 1000)),
            { ...code('earlier', updatedAt - 100_000), sourceSessionId: 'earlier-session' }]);
        const reviews = answer!;
        const sessionPages: Array<string | null> = [];
        const features = createRootLayoutFeaturesResponse({ features: { sessions: { enabled: true, filteredListing: { enabled: true, projectSelectorVersion: 1 } },
            workflows: { enabled: false }, automations: { enabled: false }, social: { friends: { enabled: false } } } });
        const sessions = createCompactSessionListFetchBoundary(async (path, init) => {
            const { pathname: asks } = new URL(path, 'https://home.test');
            if (asks === '/v1/features' || asks === '/v1/features/authenticated') return Response.json(features);
            if (asks !== '/v2/sessions/query') return null;
            const { cursor = null } = JSON.parse(String(init.body)) as { cursor?: string | null };
            sessionPages.push(cursor);
            const conversation = cursor === null ? sessionId : 'earlier-session';
            const session = createSessionFixture({ id: conversation });
            const nextCursor = cursor === null ? 'cursor_v2_page:1' : null;
            return Response.json({ sessions: [{ ...createPlainSessionCurrentProjectionRecordFixture({ id: conversation,
                metadata: { path: '/repo/results', host: 'runner', machineId: 'results-machine' } }),
                viewer: createSessionOwnerViewerFixture(session) }],
            nextCursor, hasNext: nextCursor !== null, attentionNextCursor: null, attentionHasNext: false });
        });
        answer = async (url, init) => await reviews(url, init) ?? await sessions(url.href, init);
        await getServerFeaturesSnapshot({ serverId: serverId(), force: true });
        const page = await openPage({ serverId: serverId(), workspaceRefId }, 390);
        await vi.waitFor(() => expect(page.findHostByTestId(reviewRow('code-49'))).not.toBeNull());
        expect(asked).toMatchObject([{ sourceSessionIds: [sessionId] }]);
        expect(sessionPages).toEqual([null]);
        const readOn = async () => {
            const list = page.findAll(node => typeof node.props.onEndReached === 'function')[0]!;
            await act(async () => { list.props.onEndReached({ distanceFromEnd: 0 }); });
        };
        await readOn();
        await vi.waitFor(() => expect(page.findHostByTestId(reviewRow('code-59'))).not.toBeNull());
        await readOn();
        await vi.waitFor(() => expect(page.findHostByTestId(reviewRow('earlier'))).not.toBeNull());
        // What was on screen stayed: the Reviews are asked anew for both conversations up to where they were.
        expect(page.findHostByTestId(reviewRow('code-59'))).not.toBeNull();
        expect(sessionPages).toEqual([null, 'cursor_v2_page:1']);
        expect(asked.at(-1)).toMatchObject({ sourceSessionIds: ['earlier-session', sessionId], cursor: '50' });
    });

    it('stops reading on when a later page of Reviews fails before anything is listed, until the person retries', async () => {
        // The first fifty still run, so nothing is listed from them.
        const asked = holdReviews([...Array.from({ length: 50 }, (_, index): HeldReview =>
            ({ ...code(`running-${index}`, updatedAt - index), rounds: [{ state: 'running', finishedAt: null }] })), code('finished', updatedAt - 100)]);
        const reviews = answer!;
        const later = () => asked.filter(query => query.cursor === '50');
        let down = true;
        answer = async (url, init) => {
            const response = await reviews(url, init);
            return down && response && asked.at(-1)?.cursor === '50' ? Response.json({ error: 'unavailable' }, { status: 503 }) : response;
        };
        const page = await openPage({ serverId: serverId(), sessionId });
        await vi.waitFor(() => expect(later()).not.toHaveLength(0));
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 1500)); });
        expect(later()).toHaveLength(1);
        await pressRetry(page);
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 1500)); });
        expect(later()).toHaveLength(2);
        down = false;
        await pressRetry(page);
        await vi.waitFor(() => expect(page.findHostByTestId(reviewRow('finished'))).not.toBeNull());
    });

    it('keeps the results when the Reviews could not be read, and reads them again on Retry', async () => {
        fixture.inventory = [document(1, 'Letter')];
        answer = async url => url.pathname === '/v1/reviews/list' ? Response.json({ error: 'internal' }, { status: 500 }) : null;
        const page = await openPage({ serverId: serverId(), sessionId });
        await vi.waitFor(() => expect(page.findHostByTestId('results:stale')).not.toBeNull());
        expect(page.findHostByTestId(row(1))).not.toBeNull();
        holdReviews([code('prices', updatedAt)]);
        await pressRetry(page);
        await vi.waitFor(() => expect(page.findHostByTestId(reviewRow('prices'))).not.toBeNull());
        expect(page.findHostByTestId('results:stale')).toBeNull();
    });

    /** The Tasks of this conversation, read through the same installed work items the App reads. */
    async function holdTasks(tasks: Readonly<Record<string, Omit<NonNullable<PluginWorkItemV1['task']>, 'address'>>>) {
        const lifetime = captureActiveServerAccountScopeLifetime()!;
        const item = (taskId: string, task: (typeof tasks)[string]): PluginWorkItemV1 => ({ title: taskId, category: null,
            linkedSessions: [{ serverId: serverId(), sessionId }], task: { address: { ownerAccountId: fixture.accountId, taskId }, ...task } });
        const installed = createExternalWorkItemsPluginFixture(Object.fromEntries(Object.entries(tasks).map(([taskId, task]) => [taskId, item(taskId, task)])));
        const { pluginId } = INTERNAL_TASK_SOURCE_V1;
        const platform = resolvePluginUiClientExecutablePlatform();
        const { workItems, ...others } = installed.plugin.manifest.contributes;
        const contributes = PluginContributesV2Schema.parse({ ...others, workItems: workItems!.map(one => ({ ...one, platforms: [platform] })) });
        const target = { ...installed.client, platform };
        const cache = createPluginReactNativeBundleCache();
        const identity = { pluginId, contributionId: 'work-items', platform: target.platform, artifactId: target.artifactId, artifactDigest: `sha256:${'a'.repeat(64)}` as const };
        cache.putInstalledArtifact({ identity, format: 'plainJs', bytes: new Uint8Array([0]) });
        const executionOrigin = { serverIdentityId: 'srv_results', materializationRef: { pluginId, machineId: 'machine', materializationId: 'current' } };
        const pluginVersion = installed.plugin.manifest.version;
        const source = { id: `${pluginId}/work-items`, pluginId, pluginVersion, occurrenceId: 'current', definition: contributes.workItems[0]!, executionOrigin };
        const composition = getInstalledPluginUiClientExecutableComposition();
        await composition.reconcile([{ pluginId, pluginVersion, contributes, target, executionOrigin, occurrenceId: source.occurrenceId,
            hostUiApiRange: '^1.0.0', authority: { serverId: serverId(), machineId: 'machine' }, cache, identity,
            moduleReference: { exportName: target.exportName }, accountLifetime: lifetime, isCurrent: lifetime.isCurrent,
            backend: { backendId: 'commonJs', available: true, async loadInstalledBundle() { return installed.activateClient; } } }]);
        const shell = { pluginUiProjection: { ...EMPTY_PLUGIN_UI_PROJECTION, workItemsById: { [source.id]: source } }, accountLifetime: lifetime,
            interactionEnabled: true, pluginBrowserProjection: null, phase: 'current' as const, machineId: 'machine', serverId: serverId(), platform,
            clientExecutableActivation: { status: 'ready' as const }, reloadClientExecutables: () => {}, reloadConnectedAccountProjection: () => {} };
        return {
            Shell: ({ children }: React.PropsWithChildren) => <AppShellPluginUiProjectionValueProvider value={shell}>{children}</AppShellPluginUiProjectionValueProvider>,
            change: (taskId: string, task: (typeof tasks)[string]) => installed.setItem(taskId, item(taskId, task)),
            stop: () => composition.reconcile([]),
        };
    }
    const cameBack = (...editions: ReadonlyArray<readonly [number, number]>) => ({ results: editions.map(([index, bodyVersion]) => ({ artifactId: id(index), bodyVersion })) });
    const ok = (taskId: string, version: number) => ({ ok: true, result: { status: 'applied', scope: { serverId: serverId(), accountId: fixture.accountId },
        todo: { id: taskId, title: taskId, state: 'completed', done: true, createdAt: 1, updatedAt: 2, version } } });

    it.each([1440, 390])('accepts several chosen results, each with its own outcome, and tries only what failed again, at width %i', async width => {
        const edition = (index: number, title: string, more: Partial<Readonly<Record<string, unknown>>> = {}, access: 'owner' | 'view' = 'owner', saved = 1) =>
            ({ ...document(index, title, { returned }, saved, undefined, access), acceptedVersions: [], ...more });
        fixture.inventory = [
            edition(1, 'Letter'), edition(2, 'Prices'), edition(3, 'Budget'), edition(4, 'Shop page'), edition(5, 'Shop pictures'),
            // These can't be accepted here: seen only, accepted before, a newer version was saved, and its Task is being worked on.
            edition(6, 'Seen only', {}, 'view'), edition(7, 'Accepted before', { acceptedVersions: [person(1, 'Sam')] }),
            edition(8, 'Edited since', {}, 'owner', 2), edition(9, 'Worked on again'),
        ];
        const waiting = (version: number, returnToAccept: number, ...editions: ReadonlyArray<readonly [number, number]>) =>
            ({ state: 'ready_for_review' as const, version, returnToAccept, returned: cameBack(...editions) });
        const held = await holdTasks({ letter: waiting(4, 4, [1, 1]), prices: waiting(7, 6, [2, 1]), shop: waiting(3, 3, [4, 1], [5, 1]),
            again: { state: 'started', version: 5, returned: cameBack([9, 1]) } });
        const accepts: string[] = [];
        let budgetFails = true;
        answer = async (url, init) => {
            if (init?.method !== 'POST' || !url.pathname.endsWith('/accept')) return null;
            accepts.push(url.pathname);
            return budgetFails ? Response.json({ error: 'internal' }, { status: 500 })
                : Response.json({ acceptedAt: 40, acceptedBy: { bodyVersion: 1, displayName: null }, actor: { kind: 'person' } });
        };
        const sent: unknown[] = [];
        changeTask.mockReset().mockImplementation(async ({ taskId, expectedVersion, claim }: { taskId: string; expectedVersion: number; claim: { kind: string; returnVersion: number } }) => {
            sent.push([taskId, expectedVersion, claim]);
            // Prices came back once more while this page still showed the earlier edition.
            if (taskId === 'prices') {
                held.change('prices', { state: 'ready_for_review', version: 9, returnToAccept: 9, returned: cameBack([2, 2]) });
                return { ok: true, result: { status: 'refused', reason: 'task_version_conflict' } };
            }
            held.change(taskId, { state: 'completed', version: expectedVersion + 1, returned: { ...cameBack(...(taskId === 'letter' ? [[1, 1]] as const : [[4, 1], [5, 1]] as const)),
                acceptedBy: { kind: 'person', accountId: fixture.accountId } } });
            return ok(taskId, expectedVersion + 1);
        });
        try {
            const page = await openPage({ serverId: serverId(), sessionId }, width, true, held.Shell);
            await vi.waitFor(() => expect(page.findHostByTestId(row(9))).not.toBeNull());
            const choose = (index: number, shiftKey = false) => act(async () => {
                invokeTestInstanceHandler(page.findHostByTestId(row(index)), 'onPress', { nativeEvent: { shiftKey }, preventDefault() {}, stopPropagation() {} });
            });
            const picturesIn = (index: number) => page.findHostByTestId(row(index))!.findAll(node => node.type === resultPictureType).length;
            expect(picturesIn(1)).toBe(1);
            const count = () => { const bar = page.findHostByTestId('results:selection'); return bar ? Number(/\d+/u.exec(textOf(bar))?.[0]) : 0; };
            await vi.waitFor(async () => { if (count() === 0) await choose(1, true); expect(count()).toBe(1); }, { timeout: 15_000 });
            for (const index of [6, 7, 8, 9]) { await choose(index); expect(count(), `result ${index}`).toBe(1); }
            await choose(2);
            await choose(3);
            expect(count()).toBe(3);
            // The Task takes its whole return, so both of its results are chosen and left together.
            await choose(4);
            expect(count()).toBe(5);
            await choose(5);
            expect(count()).toBe(3);
            await choose(5);
            expect(count()).toBe(5);
            // Every result keeps its picture while several are chosen; the mark stands on it.
            for (const index of [1, 8]) expect(picturesIn(index), `result ${index}`).toBe(1);

            await page.pressByTestIdAsync('results:selection:accept');
            await vi.waitFor(() => expect(page.findHostByTestId('work-piece-outcome')).not.toBeNull());
            expect(sent).toEqual([['letter', 4, { kind: 'accept', returnVersion: 4 }], ['prices', 7, { kind: 'accept', returnVersion: 6 }], ['shop', 3, { kind: 'accept', returnVersion: 3 }]]);
            expect(accepts).toEqual([`/v1/artifacts/${id(3)}/revisions/1/accept`]);
            expect(count()).toBe(0);
            const said = () => textOf(page.findHostByTestId('work-piece-outcome')!);
            expect(said()).toContain(t('stepIn.pieces.countAccepted', { count: 3 }));
            expect(said()).toContain(t('stepIn.pieces.countNot', { count: 2 }));
            const standing = (index: number) => textOf(page.findHostByTestId(`${row(index)}:standing`)!);
            await vi.waitFor(() => { for (const index of [1, 4, 5]) expect(standing(index)).toBe('You accepted it'); });
            for (const index of [2, 3]) expect(standing(index)).toBe('Not accepted yet');

            sent.length = 0;
            accepts.length = 0;
            budgetFails = false;
            await page.pressByTestIdAsync('work-piece-outcome-retry');
            await vi.waitFor(() => expect(said()).toContain(t('stepIn.pieces.countAccepted', { count: 4 })));
            // Still the edition that was chosen: what came back since was never looked at, so it is refused, and only it.
            expect(sent).toEqual([['prices', 9, { kind: 'accept', returnVersion: 6 }]]);
            expect(accepts).toEqual([`/v1/artifacts/${id(3)}/revisions/1/accept`]);
            expect(said()).toContain(`Prices: ${t('stepIn.pieces.changed')}`);
            await vi.waitFor(() => expect(standing(3)).toBe('You accepted it'));
            await page.pressByTestIdAsync('work-piece-outcome-close');
            expect(page.findHostByTestId('work-piece-outcome')).toBeNull();
        } finally { await held.stop(); }
    });

    /** Starts the selection with the first result, once the Tasks were read and it can be chosen. */
    const chooseFirst = (page: Screen) => vi.waitFor(async () => {
        if (!page.findHostByTestId('results:selection')) await act(async () => {
            invokeTestInstanceHandler(page.findHostByTestId(row(1)), 'onPress', { nativeEvent: { shiftKey: true }, preventDefault() {}, stopPropagation() {} });
        });
        expect(page.findHostByTestId('results:selection')).not.toBeNull();
    }, { timeout: 15_000 });

    // The Action, its executor and its refusals are the App's own here: only the Home's answers are given.
    it.each([
        { name: 'it came back again meanwhile', version: 5, says: () => t('stepIn.pieces.changed') },
        { name: 'somebody else accepted it first', version: 4, acceptedBy: 'sam', says: () => t('stepIn.pieces.changed') },
        { name: 'the person may not change it any more', refusal: [403, 'task_access_forbidden'], says: () => t('errors.permissionDenied') },
        { name: 'it is gone', refusal: [404, 'task_not_found'], says: () => t('inbox.actionOperations.taskUnavailable') },
        { name: 'the Home fails', refusal: [500, 'Internal Server Error'], says: () => t('errors.serverError') },
        { name: 'the Home can not be reached', refusal: 'unreachable', says: () => t('settingsPlugins.targetSelection.unreachableThisHome') },
    ] as const)('says in its own words why a result was not accepted: $name', async scenario => {
        changeTask.mockReset();
        fixture.inventory = [{ ...document(1, 'Letter', { returned }, 1), acceptedVersions: [] }];
        const held = await holdTasks({ letter: { state: 'ready_for_review', version: 4, returnToAccept: 4, returned: cameBack([1, 1]) } });
        const attempt = { sessionId: 'worker', runId: 'delivered-run' };
        const task = TaskResourceV1Schema.parse({ ownerAccountId: fixture.accountId, taskId: 'letter', access: 'owner', encryptionMode: 'plain',
            encryptedDataKey: null, version: 'version' in scenario ? scenario.version : 4, content: { t: 'plain', v: { id: 'letter', title: 'Letter',
                ...('acceptedBy' in scenario ? { done: true, state: 'completed', returnAcceptances: [{ returnVersion: 4, attempt, acceptedBy: { kind: 'person', accountId: scenario.acceptedBy } }] }
                    : { done: false, state: 'ready_for_review' }),
                createdAt: 1, updatedAt: 1, settledClaim: { attempt, expectedVersion: 3 } } } });
        const asked: string[] = [];
        answer = async (url, init) => {
            if (url.pathname === '/v1/kv/bulk') return Response.json({ values: [] });
            if (url.pathname !== '/v1/tasks' && !url.pathname.startsWith('/v1/tasks/')) return null;
            asked.push(`${init?.method ?? 'GET'} ${url.pathname}`);
            if (scenario.refusal !== undefined) {
                if (scenario.refusal === 'unreachable') throw new TypeError('Failed to fetch');
                return Response.json({ error: scenario.refusal[1] }, { status: scenario.refusal[0] });
            }
            if (init?.method === 'PUT') return Response.json({ error: 'task_version_conflict' }, { status: 409 });
            return Response.json(url.pathname === '/v1/tasks' ? { selectionApplied: true, tasks: [task] } : task);
        };
        try {
            const page = await openPage({ serverId: serverId(), sessionId }, 390, true, held.Shell);
            await vi.waitFor(() => expect(page.findHostByTestId(row(1))).not.toBeNull());
            await chooseFirst(page);
            await page.pressByTestIdAsync('results:selection:accept');
            await vi.waitFor(() => expect(page.findHostByTestId('work-piece-outcome')).not.toBeNull(), { timeout: 15_000 });
            expect(asked).not.toHaveLength(0);
            expect(textOf(page.findHostByTestId('work-piece-outcome')!)).toContain(scenario.says());
        } finally { await held.stop(); }
    }, 30_000);

    it.each([
        { name: 'the person may not accept it any more', refusal: [403, 'artifact_access_forbidden'], says: () => t('errors.permissionDenied') },
        { name: 'it is gone', refusal: [404, 'Artifact not found'], says: () => t('artifacts.notFound') },
        { name: 'the Home fails', refusal: [500, 'Internal Server Error'], says: () => t('errors.serverError') },
        // It may have arrived: nobody can say yet that it was not accepted.
        { name: 'the connection ends before the answer', refusal: 'unreachable', says: () => t('errors.scmOutcomeUnknown') },
    ] as const)('says in its own words why a result without a Task was not accepted: $name', async scenario => {
        fixture.inventory = [{ ...document(1, 'Budget', { returned }, 1), acceptedVersions: [] }];
        answer = async (url, init) => {
            if (init?.method !== 'POST' || !url.pathname.endsWith('/accept')) return null;
            if (scenario.refusal === 'unreachable') throw new TypeError('Failed to fetch');
            return Response.json({ error: scenario.refusal[1] }, { status: scenario.refusal[0] });
        };
        const held = await holdTasks({});
        try {
            const page = await openPage({ serverId: serverId(), sessionId }, 390, true, held.Shell);
            await vi.waitFor(() => expect(page.findHostByTestId(row(1))).not.toBeNull());
            await chooseFirst(page);
            await page.pressByTestIdAsync('results:selection:accept');
            await vi.waitFor(() => expect(page.findHostByTestId('work-piece-outcome')).not.toBeNull(), { timeout: 15_000 });
            expect(textOf(page.findHostByTestId('work-piece-outcome')!)).toContain(scenario.says());
        } finally { await held.stop(); }
    }, 30_000);
});

it('provides every All results translation key in every supported locale', () => {
    const keys = Object.keys(allResultsTranslations.en).sort();
    expect(Object.keys(allResultsTranslations).sort()).toEqual([...SUPPORTED_LANGUAGE_CODES].sort());
    for (const locale of SUPPORTED_LANGUAGE_CODES) {
        expect(Object.keys(allResultsTranslations[locale]).sort(), locale).toEqual(keys);
    }
});
