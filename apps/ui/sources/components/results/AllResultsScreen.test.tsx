import * as React from 'react';
import * as ReactNative from 'react-native';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { projectWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import type { ArtifactReturnedV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createWorkflowDefinitionFixture, createWorkflowRunListStorageFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';

import { createDeferred, invokeTestInstanceHandler, pressTestInstanceAsync, renderScreen } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createArtifactInventoryDemandHarness, initializeArtifactInventoryDemandHarness } from '@/dev/testkit/harness/artifactInventoryDemandHarness';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { encodeBase64 } from '@/encryption/base64';
import { SUPPORTED_LANGUAGE_CODES, t } from '@/text';
import { allResultsTranslations } from '@/text/translations/allResultsTranslations';
import { formatShortRelativeTime } from '@/utils/time/formatShortRelativeTime';

// The native list draws nothing in this renderer; the shared stand-in draws every row it is given.
vi.mock('react-native', async importOriginal => ({
    ...await importOriginal<typeof import('react-native')>(),
    ...(await import('@/dev/testkit/mocks/virtualizedList')).createCapturingFlatListMock().module,
}));

vi.mock('@/components/ui/lists/virtualized', async importOriginal => ({
    ...await importOriginal<typeof import('@/components/ui/lists/virtualized')>(),
    VirtualizedList: (await import('react-native')).FlatList,
}));

await initializeArtifactInventoryDemandHarness();
const { WorkspaceRouteBody } = await import('@/app/(app)/projects/results');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { DestinationInstanceContext } = await import('@/components/appShell/workspace/destinationInstanceContext');
const { matchWorkspaceDestinationRoute } = await import('@/components/appShell/workspace/workspaceRoutes');
const { artifactViewRoute } = await import('@/components/artifacts/artifactViewRoute');
const { storage } = await import('@/sync/domains/state/storage');
const { sealArtifactPrivateRevisionMetadata } = await import('@/sync/domains/artifacts/accountArtifactEnvelope');
const { resolveUniqueServerProfileByUrl, resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');

const sessionId = 'result-session';
const workspaceRefId = 'result-checkout';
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
    const listRequests = () => artifactRequests().filter(url => url.pathname === '/v1/artifacts');

    function document(index: number, title: string, header: Readonly<Record<string, unknown>> = { returned }, bodyVersion = 3, body = `Saved text for ${title}`) {
        return createPlainArtifactHttpFixture({
            id: id(index), rawHeader: { kind: 'markdown', title, ...header },
            title, isDecrypted: true, headerVersion: 1, bodyVersion, body,
            seq: index, createdAt: updatedAt - 1000, updatedAt,
        }, fixture.accountId);
    }

    async function openPage(params: Record<string, string>, width = 1440, settle = true) {
        const viewport = { width, height: 900, scale: 1, fontScale: 1 };
        vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue(viewport);
        vi.spyOn(ReactNative.Dimensions, 'get').mockReturnValue(viewport);
        const route = matchWorkspaceDestinationRoute(pathname);
        expect(route?.routeKey).toBe('projects/results');
        screen = await renderScreen(
            <DestinationInstanceContext.Provider value={{ tabId: 'all-results', ref: { kind: 'projects', params },
                pathname, focused: true, visible: true, isFocused: () => true, navigation }}>
                <InjectedAuthProvider credentials={null}>
                    <AppPaneProvider><WorkspaceRouteBody /></AppPaneProvider>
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
        fixture.inventory = [
            document(1, 'Matched return', { returned, projectKey }),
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

    const person = (bodyVersion: number, displayName: string | null) => ({ bodyVersion, acceptedAt: 30, acceptedBy: { bodyVersion, displayName }, actor: { kind: 'person' } });
    it.each([1440, 390])('says beside each result whether somebody accepted it, and who, at width %i', async width => {
        const standing = (index: number) => page.findHostByTestId(`${row(index)}:standing`);
        const accepted: ReadonlyArray<readonly [readonly unknown[] | undefined, string | null, number?, number?]> = [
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
                provenance: { savedBy: { kind: 'agent', accountId: fixture.accountId, sessionId }, source: { sessionId, machineId: 'results-machine', path: 'sale/index.html', sha: 'a'.repeat(64) } } }) }];
        const page = await openPage({ serverId: serverId(), sessionId }, 928);
        await vi.waitFor(() => expect(page.findHostByTestId(row(1))).not.toBeNull());
        const heading = page.getTextContent();
        for (const column of ['result', 'version', 'whereItStands', 'madeBy', 'changed'] as const) {
            expect(heading).toContain(t(`sessionWork.allResults.${column}`));
        }
    });

    it('says nothing about acceptance on a Home that does not tell it', async () => {
        fixture.inventory = [document(1, 'From an older Home')];
        const page = await openPage({ serverId: serverId(), sessionId });
        await vi.waitFor(() => expect(page.findHostByTestId(row(1))).not.toBeNull());
        expect(page.getTextContent()).not.toContain('Where it stands');
        expect(page.getTextContent()).not.toContain('Not accepted yet');
    });

    it.each(['session', 'execution_run', 'workflow_run'] as const)('names the Session a %s worked in, and leaves the place empty while its name is not known', async kind => {
        const header = { returned: { ...returned, by: { kind, id: kind === 'session' ? sessionId : 'worker-1', ...(kind === 'session' ? {} : { sessionId }) } } };
        fixture.inventory = [{ ...document(1, 'Spring sale page', header),
            provenance: await sealArtifactPrivateRevisionMetadata({ mode: 'plain', artifactId: id(1), bodyVersion: 3,
                provenance: { savedBy: { kind: 'agent', accountId: fixture.accountId, sessionId }, source: { sessionId, machineId: 'results-machine', path: 'sale/index.html', sha: 'a'.repeat(64) } } }) }];
        const page = await openPage({ serverId: serverId(), sessionId });
        await vi.waitFor(() => expect(page.findHostByTestId(row(1))).not.toBeNull());
        expect(page.findHostByTestId(`${row(1)}:by`)).toBeNull();
        expect(textOf(page.findHostByTestId(row(1))!)).not.toContain('index.html');
        await act(async () => { storage.getState().applySessions([createSessionFixture({ id: sessionId, serverId: serverId(),
            metadata: { path: '/repo/results', host: 'runner', summary: { text: 'Sale page', updatedAt: 1 } } as never })]); });
        await vi.waitFor(() => expect(textOf(page.findHostByTestId(`${row(1)}:by`)!)).toContain('Sale page'));
    });

    it('names the Automation that made a result instead of the conversation its step worked in', async () => {
        fixture.inventory = [{ ...document(1, 'Stock list', { returned: { ...returned, by: { kind: 'workflow_run', id: 'stock-run', sessionId } } }),
            provenance: await sealArtifactPrivateRevisionMetadata({ mode: 'plain', artifactId: id(1), bodyVersion: 3,
                provenance: { savedBy: { kind: 'agent', accountId: fixture.accountId, sessionId }, source: { sessionId, machineId: 'results-machine', path: 'stock-list.html', sha: 'a'.repeat(64) } } }) }];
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
                acceptedEnvelopesByRunId: Object.assign({}, ...selected.map(run => run.acceptedEnvelopesByRunId)),
                keyCensusByRunId: Object.assign({}, ...selected.map(run => run.keyCensusByRunId)) });
        };
        fixture.inventory = await Promise.all(ids.map(async (runId, index) => {
            const number = index + 1;
            return { ...document(number, `Listed result ${number}`, { returned: { ...returned, bodyVersion: 3,
                by: { kind: 'workflow_run', id: runId, sessionId } } }),
                provenance: await sealArtifactPrivateRevisionMetadata({ mode: 'plain', artifactId: id(number), bodyVersion: 3,
                    provenance: { savedBy: { kind: 'agent', accountId: fixture.accountId, sessionId },
                        source: { sessionId, machineId: 'results-machine', path: 'report.md', sha: 'a'.repeat(64) } } }) };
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
            rawHeader: { kind: 'markdown', title: 'Held return', returned } }));
        const page = await openPage({ serverId: serverId(), sessionId }, 1440, false);
        try {
            expect(page.findHostByTestId(row(1))).not.toBeNull();
            expect(page.findHostByTestId('results:pending')).not.toBeNull();
        } finally { list.resolve(); }
        await vi.waitFor(() => expect(page.findHostByTestId(row(2))).not.toBeNull());
        expect(page.findHostByTestId('results:pending')).toBeNull();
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
                header: await sealArtifactHeader(codec, artifact.id, { kind: 'markdown', title, returned: { ...returned, bodyVersion: 2 } }, { ownerAccountId: accountId }),
                dataEncryptionKey: await wrap(index === 0 ? secret : new Uint8Array(32).fill(31)), body: undefined };
        }));
        await syncSwitchServer(null);
        await upsertAndActivateServer({ serverUrl: home.serverUrl });
        await restoreConnectionToActiveServer(credentials);
        expect(await sync.awaitBootstrapForegroundAcquisition()).toBe(true);
        expect(storage.getState().settingsScope).toMatchObject({ serverId: resolveServerProfileScopeIdForIdentifier(home.id), accountId });
        const page = await openPage({ serverId: serverId(), sessionId });
        await vi.waitFor(() => expect(page.getTextContent()).toContain('Readable encrypted return'));
        expect(fixture.pages.map(page => page.headers)).toEqual([2]);
        expect(page.findHostByTestId(row(2))).toBeNull();
        expect(page.getTextContent()).not.toContain('Locked encrypted return');
        // It came back again in version 2, and somebody has edited it since.
        expect(textOf(page.findHostByTestId(row(1))!)).toContain(t('artifacts.browser.history.version', { n: 2 }));
        expect(textOf(page.findHostByTestId(row(1))!)).toContain(t('sessionWork.allResults.latest', { n: 3 }));
    });

    it('opens a 200-return inventory in one list request, and reads nothing for a row that is not on screen', async () => {
        fixture.inventory = Array.from({ length: 200 }, (_, index) => document(index + 1, `Return ${index + 1}`));
        const page = await openPage({ serverId: serverId(), sessionId });
        await vi.waitFor(() => expect(page.findHostByTestId(row(200))).not.toBeNull());
        expect(fixture.pages.map(page => page.headers)).toEqual([200]);
        // One list of results and, once, the person's own list of kept live pages.
        expect(artifactRequests().map(url => url.pathname)).toEqual(['/v1/artifacts', expect.stringMatching(/^\/v1\/artifacts\/(?!11111111)/u)]);
    });
});

it('provides every All results translation key in every supported locale', () => {
    const keys = Object.keys(allResultsTranslations.en).sort();
    expect(Object.keys(allResultsTranslations).sort()).toEqual([...SUPPORTED_LANGUAGE_CODES].sort());
    for (const locale of SUPPORTED_LANGUAGE_CODES) {
        expect(Object.keys(allResultsTranslations[locale]).sort(), locale).toEqual(keys);
    }
});
