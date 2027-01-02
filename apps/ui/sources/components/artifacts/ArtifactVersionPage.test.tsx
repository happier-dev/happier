import * as React from 'react';
import { Dimensions, Platform, Pressable, Text } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ARTIFACT_REVISION_ACCEPTANCE_ACCEPT_V1, type ArtifactRevisionAcceptanceV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import type { ArtifactRevisionProvenanceV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { TaskResourcesListResponseV1Schema } from '@happier-dev/protocol/actions/internalTaskActions';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { buildTriageEntryPageV1 } from '@happier-dev/triage-protocol/v1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';

import { pressTestInstanceAsync, renderScreen } from '@/dev/testkit';
import { DestinationInstanceHost, type DestinationNavigation } from '@/components/appShell/workspace/DestinationInstanceHost';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { AppSessionTranscriptSourceProvider } from '@/components/sessions/transcript/source/appSessionTranscriptSource';
import { WorkerUpdateCard } from '@/components/sessions/work/WorkerUpdateCard';
import { renderScreenWithHappierUi } from '@/dev/testkit/render/renderInCollectionLayout';
import { createActionExecutorBoundaryFixture, createUiActionExecutorBoundary } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { SESSION_INPUT_PENDING_CODE } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionSendMessage';
import { sealArtifactPrivateRevisionMetadata } from '@/sync/domains/artifacts/accountArtifactEnvelope';
import { Modal, ModalProvider } from '@/modal';
import type { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useArtifactVersion } from './useArtifactVersion';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { readSessionDraftComposerSnapshot } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { buildSessionExecutionRunRouteHref } from '@/components/sessions/agents/navigation/buildSessionExecutionRunRouteHref';
import { createServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { presentDocumentReviewCorrection } from './presentDocumentReviewCorrection';
import { useDocumentChangeRequest, useDocumentReviewParts } from './review/DocumentReviewSteps';
import { useDocumentReview } from './review/useDocumentReview';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { encodeBase64 } from '@/encryption/base64';
import { hashArtifactBinaryContent } from '@/sync/domains/artifacts/artifactBinaryContent';
import type { Artifact, DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getStorage, useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';
import { useAccountTaskInventory } from '@/sync/ops/actions/accountTaskInventory';
import { buildPluginAppPageRoutePath } from '@/components/plugins/pages/pluginPageRoute';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { sync } from '@/sync/sync';
import { t } from '@/text';

import { NavigationTitleChromeProvider } from '@/components/ui/layout/navigationTitleChrome';

import { sessionListRuntimeClock } from '@/hooks/session/sessionListRuntimeClock';
import { ArtifactDetailsTabView } from './ArtifactDetailsTabView';
import { ArtifactResultFactsLine } from './ArtifactView';
import { createArtifactActionsClient } from './artifactActionsClient';
import { createArtifactDetailsTab } from './artifactDetailsTab';
import { artifactViewRoute } from './artifactViewRoute';

const navigation = vi.hoisted(() => ({ push: vi.fn(), params: {} as Record<string, string>, resetParams: () => {} }));
// The device's save dialog is an OS boundary.
const saved = vi.hoisted(() => [] as Array<{ bytes: Uint8Array; fileName: string }>);
vi.mock('@/sync/runtime/files/saveFileBytes', () => ({
    saveFileBytes: async (input: { bytes: Uint8Array; fileName: string }) => { saved.push(input); return 'saved'; },
}));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    const mock = createExpoRouterMock({ router: navigation, params: () => navigation.params });
    navigation.resetParams = mock.resetParams;
    return mock.module;
});
// The native recycler needs a measured viewport to render the chooser's rows.
vi.mock('@legendapp/list/react-native', async () => {
    const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
    return await createLegendListModuleMock({ renderItems: true, renderItemLimit: 20 });
});
// Vitest substitutes Metro's lazy loader. The mounted Actions run normally.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => {
    const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
    const { createFrontDoorActionExecuteForVitest } = await import('@/dev/testkit/harness/frontDoorActionExecutorBoundary');
    return { ...original, createFrontDoorActionExecute: createFrontDoorActionExecuteForVitest(original) };
});
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

import { ArtifactDetailScreen } from '@/app/(app)/artifacts/[id]';

const initialState = getStorage().getState();
const platform = Platform.OS;
let disposeHome: (() => Promise<void>) | undefined;
beforeEach(() => { Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' }); });
afterEach(async () => {
    await act(async () => {
        sync?.disconnectServer();
        await disposeHome?.();
        disposeHome = undefined;
        retireActiveServerAccountScopeLifetime();
        getStorage().setState(initialState, true);
    });
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    navigation.params = {};
    navigation.resetParams();
    navigation.push.mockReset();
    saved.length = 0;
});

const text = (value: string) => new TextEncoder().encode(value);
const reference = (blobId: string, bytes: Uint8Array) => ({ blobId, mime: 'application/zip', sizeBytes: bytes.length, sha256: hashArtifactBinaryContent(bytes) });

type ReadableTask = Readonly<{ id: string; title: string; owner?: string; updatedAt?: number; results: readonly Readonly<{ artifactId: string; bodyVersion: number }>[] }>;
const taskRow = ({ id, title, owner = 'owner', updatedAt = 1, results }: ReadableTask) => ({ taskId: id, ownerAccountId: owner,
    access: owner === 'owner' ? 'owner' : 'view', version: 3, encryptionMode: 'plain', encryptedDataKey: null,
    ...(owner === 'owner' ? {} : { ownerDisplayName: 'Nora' }),
    content: { t: 'plain', v: { id, title, done: false, state: 'ready_for_review', createdAt: 1, updatedAt, results } } });

/** A Home holding version 3, with version 2 kept unless `keeps` says it was removed. */
async function openVersion(input: Readonly<{ v2: string | ReturnType<typeof reference>; v3: string | ReturnType<typeof reference>;
    blobs?: Readonly<Record<string, Uint8Array>>; keeps?: boolean; bodyVersion?: number; lost?: boolean; held?: boolean;
    /** The page draws its own title row, without a navigation bar above it. */ ownTitle?: boolean;
    returns?: Readonly<{ earlier: string; later: string }>;
    /** What else a version's details say, or that this reader can't open them. */
    details?: Readonly<Record<number, Partial<ArtifactRevisionProvenanceV1> | 'unreadable'>>;
    acceptance?: Readonly<Record<number, ArtifactRevisionAcceptanceV1 | null>>;
    legacyExact?: 'missing' | 'present';
    removedAtExactRead?: number;
    canAccept?: boolean;
    /** How the Home answers an acceptance instead: a refusal, or no reply at all. */
    refuses?: Readonly<{ status: number; error: string }> | 'lostReply';
    render?: (serverId: string) => React.ReactElement;
    page?: boolean;
    mime?: string;
    withoutFile?: boolean; otherHome?: boolean;
    /** Somebody else's Document, open to this reader for looking only. */ access?: 'view';
    /** The Tasks this person may read on that Home, or that it can't say them. */ tasks?: readonly ReadableTask[] | 'fails';
}>) {
    const provenance = (sessionId: string, bodyVersion: number, returnedSessionId?: string) => sealArtifactPrivateRevisionMetadata({
        mode: 'plain', artifactId: input.details?.[bodyVersion] === 'unreadable' ? 'another-document' : 'report', bodyVersion,
        provenance: {
            ...(returnedSessionId ? { returned: { v: 1, at: 3_000, bodyVersion, by: { kind: 'session', id: returnedSessionId } } } : {}),
            savedBy: { kind: 'agent', accountId: 'owner', ...(input.otherHome ? {} : { sessionId }) },
            ...(input.otherHome || input.withoutFile ? {} : { source: { sessionId, machineId: 'review-machine', path: 'report.md', sha: 'a'.repeat(64) } }),
            ...(typeof input.details?.[bodyVersion] === 'object' ? input.details[bodyVersion] : {}),
        },
    });
    const retainedSource = input.returns ? await provenance(input.returns.earlier, 2, input.returns.earlier) : undefined;
    const head: Artifact = { id: 'report', ownerAccountId: input.access ? 'somebody' : 'owner', access: input.otherHome || input.access ? 'view' : 'owner', publicAudience: 'none', encryptionMode: 'plain',
        headerVersion: 3, bodyVersion: 3, seq: 3, createdAt: 1, updatedAt: 3_000,
        header: encodePlainArtifactStoredContent({ ...(input.page ? { kind: 'html', mime: 'text/html' } : { kind: typeof input.v3 === 'string' ? 'markdown' : 'artifact.legacy' }), title: 'Customer update', ...(input.mime ? { mime: input.mime } : {}) }),
        ...(input.returns ? { provenance: await provenance(input.returns.earlier, 3, input.returns.later) } : {}),
        body: encodePlainArtifactStoredContent({ body: input.v3 }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER };
    const store = createArtifactStoreBoundary({ ownerAccountId: () => 'owner', encryptionMode: 'plain' });
    store.replaceStoredRow(head);
    const paths: string[] = [];
    const acceptance = { ...input.acceptance };
    const connection = { lost: input.lost === true };
    const served = await serveActionHomes({ homes: [{ key: 'owner', serverUrl: 'https://kept-version.test', accountId: input.otherHome ? 'shared-reader' : 'owner', currentAccount: !input.otherHome },
        ...(input.otherHome ? [{ key: 'other', serverUrl: 'https://refusing-version.test', accountId: 'guest', currentAccount: true }] : [])],
        route: request => {
            paths.push(`${request.method} ${request.path}`);
            if (request.home === 'other') {
                if (request.path.startsWith('/v1/artifacts/report')) return Response.json({ error: 'Artifact not found' }, { status: 404 });
                return createEmptyAccountBootstrapHttpResponse(request.url.pathname + request.url.search, { method: request.method }) ?? undefined;
            }
            if (connection.lost && request.path.startsWith('/v1/artifacts/')) throw new TypeError('Failed to fetch');
            if (request.path === '/v1/tasks' && input.tasks) return input.tasks === 'fails' ? Response.json({ error: 'internal' }, { status: 500 }) : Response.json(TaskResourcesListResponseV1Schema.parse({ tasks: input.tasks.map(taskRow) }));
            if (request.path === '/v1/artifacts/report') return Response.json(head);
            if (request.path === '/v1/artifacts/report/revisions') return Response.json({ retentionCount: 10, revisions: [[2, input.v2]].map(([bodyVersion, body]) => (
                { bodyVersion, body: encodePlainArtifactStoredContent({ body }), createdAt: 2_000, sizeBytes: 10 })) });
            if (request.method === 'POST' && /\/revisions\/\d+\/accept$/.test(request.path)) {
                const pressed = Number(request.path.split('/').at(-2));
                if (input.refuses === 'lostReply') throw new TypeError('Failed to fetch');
                if (input.refuses) return Response.json({ error: input.refuses.error }, { status: input.refuses.status });
                if (!input.canAccept || request.accountId !== 'owner') return Response.json({ error: 'artifact_access_forbidden' }, { status: 403 });
                acceptance[pressed] ??= { acceptedBy: { bodyVersion: 2, displayName: null }, acceptedAt: 12_345 };
                return Response.json(acceptance[pressed]);
            }
            const revision = /^\/v1\/artifacts\/report\/revisions\/(\d+)$/.exec(request.path);
            if (revision) {
                if (input.legacyExact === 'missing') return Response.json({ error: 'Not found', method: 'GET', path: request.path }, { status: 404 });
                const bodyVersion = Number(revision[1]);
                if (input.removedAtExactRead !== undefined && bodyVersion === input.removedAtExactRead) {
                    return Response.json({ error: 'Artifact not found' }, { status: 404 });
                }
                const body = bodyVersion === 3 ? input.v3 : bodyVersion === 2 && input.keeps !== false ? input.v2
                    : bodyVersion === 1 && input.returns ? 'A version with no source Session.' : undefined;
                if (body === undefined) return Response.json({ error: 'Artifact not found' }, { status: 404 });
                const negotiated = request.headers.get('accept') === ARTIFACT_REVISION_ACCEPTANCE_ACCEPT_V1;
                return Response.json({ bodyVersion, body: encodePlainArtifactStoredContent({ body }),
                    ...(bodyVersion === 2 && retainedSource ? { provenance: retainedSource } : {}),
                    ...(bodyVersion === 3 && head.provenance ? { provenance: head.provenance } : {}),
                    ...(negotiated && bodyVersion in acceptance ? { acceptance: acceptance[bodyVersion] } : {}),
                    createdAt: bodyVersion * 1_000, sizeBytes: 10 });
            }
            const blobId = request.path.split('/blobs/')[1];
            const bytes = blobId ? input.blobs?.[blobId] : undefined;
            if (bytes) return Response.json({ blobId, content: { t: 'plain', v: encodeBase64(bytes) } });
            const init = { method: request.method, ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) };
            return store.handle(request.url.pathname + request.url.search, init)
                ?? createEmptyAccountBootstrapHttpResponse(request.url.pathname + request.url.search, init) ?? undefined;
        } });
    disposeHome = served.dispose;
    expect(await sync.awaitBootstrapForegroundAcquisition()).toBe(true);
    const serverId = served.homes.owner!.id;
    // The app's own list already names the row; the version itself is still to be read.
    if (input.held) act(() => getStorage().getState().applyArtifacts([{ ...head, header: { kind: 'html', mime: 'text/html', title: 'Summer sale' },
        title: 'Summer sale', body: undefined, provenance: undefined, isDecrypted: true, storageMode: 'plain' }]));
    const href = artifactViewRoute('report', { serverId, bodyVersion: input.bodyVersion ?? 2 });
    let address: string = href;
    if (input.otherHome) {
        const push = vi.fn<DestinationNavigation['push']>();
        const report = await renderScreen(
            <InjectedAuthProvider credentials={null}>
                <DestinationInstanceHost tabId="shared-results" ref={{ kind: 'session', params: { id: 'lead', serverId } }}
                    pathname="/session/lead" focused visible navigation={{ push, replace: () => {}, back: () => {} }}>
                    <AppSessionTranscriptSourceProvider sessionId="lead" serverId={serverId}>
                        <WorkerUpdateCard serverId={serverId} update={{ v: 1, workerKind: 'session', workerId: 'worker',
                            ownerState: 'published', wake: 'published', headline: 'Worker report', canInspect: false,
                            deliverables: [{ kind: 'artifact', artifactId: 'report', bodyVersion: 2, title: 'Title sent in the report', mime: 'text/markdown' }] }} />
                    </AppSessionTranscriptSourceProvider>
                </DestinationInstanceHost>
            </InjectedAuthProvider>,
        );
        await pressTestInstanceAsync(report.findHostByTestId('worker-deliverable:0'));
        const followed = push.mock.lastCall?.[0];
        expect(followed).toBe(href);
        address = String(followed);
        await report.unmount();
    }
    navigation.params = { id: 'report', ...Object.fromEntries(new URL(address, 'https://app').searchParams) };
    const titles: (string | null | undefined)[] = [];
    const publisher = { setTitle: (value: string | null | undefined) => { titles.push(value); }, setPageTitle: () => {} };
    const screen = input.render ? await renderScreenWithHappierUi(<InjectedAuthProvider credentials={null}>{input.render(serverId)}</InjectedAuthProvider>)
        : await renderScreen(<InjectedAuthProvider credentials={null}><NavigationTitleChromeProvider showsTitle={input.ownTitle !== true} publisher={publisher}><ArtifactDetailScreen /></NavigationTitleChromeProvider></InjectedAuthProvider>);
    return { screen, paths, serverId, connection, titles, otherHomeId: served.homes.other?.id };
}

describe('An Artifact opened at the version its link names', () => {
    it('reopens the addressed edition on a fresh route mount and hides it on the refusing Home', async () => {
        const { screen, paths, otherHomeId } = await openVersion({
            v2: 'Words from the returned edition', v3: 'Words from the current edition',
            otherHome: true, returns: { earlier: 'private-maker', later: 'later-maker' },
        });
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Words from the returned edition'));
        expect(screen.getTextContent()).not.toContain('Words from the current edition');
        await screen.unmount();

        const reopen = () => renderScreen(<ArtifactDetailScreen />);
        const reloaded = await reopen();
        await waitForHomeGovernance(() => expect(reloaded.getTextContent()).toContain('Words from the returned edition'));
        await reloaded.unmount();

        paths.length = 0;
        navigation.params = { ...navigation.params, serverId: otherHomeId! };
        const refused = await reopen();
        await waitForHomeGovernance(() => expect(refused.findByTestId('artifact:notFound')).not.toBeNull());
        expect(refused.getTextContent()).toContain(t('artifacts.notFound'));
        expect(refused.getTextContent()).toContain(t('artifacts.notFoundReason'));
        expect(refused.getTextContent()).toContain(t('artifacts.backToArtifacts'));
        expect(refused.getTextContent()).not.toMatch(/Customer update|Words from the|private-maker|sessionWork\.cameBack\.kind/);
        expect(refused.findByTestId('artifact:provenance')).toBeNull();
        expect(paths).toContain('GET /v1/artifacts/report');
        expect(paths).not.toContain('GET /v1/artifacts/report/revisions/2');
        await refused.unmount();
    });

    it('shows and downloads version 2 while version 3 exists, and leads to the latest separately', async () => {
        const { screen, serverId } = await openVersion({ v2: 'Two customers replied.', v3: 'Nine customers replied.' });
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Two customers replied.'));
        expect(screen.getTextContent()).not.toContain('Nine customers replied.');
        expect(screen.findByTestId('artifact:earlierVersion')).not.toBeNull();
        expect(screen.findByTestId('artifact:edit')).toBeNull();

        await screen.pressByTestIdAsync('artifact:download');
        await waitForHomeGovernance(() => expect(saved).toHaveLength(1));
        expect(new TextDecoder().decode(saved[0]!.bytes)).toBe('Two customers replied.');

        await screen.pressByTestIdAsync('artifact:viewLatest');
        expect(navigation.push).toHaveBeenCalledWith(artifactViewRoute('report', { serverId }));
        await screen.unmount();
    });

    it.each([
        ['a Document', {}, 1440], ['a Document on a phone', {}, 390], ['a page on a phone', { page: true }, 390],
        ['a Document beside its conversation', { pane: true }, 1440], ['a Document beside its conversation on a phone', { pane: true }, 390],
    ] as const)('says once, among its actions, that %s is an earlier version', async (_what, { pane, ...of }: Readonly<{ pane?: boolean; page?: boolean }>, width) => {
        const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ width, height: 844, scale: 1, fontScale: 1 });
        const { screen } = await openVersion({ v2: 'Two customers replied.', v3: 'Nine customers replied.', ...of,
            ...(pane ? { render: serverId => <ArtifactDetailsTabView resource={{ kind: 'artifact', artifactId: 'report', bodyVersion: 2 }} title="Customer update"
                serverId={serverId} sessionId="maker" onChooseVersion={() => {}} onNamed={() => {}} onClose={() => {}} /> } : {}) });
        try {
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('artifact:viewLatest')).not.toBeNull());
            expect(screen.findHostByTestId('artifact:foot') !== null).toBe(width === 390 && !of.page);
            const words = t('artifacts.browser.history.earlier');
            expect(screen.getTextContent(screen.findByTestId('artifact:actions')!)).toContain(words);
            expect(screen.findAllHostsByTestId('artifact:earlierVersion')).toHaveLength(1);
            expect(screen.getTextContent().split(words)).toHaveLength(2);
        } finally { dimensions.mockRestore(); await screen.unmount(); }
    });

    it('says who accepted the version that is open, on every reopening, and nothing for one nobody accepted', async () => {
        const { screen } = await openVersion({ v2: 'Two customers replied.', v3: 'Nine customers replied.', ownTitle: true,
            acceptance: { 2: { acceptedBy: { bodyVersion: 2, displayName: 'Sam' }, acceptedAt: 12_345 }, 3: null } });
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('sessionWork.allResults.acceptedByPerson', { name: 'Sam', version: 2 })));
        expect(screen.findByTestId('artifact:earlierVersion')).not.toBeNull();
        await screen.pressByTestIdAsync('artifact:version');
        await waitForHomeGovernance(() => expect(screen.findByTestId('artifact:version:3')).not.toBeNull());
        await screen.pressByTestIdAsync('artifact:version:3');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Nine customers replied.'));
        expect(screen.findByTestId('artifact:accepted')).toBeNull();
        await screen.unmount();

        navigation.resetParams();
        const reopened = await renderScreen(<ArtifactDetailScreen />);
        await waitForHomeGovernance(() => expect(reopened.getTextContent()).toContain(t('sessionWork.allResults.acceptedByPerson', { name: 'Sam', version: 2 })));
        await reopened.unmount();
    });

    it.each([
        [{ acceptedBy: { bodyVersion: 3, displayName: null } }, 'acceptedByYou'],
        [{ acceptedBy: { bodyVersion: 3, displayName: 'Sam' }, actor: { kind: 'session' } }, 'acceptedByAgent'],
        [{}, 'wasAccepted'],
    ] as const)('words the acceptance of the newest version as this reader may know it: %j', async (acceptance, words) => {
        const { screen } = await openVersion({ v2: 'Two customers replied.', v3: 'Nine customers replied.', bodyVersion: 3,
            acceptance: { 3: { ...acceptance, acceptedAt: 12_345 } } });
        await waitForHomeGovernance(() => expect(screen.getTextContent(screen.findByTestId('artifact:accepted')!)).toBe(t(`sessionWork.allResults.${words}`, { version: 3 })));
        await screen.unmount();
    });

    const checksOf2: ArtifactRevisionProvenanceV1['checks'] = { by: { kind: 'agent', accountId: 'owner', sessionId: 'maker' }, at: 2_000,
        items: [{ name: 'Opened on a phone', outcome: 'passed' }, { name: 'Sent to a real address', outcome: 'skipped' }] };
    const ofCameBack = (kind: 'session' | 'account', bodyVersion: number) => ({ returned: { v: 1 as const, at: 2_000, bodyVersion,
        by: kind === 'session' ? { kind, id: 'maker' } : { kind, id: 'owner', sessionId: 'maker' } } });

    it('shows only the checks of the version that is open, and says when a newer one came back without any', async () => {
        const { screen } = await openVersion({ v2: 'Two customers replied.', v3: 'Nine customers replied.', ownTitle: true,
            returns: { earlier: 'maker', later: 'maker' }, details: { 2: { checks: checksOf2 } } });
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Opened on a phone'));
        expect(screen.getTextContent(screen.findByTestId('artifact:notChecked')!)).toBe(`${t('sessionWork.cameBack.checks.notChecked')} Sent to a real address`);
        expect(screen.findByTestId('artifact:noChecks')).toBeNull();

        await screen.pressByTestIdAsync('artifact:viewLatest');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Nine customers replied.'));
        expect(screen.findAllHostsByTestId('artifact:noChecks')).toHaveLength(1);
        expect(screen.getTextContent(screen.findByTestId('artifact:noChecks')!)).toBe(t('sessionWork.cameBack.checks.none'));
        expect(screen.getTextContent()).not.toMatch(/Opened on a phone|Sent to a real address/);
        expect(screen.findByTestId('artifact:notChecked')).toBeNull();
        await screen.unmount();
    });

    it.each([
        ['a Document that never came back', {}],
        ['a version somebody saved over the one that came back', { returns: { earlier: 'maker', later: 'maker' }, details: { 3: ofCameBack('session', 2) } }],
        ['a version a person returned from a Session of their own', { returns: { earlier: 'maker', later: 'maker' }, details: { 3: ofCameBack('account', 3) } }],
        ['a version whose details can’t be read', { returns: { earlier: 'maker', later: 'maker' }, details: { 3: 'unreadable' } }],
    ] as const)('says nothing about checks on %s', async (_what, of) => {
        const { screen } = await openVersion({ v2: 'Two customers replied.', v3: 'Nine customers replied.', bodyVersion: 3, ...of });
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Nine customers replied.'));
        expect(screen.findByTestId('artifact:noChecks')).toBeNull();
        expect(screen.findByTestId('artifact:checks')).toBeNull();
        await screen.unmount();
    });

    it('says nothing about checks while the version can’t be reached', async () => {
        const { screen } = await openVersion({ v2: 'Two customers replied.', v3: 'Nine customers replied.', lost: true, held: true,
            returns: { earlier: 'maker', later: 'maker' } });
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('sessionWork.cameBack.couldNotOpen.page'));
        expect(screen.findByTestId('artifact:noChecks')).toBeNull();
        await screen.unmount();
    });

    it.each([
        ['a returned result', { returns: { earlier: 'maker', later: 'maker' }, canAccept: true }, true],
        ['a Document somebody may only read', { access: 'view' }, false],
    ] as const)('goes to the newest version of %s in the same place', async (_what, of, accepts) => {
        const { screen } = await openVersion({ v2: 'Two customers replied.', v3: 'Nine customers replied.', ownTitle: true,
            acceptance: { 2: { acceptedAt: 12_345 }, 3: null }, ...of });
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Two customers replied.'));
        await screen.pressByTestIdAsync('artifact:viewLatest');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Nine customers replied.'));
        expect(screen.findByTestId('artifact:earlierVersion')).toBeNull();
        expect(screen.findByTestId('artifact:version')).not.toBeNull();
        expect(screen.findByTestId('artifact:accept') !== null).toBe(accepts);
        expect(navigation.push).not.toHaveBeenCalled();
        await screen.unmount();
    });

    it.each([
        ['a Document that begins with its title', '# Customer  Update\n\nTwo customers replied.', false, 1440],
        ['a Document that begins with its title, on a phone', '# Customer update\n\nTwo customers replied.', false, 390],
        ['a Document that begins with other words', '# Replies\n\nTwo customers replied.', true, 1440],
        ['a Document without a heading', 'Customer update\n\nTwo customers replied.', true, 1440],
        ['a Document whose title is a smaller heading', '## Customer update\n\nTwo customers replied.', true, 1440],
    ] as const)('shows the title of %s once, and hands its text on whole', async (_what, v2, inHead, width) => {
        const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ width, height: 844, scale: 1, fontScale: 1 });
        const { screen, titles } = await openVersion({ v2, v3: 'Nine customers replied.', ownTitle: width === 1440,
            returns: { earlier: 'maker', later: 'maker' } });
        try {
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(v2));
            const headings = screen.findAll(node => typeof node.type === 'string' && node.props['aria-level'] === 1);
            expect(headings.map(node => screen.getTextContent(node))).toEqual(inHead ? ['Customer update'] : []);
            expect(screen.findByTestId('artifact:version') !== null).toBe(width === 1440);
            // The tab, or a phone's bar, keeps the name.
            expect(titles.at(-1)).toBe('Customer update');
        } finally { dimensions.mockRestore(); await screen.unmount(); }
    });

    it('shows the version chosen in its head in the same place', async () => {
        const { screen } = await openVersion({ v2: 'Two customers replied.', v3: 'Nine customers replied.', ownTitle: true });
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Two customers replied.'));
        await screen.pressByTestIdAsync('artifact:version');
        await waitForHomeGovernance(() => expect(screen.findByTestId('artifact:version:3')).not.toBeNull());
        expect(screen.findByTestId('artifact:version:2')).not.toBeNull();
        await screen.pressByTestIdAsync('artifact:version:3');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Nine customers replied.'));
        expect(screen.getTextContent()).not.toContain('Two customers replied.');
        expect(navigation.push).not.toHaveBeenCalled();
        await screen.unmount();
    });

    it('gives a tab that knew only its address the name it keeps, so it still says it when it is not read again', async () => {
        const kept: string[] = [];
        function Pane({ serverId }: Readonly<{ serverId: string }>) {
            const [tab, setTab] = React.useState(() => createArtifactDetailsTab({ artifactId: 'report', bodyVersion: 2 }));
            React.useEffect(() => { kept.push(tab.title); }, [tab]);
            return <NavigationTitleChromeProvider showsTitle={false} publisher={{ setDetailTitle: () => {} }}>
                <ArtifactDetailsTabView resource={tab.resource} title={tab.title} serverId={serverId} sessionId="maker" onChooseVersion={() => {}} onClose={() => {}}
                    onNamed={title => setTab(createArtifactDetailsTab(tab.resource, title))} />
            </NavigationTitleChromeProvider>;
        }
        const { screen } = await openVersion({ v2: 'Two customers replied.', v3: 'Nine customers replied.', render: serverId => <Pane serverId={serverId} /> });
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Two customers replied.'));
        expect(kept).toEqual([t('artifacts.kind'), 'Customer update']);
        await screen.unmount();
    });

    it.each([['report', true], ['not-shared', false]] as const)('offers versions and the page in the head only of a result that is there (%s)', async (artifactId, there) => {
        const { screen } = await openVersion({ v2: 'Two customers replied.', v3: 'Nine customers replied.',
            render: serverId => <ArtifactDetailsTabView resource={{ kind: 'artifact', artifactId, bodyVersion: 2 }} title="Customer update" serverId={serverId}
                sessionId="maker" onChooseVersion={() => {}} onNamed={() => {}} onClose={() => {}} /> });
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(there ? 'Two customers replied.' : t('artifacts.notFoundReason')));
        expect(screen.getTextContent()).toContain('Customer update');
        expect(screen.findByTestId('artifact:version') !== null).toBe(there);
        expect(screen.findByTestId('artifact:tab.menu') !== null).toBe(there);
        await screen.unmount();
    });

    it('downloads the bytes of the older file, not of the current one', async () => {
        const older = text('older archive'), newer = text('newer archive, longer');
        const v2 = reference('e704b26f-9c31-4728-9590-858378e34ed2', older), v3 = reference('e704b26f-9c31-4728-9590-858378e34ed3', newer);
        const { screen } = await openVersion({ v2, v3, blobs: { [v2.blobId]: older, [v3.blobId]: newer } });
        await waitForHomeGovernance(() => expect(screen.findByTestId('artifact:download')).not.toBeNull());
        await screen.pressByTestIdAsync('artifact:download');
        await waitForHomeGovernance(() => expect(saved).toHaveLength(1));
        expect(new TextDecoder().decode(saved[0]!.bytes)).toBe('older archive');
        await screen.unmount();
    });

    it('says that a removed version is gone and never shows the newer text in its place', async () => {
        const { screen, paths } = await openVersion({ v2: 'Two customers replied.', v3: 'Nine customers replied.', keeps: false });
        await waitForHomeGovernance(() => expect(screen.findByTestId('artifact:versionUnavailable')).not.toBeNull());
        expect(screen.getTextContent()).not.toContain('Nine customers replied.');
        expect(screen.findByTestId('artifact:viewLatest')).not.toBeNull();
        expect(paths).not.toContain('GET /v1/artifacts/report/revisions');
        await screen.unmount();
    });

    it('keeps the opened version on screen while the connection is lost, and saves it once it is back', async () => {
        const { screen, serverId, connection, paths } = await openVersion({ v2: 'Two customers replied.', v3: 'Nine customers replied.' });
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Two customers replied.'));
        connection.lost = true;
        const reads = paths.length;
        await act(async () => { publishHomeAccountChange(serverId, ['report'], { changeKinds: ['artifact'] }); });
        await waitForHomeGovernance(() => expect(paths.length).toBeGreaterThan(reads));
        await screen.pressByTestIdAsync('artifact:download');
        expect(screen.getTextContent()).toContain('Two customers replied.');
        expect(saved).toHaveLength(0);

        connection.lost = false;
        await waitForHomeGovernance(async () => {
            if (saved.length === 0) await screen.pressByTestIdAsync('artifact:download');
            expect(saved.length).toBeGreaterThan(0);
        });
        expect(new TextDecoder().decode(saved[0]!.bytes)).toBe('Two customers replied.');
        await screen.unmount();
    });

    it('names the page that was pressed and why it did not open, then opens it once the connection is back', async () => {
        const { screen, connection, titles } = await openVersion({ v2: 'Two customers replied.', v3: 'Nine customers replied.', lost: true, held: true });
        await vi.waitFor(() => expect(titles.at(-1)).toBe('Summer sale'), { timeout: 10_000 });
        expect(screen.getTextContent()).toContain('sessionWork.cameBack.couldNotOpen.page');
        expect(screen.getTextContent()).toContain('settingsPlugins.targetSelection.unreachableThisHome');
        connection.lost = false;
        await screen.pressByTestIdAsync('artifact:bodyFailed-action');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Two customers replied.'));
        await screen.unmount();
    });

    it('is the ordinary page while the named version is the newest', async () => {
        const { screen } = await openVersion({ v2: 'Two customers replied.', v3: 'Nine customers replied.', bodyVersion: 3 });
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Nine customers replied.'));
        expect(screen.findByTestId('artifact:earlierVersion')).toBeNull();
        await screen.pressByTestIdAsync('artifact:more.trigger');
        await waitForHomeGovernance(() => expect(screen.findByTestId('artifact:edit')).not.toBeNull());
        await screen.unmount();
    });
});

describe('Acceptance on the opened Artifact version', () => {
    function Opened({ bodyVersion }: { bodyVersion: number }) {
        const { result, unavailable } = useArtifactVersion('report', bodyVersion);
        return <Text>{unavailable ? 'version unavailable' : result
            ? JSON.stringify({ body: result.artifact.body, acceptance: result.acceptance }) : 'loading'}</Text>;
    }

    it('reads an accepted retained version and the unaccepted head through the exact routes', async () => {
        const { screen, paths } = await openVersion({ v2: 'Earlier', v3: 'Current',
            acceptance: { 2: { acceptedAt: 12_345 }, 3: null }, render: () => <Opened bodyVersion={2} /> });
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(
            JSON.stringify({ body: 'Earlier', acceptance: { acceptedAt: 12_345 } })));
        await screen.update(<Opened bodyVersion={3} />);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(JSON.stringify({ body: 'Current', acceptance: null })));
        expect(paths).toContain('GET /v1/artifacts/report/revisions/2');
        expect(paths).toContain('GET /v1/artifacts/report/revisions/3');
        expect(paths).not.toContain('GET /v1/artifacts/report/revisions');
        await screen.unmount();
    });

    it('sends the selected version through the scoped Action and shows acceptance after reopening', async () => {
        const { screen, serverId, paths } = await openVersion({ v2: 'Earlier', v3: 'Current', canAccept: true,
            acceptance: { 2: null, 3: null }, render: () => <Opened bodyVersion={2} /> });
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(JSON.stringify({ body: 'Earlier', acceptance: null })));
        const client = createArtifactActionsClient({ serverId, accountId: 'owner' });
        await expect(client.acceptRevision({ artifactId: 'report', bodyVersion: 2 })).resolves.toEqual({
            ok: true, value: { acceptedBy: { bodyVersion: 2, displayName: null }, acceptedAt: 12_345 },
        });
        expect(paths.filter(path => path.startsWith('POST /v1/artifacts/report/revisions/')))
            .toEqual(['POST /v1/artifacts/report/revisions/2/accept']);
        await screen.update(<Opened bodyVersion={3} />);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(JSON.stringify({ body: 'Current', acceptance: null })));
        await screen.update(<Opened bodyVersion={2} />);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(
            JSON.stringify({ body: 'Earlier', acceptance: { acceptedBy: { bodyVersion: 2, displayName: null }, acceptedAt: 12_345 } })));
        await screen.unmount();
    });

    const accepts = (paths: readonly string[]) => paths.filter(path => path.endsWith('/accept'));

    it('accepts exactly the version on screen and then says who did', async () => {
        const { screen, paths } = await openVersion({ v2: 'Earlier', v3: 'Current', bodyVersion: 3, canAccept: true, acceptance: { 2: null, 3: null } });
        await waitForHomeGovernance(() => expect(screen.findByTestId('artifact:accept')).not.toBeNull());
        // The same result as an open list of saved results holds it, its version 2 accepted before.
        const earlier = { bodyVersion: 2, acceptedAt: 5 };
        const row: DecryptedArtifact = { id: 'report', title: 'Customer update', isDecrypted: true, header: { kind: 'markdown', title: 'Customer update' }, access: 'owner', ownerAccountId: 'owner',
            storageMode: 'plain', headerVersion: 3, bodyVersion: 3, seq: 3, createdAt: 1, updatedAt: 3_000, acceptedVersions: [earlier] };
        act(() => getStorage().getState().applyArtifacts([row]));
        await screen.pressByTestIdAsync('artifact:accept');
        await waitForHomeGovernance(() => expect(screen.findByTestId('artifact:accepted')).not.toBeNull());
        expect(getStorage().getState().artifacts.report).toMatchObject({ acceptedVersions: [
            { bodyVersion: 3, acceptedBy: { bodyVersion: 2, displayName: null }, acceptedAt: 12_345 }, earlier] });
        expect(accepts(paths)).toEqual(['POST /v1/artifacts/report/revisions/3/accept']);
        expect(screen.getTextContent(screen.findByTestId('artifact:accepted')!)).toContain('sessionWork.allResults.acceptedByYou');
        expect(screen.findByTestId('artifact:accept')).toBeNull();
        await screen.unmount();
    });

    it.each([
        [{ status: 403, error: 'artifact_access_forbidden' }, 'errors.permissionDenied'],
        [{ status: 404, error: 'Artifact not found' }, 'artifacts.notFound'],
        ['lostReply', 'toolView.pending.unknownDescription'],
    ] as const)('says in words why an acceptance did not come back (%j), and keeps the step', async (refuses, words) => {
        const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
        try {
            const { screen } = await openVersion({ v2: 'Earlier', v3: 'Current', bodyVersion: 3, acceptance: { 3: null }, refuses });
            await waitForHomeGovernance(() => expect(screen.findByTestId('artifact:accept')).not.toBeNull());
            await screen.pressByTestIdAsync('artifact:accept');
            await waitForHomeGovernance(() => expect(alert).toHaveBeenCalledTimes(1));
            expect(alert.mock.calls[0]!.slice(0, 2).join(' ')).toContain(words);
            expect(screen.findByTestId('artifact:accepted')).toBeNull();
            expect(screen.findByTestId('artifact:accept')).not.toBeNull();
            await screen.unmount();
        } finally { alert.mockRestore(); }
    });

    it.each([
        [{ actor: { kind: 'session' }, acceptedBy: { bodyVersion: 2, displayName: 'Nora' } }, 'acceptedByAgent'],
        [{ actor: { kind: 'workflowRun' } }, 'acceptedInWorkflow'],
        [{ acceptedBy: { bodyVersion: 2, displayName: 'Nora' } }, 'acceptedByPerson'],
        [{}, 'wasAccepted'],
    ] as const)('says that an earlier version was accepted, without offering it again (%j)', async (facts, key) => {
        const { screen } = await openVersion({ v2: 'Earlier', v3: 'Current', canAccept: true, acceptance: { 2: { acceptedAt: 12_345, ...facts }, 3: null } });
        await waitForHomeGovernance(() => expect(screen.findByTestId('artifact:accepted')).not.toBeNull());
        const words = screen.getTextContent(screen.findByTestId('artifact:accepted')!);
        expect(words.split(/[({ ]/)[0]).toBe(`sessionWork.allResults.${key}`);
        expect(screen.findByTestId('artifact:earlierVersion')).not.toBeNull();
        expect(screen.findByTestId('artifact:accept')).toBeNull();
        await screen.unmount();
    });

    it('offers acceptance only for the newest version', async () => {
        const { screen } = await openVersion({ v2: 'Earlier', v3: 'Current', canAccept: true, acceptance: { 2: null, 3: null } });
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Earlier'));
        expect(screen.findByTestId('artifact:viewLatest')).not.toBeNull();
        expect(screen.findByTestId('artifact:accept')).toBeNull();
        await screen.unmount();
    });

    it.each([[null, false], [{ acceptedAt: 12_345, acceptedBy: { bodyVersion: 3, displayName: 'Nora' } }, true]] as const)(
        'shows somebody who may only look the state, never the step (%j)', async (acceptance, shown) => {
            const { screen } = await openVersion({ v2: 'Earlier', v3: 'Current', bodyVersion: 3, access: 'view', acceptance: { 3: acceptance } });
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Current'));
            expect(screen.findByTestId('artifact:download')).not.toBeNull();
            expect(screen.findByTestId('artifact:accepted') !== null).toBe(shown);
            expect(screen.findByTestId('artifact:accept')).toBeNull();
            await screen.unmount();
        });

    it.each(['missing', 'present'] as const)('opens the exact head without acceptance on an older Home with a %s route', async legacyExact => {
        const { screen } = await openVersion({ v2: 'Earlier', v3: 'Current', legacyExact, render: () => <Opened bodyVersion={3} /> });
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(JSON.stringify({ body: 'Current' })));
        await screen.unmount();
    });

    it('does not use a cached head when the Home explicitly says that exact version was removed', async () => {
        const { screen } = await openVersion({ v2: 'Earlier', v3: 'Current', removedAtExactRead: 3, render: () => <Opened bodyVersion={3} /> });
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('version unavailable'));
        await screen.unmount();
    });
});

describe('A saved .csv', () => {
    const row = (index: number) => `"Mug, no. ${index}",${index}.50`;
    const csv = (rows: number, name = 'Item') => [`${name},Price`, ...Array.from({ length: rows }, (_, index) => row(index + 1))].join('\n');

    it('is a table in its newest version and in an earlier one, and says so', async () => {
        const { screen } = await openVersion({ v2: csv(2, 'Old item'), v3: csv(3), bodyVersion: 3, mime: 'text/csv' });
        await waitForHomeGovernance(() => expect(screen.findByTestId('artifact:table')).not.toBeNull());
        expect(screen.getTextContent()).toContain('Mug, no. 3');
        expect(screen.getTextContent()).not.toContain('"Mug');
        expect(screen.getTextContent()).toContain(t('sessionWork.cameBack.kind.table'));
        await screen.unmount();
        await act(async () => { await disposeHome?.(); disposeHome = undefined; });
        const { screen: earlier } = await openVersion({ v2: csv(2, 'Old item'), v3: csv(3), mime: 'text/csv' });
        await waitForHomeGovernance(() => expect(earlier.findByTestId('artifact:table')).not.toBeNull());
        expect(earlier.getTextContent()).toContain('Old item');
        expect(earlier.getTextContent()).toContain('Mug, no. 2');
        await earlier.unmount();
    });

    it('draws only a part of the rows of a long file', async () => {
        const { screen } = await openVersion({ v2: csv(1), v3: csv(20_000), bodyVersion: 3, mime: 'text/csv' });
        await waitForHomeGovernance(() => expect(screen.findByTestId('artifact:table-rows')).not.toBeNull());
        expect(screen.findByTestId('artifact:table-rows')?.props.data).toHaveLength(20_001);
        expect(screen.getTextContent()).not.toContain('Mug, no. 20000');
        await screen.unmount();
    });

    it('stays text when a quote in it never ends', async () => {
        const { screen } = await openVersion({ v2: csv(1), v3: 'Item,Note\nMug,"never closed', bodyVersion: 3, mime: 'text/csv' });
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('never closed'));
        expect(screen.findByTestId('artifact:table')).toBeNull();
        await screen.unmount();
    });
});

describe('What can be done with an opened result', () => {
    const maker = 'later-return';
    const holdMaker = (canWrite: boolean, goesOn = true) => act(() => getStorage().getState().applySessions([createSessionFixture({ id: maker,
        accessLevel: canWrite ? undefined : 'view', canApprovePermissions: false,
        metadata: { path: '/kiln', host: 'studio', machineId: 'machine-1', ...(goesOn ? { flavor: 'claude', claudeSessionId: 'kept' } : {}) } })]));
    const readDraft = (serverId: string) => readSessionDraftComposerSnapshot({ kind: 'session', sessionId: maker }, createServerAccountScope(serverId, 'owner')!);

    it('takes the result, with its version, back to the conversation that made it, once however often it is pressed', async () => {
        const { screen, serverId } = await openVersion({ v2: 'Two customers replied.', v3: 'Nine customers replied.', bodyVersion: 3,
            returns: { earlier: 'earlier-return', later: maker } });
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Nine customers replied.'));
        expect(screen.findByTestId('artifact:askForChange')).toBeNull();
        holdMaker(true);
        await waitForHomeGovernance(() => expect(screen.findByTestId('artifact:askForChange')).not.toBeNull());
        await screen.pressByTestIdAsync('artifact:askForChange');
        await screen.pressByTestIdAsync('artifact:askForChange');

        expect(readDraft(serverId)?.references).toEqual([expect.objectContaining({ kind: 'happier.artifact', ref: expect.stringContaining('report'),
            label: expect.stringMatching(/^Customer update · .*3/) })]);
        expect(navigation.push).toHaveBeenLastCalledWith(buildScopedSessionRouteHref({ sessionId: maker, serverId }));
        await screen.unmount();
    });

    it.each([{ width: 1440, row: ['artifact:use-again', 'artifact:openPage', 'artifact:askForChange'], menu: [] },
        { width: 390, row: ['artifact:use-again', 'artifact:openPage'], menu: ['artifact:askForChange'] }])('puts Use again first, in words, at $width', async ({ width, row, menu }) => {
        const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ width, height: 844, scale: 1, fontScale: 1 });
        const { screen } = await openVersion({ v2: '<p>January</p>', v3: '<p>February</p>', page: true, bodyVersion: 3, returns: { earlier: 'earlier-return', later: maker } });
        holdMaker(true);
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId('artifact:use-again')).not.toBeNull());
            const shown = () => [...new Set(screen.findAll(node => ['artifact:use-again', 'artifact:openPage', 'artifact:askForChange'].includes(node.props.testID)).map(node => node.props.testID as string))];
            await waitForHomeGovernance(() => expect(shown()).toEqual(row));
            expect(screen.getTextContent(screen.findByTestId('artifact:use-again')!)).toContain(t('repeatResult.again'));
            await screen.pressByTestIdAsync('artifact:more.trigger');
            await waitForHomeGovernance(() => expect(shown().filter(id => !row.includes(id))).toEqual(menu));
        } finally { dimensions.mockRestore(); await screen.unmount(); }
    });

    it('offers no way back where the person can only read that conversation or it ended for good, and none from an earlier version', async () => {
        for (const { bodyVersion, canWrite, goesOn } of [{ bodyVersion: 3, canWrite: false, goesOn: true },
            { bodyVersion: 3, canWrite: true, goesOn: false }, { bodyVersion: 2, canWrite: true, goesOn: true }]) {
            const { screen } = await openVersion({ v2: 'Two customers replied.', v3: 'Nine customers replied.', bodyVersion,
                returns: { earlier: maker, later: maker } });
            holdMaker(canWrite, goesOn);
            await waitForHomeGovernance(() => expect(screen.findByTestId('artifact:actions')).not.toBeNull());
            expect(screen.findByTestId('artifact:askForChange')).toBeNull();
            await screen.unmount();
            await disposeHome?.();
            act(() => getStorage().getState().deleteSession(maker));
        }
    });

    // A Document its agent wrote and then named in a report has no file behind it.
    it('lets "Edited … ago" grow while the result stays open', async () => {
        const artifact = { id: 'sale', title: 'Spring sale', isDecrypted: true, header: { title: 'Spring sale' }, headerVersion: 1, bodyVersion: 1, seq: 1,
            createdAt: 1, updatedAt: Date.now() - 7 * 3_600_000 } satisfies DecryptedArtifact;
        const screen = await renderScreen(<ArtifactResultFactsLine artifact={artifact} collaboration={null} openThreadList={() => {}} audience={null} />);
        expect(screen.getTextContent()).toContain(t('time.hoursAgoShort', { count: 7 }));
        vi.useFakeTimers({ now: Date.now(), toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        try {
            // The App's one clock takes up the timers of this test.
            await act(async () => { sessionListRuntimeClock.requestWake({}, Date.now() + 1); vi.advanceTimersByTime(1); });
            await act(async () => { vi.advanceTimersByTime(3_660_000); });
            expect(screen.getTextContent()).toContain(t('time.hoursAgoShort', { count: 8 }));
        } finally {
            vi.useRealTimers();
        }
        await screen.unmount();
    });

    it.each([false, true])('opens the conversation it names, and the Run inside that conversation by a link of its own (without a file: %s)', async withoutFile => {
        const { screen, serverId } = await openVersion({ v2: 'Two customers replied.', v3: 'Nine customers replied.', bodyVersion: 3, withoutFile,
            returns: { earlier: maker, later: maker },
            details: { 3: { returned: { v: 1, at: 3_000, bodyVersion: 3, by: { kind: 'execution_run', id: 'photo-run', sessionId: maker } } } } });
        holdMaker(true);
        await waitForHomeGovernance(() => expect(screen.findByTestId('artifact:provenance:open')).not.toBeNull());
        await screen.pressByTestIdAsync('artifact:provenance:open');
        expect(navigation.push).toHaveBeenLastCalledWith(buildScopedSessionRouteHref({ sessionId: maker, serverId }));

        const run = screen.findByTestId('artifact:run');
        expect(screen.getTextContent(run!)).toBe(t('runs.openRun'));
        await screen.pressByTestIdAsync('artifact:run');
        expect(navigation.push).toHaveBeenLastCalledWith(buildSessionExecutionRunRouteHref({ sessionId: maker, runId: 'photo-run', serverId }));
        await screen.unmount();
    });

    it('has no link to a Run when the conversation itself made the result', async () => {
        const { screen } = await openVersion({ v2: 'Two customers replied.', v3: 'Nine customers replied.', bodyVersion: 3, returns: { earlier: maker, later: maker } });
        holdMaker(true);
        await waitForHomeGovernance(() => expect(screen.findByTestId('artifact:provenance:open')).not.toBeNull());
        expect(screen.findByTestId('artifact:run')).toBeNull();
        await screen.unmount();
    });

    it('closes a result shared with somebody by saying that an agent made it, not that its conversation is unavailable', async () => {
        const { screen } = await openVersion({ v2: 'Two customers replied.', v3: 'Nine customers replied.', otherHome: true,
            returns: { earlier: maker, later: maker } });
        await waitForHomeGovernance(() => expect(screen.findByTestId('artifact:madeBy')).not.toBeNull());
        const made = () => screen.getTextContent(screen.findByTestId('artifact:madeBy')!);
        const words = `${t('artifacts.browser.provenance.agentWork')} · `;
        expect(made().startsWith(words)).toBe(true);
        act(() => getStorage().getState().deleteSession(maker));
        expect(made().startsWith(words)).toBe(true);
        expect(screen.findByTestId('artifact:provenance:open')).toBeNull();
        await screen.unmount();
    });

    it('says who can see a page, and asks for that once', async () => {
        const { screen, paths } = await openVersion({ v2: '<p>Old</p>', v3: '<p>New</p>', page: true, bodyVersion: 3 });
        await waitForHomeGovernance(() => expect(screen.getTextContent(screen.findByTestId('artifact:facts')!)).toContain(t('memoryContext.memory.accessPrivate')));
        expect(paths.filter(path => path.endsWith('/access/grants'))).toHaveLength(1);
        await screen.unmount();
    });

    it('opens a page on the whole screen, and the page of an earlier version beside the way to the newest', async () => {
        const { screen } = await openVersion({ v2: '<h1>Summer</h1>', v3: '<h1>Autumn</h1>', page: true });
        await waitForHomeGovernance(() => expect(screen.findByTestId('artifact:openPage')?.props.disabled).toBeFalsy());
        expect(screen.findByTestId('artifact:earlierVersion')).not.toBeNull();
        expect(screen.findByTestId('artifact:viewLatest')).not.toBeNull();
        await screen.pressByTestIdAsync('artifact:openPage');
        expect(screen.findByTestId('artifact:openedPage-screen')).not.toBeNull();
        await screen.unmount();
    });
});

describe('The Task an opened result was returned to', () => {
    // Another surface of the App, such as the Inbox, that shows the same Tasks.
    let openInbox = () => {};
    let inboxStatus: string | undefined;
    function ElsewhereInTheApp() {
        const [reads, setReads] = React.useState(false);
        openInbox = () => setReads(true);
        const lifetime = useActiveServerAccountScopeLifetime();
        inboxStatus = useAccountTaskInventory(reads ? lifetime : null).status;
        return null;
    }
    const open = async (input: Partial<Parameters<typeof openVersion>[0]>) => {
        const opened = await openVersion({ v2: 'Two customers replied.', v3: 'Nine customers replied.', bodyVersion: 3,
            returns: { earlier: 'maker', later: 'maker' }, render: () => <><ElsewhereInTheApp /><ArtifactDetailScreen /></>, ...input });
        await waitForHomeGovernance(() => expect(opened.screen.getTextContent()).toContain(input.bodyVersion === 2 ? 'Two customers replied.' : 'Nine customers replied.'));
        return { ...opened, taskReads: () => opened.paths.filter(path => path.startsWith('GET /v1/tasks')).length };
    };
    const report = (bodyVersion: number) => ({ artifactId: 'report', bodyVersion });
    const taskHref = (id: string, owner?: string) => buildPluginAppPageRoutePath(buildTriageEntryPageV1({ source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(id, owner) }));
    const links = (screen: Awaited<ReturnType<typeof open>>['screen']) => screen.findAllHostsByTestId('artifact:task:open');

    it.each([[1440, undefined], [390, 'nora']] as const)('stands beside who made it at its own address, and opens it, at %s', async (width, owner) => {
        const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ width, height: 844, scale: 1, fontScale: 1 });
        const title = 'Ask every customer of the last three months what the new checkout still lacks';
        const { screen, taskReads } = await open({ tasks: [{ id: 'ask', title, owner, results: [report(3)] }] });
        try {
            await waitForHomeGovernance(() => expect(links(screen)).toHaveLength(1));
            expect(taskReads()).toBe(1);
            expect(screen.getTextContent(screen.findByTestId('artifact:madeBy')!)).toContain(title);
            expect(links(screen)[0]!.props.accessibilityLabel ?? links(screen)[0]!.props['aria-label']).toBe(`${t('sessionWork.cameBack.toTask.openTask')}: ${title}`);
            await screen.pressByTestIdAsync('artifact:task:open');
            expect(navigation.push).toHaveBeenLastCalledWith(taskHref('ask', owner));
        } finally { dimensions.mockRestore(); await screen.unmount(); }
    });

    it('reads the Tasks once for every result and the Inbox', async () => {
        const { screen, taskReads } = await open({ tasks: [{ id: 'ask', title: 'Ask the customers', results: [report(3)] }] });
        await waitForHomeGovernance(() => expect(links(screen)).toHaveLength(1));
        await screen.unmount();

        const second = await renderScreen(<><ElsewhereInTheApp /><ArtifactDetailScreen /></>);
        await waitForHomeGovernance(() => expect(links(second)).toHaveLength(1));
        await act(async () => openInbox());
        await waitForHomeGovernance(() => expect(inboxStatus).toBe('ready'));
        expect(taskReads()).toBe(1);
        await second.unmount();
    });

    it('leaves the page as it is when the Tasks cannot be read', async () => {
        const { screen, taskReads } = await open({ tasks: 'fails' });
        await waitForHomeGovernance(() => expect(taskReads()).toBeGreaterThan(0));
        await act(async () => openInbox());
        await waitForHomeGovernance(() => expect(inboxStatus).toBe('unavailable'));
        expect(screen.findByTestId('artifact:madeBy')).not.toBeNull();
        expect(screen.getTextContent()).toContain('Nine customers replied.');
        expect(links(screen)).toHaveLength(0);
        await screen.unmount();
    });

    it.each([
        ['somebody the document is shared with', { access: 'view' }],
        ['a document nobody returned', { returns: undefined }],
    ] as const)('reads no Tasks and names none for %s', async (_who, input) => {
        const { screen, taskReads } = await open({ ...input, tasks: [{ id: 'launch', title: 'Secret launch', results: [report(3)] }] });
        expect(taskReads()).toBe(0);
        // Not even when the App holds them already.
        await act(async () => openInbox());
        await waitForHomeGovernance(() => expect(inboxStatus).toBe('ready'));
        expect(links(screen)).toHaveLength(0);
        expect(screen.getTextContent()).not.toContain('Secret launch');
        await screen.unmount();
    });

    it.each([
        ['the one that holds this version', [{ id: 'this', title: 'This version', updatedAt: 5, results: [report(3)] }, { id: 'later', title: 'Later Task', updatedAt: 9, results: [report(2)] }], 'this'],
        ['the newest when none holds it', [{ id: 'old', title: 'Old Task', updatedAt: 5, results: [report(1)] }, { id: 'later', title: 'Later Task', updatedAt: 9, results: [report(2)] }], 'later'],
    ] as const)('names one of several Tasks: %s', async (_which, tasks, expected) => {
        const { screen } = await open({ tasks });
        await waitForHomeGovernance(() => expect(links(screen)).toHaveLength(1));
        await screen.pressByTestIdAsync('artifact:task:open');
        expect(navigation.push).toHaveBeenLastCalledWith(taskHref(expected));
        await screen.unmount();
    });

    it('keeps the Task out of the saved file', async () => {
        const { screen } = await open({ bodyVersion: 2, tasks: [{ id: 'ask', title: 'Ask the customers', results: [report(2)] }] });
        await waitForHomeGovernance(() => expect(links(screen)).toHaveLength(1));
        await screen.pressByTestIdAsync('artifact:download');
        await waitForHomeGovernance(() => expect(saved).toHaveLength(1));
        expect(new TextDecoder().decode(saved[0]!.bytes)).toBe('Two customers replied.');
        await screen.unmount();
    });
});

it.each(['deleted', 'archived'] as const)('sends a correction for the exact edition once and preserves its words when the source Session is %s', async (sourceState) => {
    const earlier = 'earlier-return';
    const later = 'later-return';
    const accepted = new Map<string, { sessionId: string; message: string }>();
    const retries: { sessionId: string; localId: string }[] = [];
    const drafts: string[] = [];
    const outcomes: unknown[] = [];
    let target: string | null | undefined;
    const executor = createUiActionExecutorBoundary(createActionExecutorBoundaryFixture({
        resolveSessionReference: async ({ context: { serverId }, sessionId }) => serverId && (sessionId === earlier || (sessionId === later && sourceState === 'archived'))
            ? { kind: 'unique', address: { serverId, sessionId } }
            : { kind: 'none' },
        // Transport accepted one message, but the App outbox has yet to learn that.
        sessionSendMessage: async ({ localId, sessionId, message }) => {
            if (sessionId === later) return { status: 'rejected', code: 'session_input_archived' };
            if (!localId || accepted.size) throw new Error('Expected only one identified handoff');
            accepted.set(localId, { sessionId, message });
            return { status: 'outcomeUnknown', localId, code: SESSION_INPUT_PENDING_CODE };
        },
        sessionPendingRetry: async ({ input }) => {
            retries.push(input);
            return accepted.get(input.localId)?.sessionId === input.sessionId;
        },
        sessionAuthoringOpen: async ({ input }) => {
            if ('seed' in input) drafts.push(input.seed?.prompt ?? '');
            return { kind: 'opened', draftId: 'correction-draft', destination: 'newSession' };
        },
    }), 'owner');
    const text = 'Correct the customer count.';

    function DocumentEdition({ bodyVersion, serverId, anotherDocument }: { bodyVersion: number; serverId: string; anotherDocument?: boolean }) {
        const read = useArtifactVersion('report', bodyVersion);
        const artifact = read.result?.artifact;
        const lifetime = read.lifetime;
        if (!artifact || !lifetime) return null;
        const execute: ReturnType<typeof useMountedActionExecution>['execute'] = async (actionId, input, operation) => {
            const result = await (operation?.confirmed ? executor.executeConfirmed : executor.execute)(actionId, input, {
                surface: 'ui', authority: 'present_user', serverId,
                actionRequestId: operation?.actionRequestId, signal: operation?.signal,
            });
            outcomes.push(result);
            return result;
        };
        return <OpenEdition artifact={anotherDocument ? { ...artifact, id: 'another-report' } : artifact} lifetime={lifetime} execute={execute} />;
    }
    function OpenEdition({ artifact, lifetime, execute }: Pick<Parameters<typeof presentDocumentReviewCorrection>[0], 'lifetime' | 'execute'>
        & { artifact: DecryptedArtifact }) {
        const change = useDocumentChangeRequest({ artifact, lifetime, execute });
        const { end, bar } = useDocumentReviewParts({ change, artifact, lifetime, scope: lifetime.scope, canStart: true, canChange: true, earlier: false, column: null,
            review: useDocumentReview({ artifactId: artifact.id, shownVersion: artifact.bodyVersion, scope: null, enabled: false }) });
        if (change.asking) target = change.asking.request.session?.sessionId ?? null;
        return <>
            <Text>{String(artifact.body)}</Text>
            <Pressable testID="fix-open-edition" onPress={() => { void change.start('fix', text); }} />
            <Pressable testID="ask-open-edition" onPress={() => { void change.start('ask', ''); }} />
            {end}{bar}
        </>;
    }
    const show = (bodyVersion: number, serverId: string, anotherDocument = false) => <ModalProvider><DocumentEdition bodyVersion={bodyVersion} serverId={serverId} anotherDocument={anotherDocument} /></ModalProvider>;
    const { screen, serverId } = await openVersion({ v2: 'Two customers replied.', v3: 'Nine customers replied.',
        returns: { earlier, later }, render: serverId => show(2, serverId) });
    try {
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Two customers replied.'));
        await screen.pressByTestIdAsync('fix-open-edition');
        await waitForHomeGovernance(() => expect(outcomes).toHaveLength(1));
        expect([...accepted.values()], JSON.stringify(outcomes)).toEqual([{ sessionId: earlier, message: expect.stringContaining(text) }]);
        expect([...accepted.values()][0]?.message).toContain(artifactViewRoute('report', { serverId, bodyVersion: 2 }));
        // The message may have arrived: its words can't change any more, only be asked for again.
        await waitForHomeGovernance(() => expect(screen.findByTestId('document-ask:send')).not.toBeNull());
        expect(screen.findByTestId('document-ask:message')?.props.editable).toBe(false);
        expect(screen.getTextContent()).toContain(t('common.retry'));

        const retry = screen.findByTestId('document-ask:send')!.props.onPress;
        await act(async () => { retry(); retry(); });
        await waitForHomeGovernance(() => expect(screen.findByTestId('document-ask:sent')).not.toBeNull());
        expect(screen.findByTestId('document-ask:send')).toBeNull();
        expect(retries).toEqual([{ sessionId: earlier, localId: [...accepted.keys()][0] }]);

        await screen.update(show(2, serverId, true));
        expect(screen.findByTestId('document-ask:sent')).toBeNull();

        await screen.update(show(1, serverId));
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('A version with no source Session.'));
        await screen.pressByTestIdAsync('ask-open-edition');
        await waitForHomeGovernance(() => expect(screen.findByTestId('transcript-send-to-session-option-new-session'), screen.getTextContent()).not.toBeNull());
        expect(screen.findByTestId('document-ask:send')).toBeNull();
        await screen.pressByTestIdAsync('transcript-send-to-session-option-new-session');
        await waitForHomeGovernance(() => expect(screen.findByTestId('document-ask:message')).not.toBeNull());
        expect(target).toBeNull();
        await waitForHomeGovernance(() => expect(screen.findByTestId('transcript-send-to-session-option-new-session')).toBeNull());
        await act(async () => { screen.findByTestId('document-ask:message')?.props.onChangeText('It is nine.'); });
        await screen.pressByTestIdAsync('document-ask:send');
        await waitForHomeGovernance(() => expect(drafts).toHaveLength(1));
        expect(drafts[0]).toContain('It is nine.');
        expect(drafts[0]).toContain(artifactViewRoute('report', { serverId, bodyVersion: 1 }));
        expect(accepted.size).toBe(1);

        await screen.update(show(3, serverId));
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Nine customers replied.'));
        await screen.pressByTestIdAsync('ask-open-edition');
        await waitForHomeGovernance(() => expect(screen.findByTestId('document-ask:send')).not.toBeNull());
        expect(target).toBe(later);
        await act(async () => { screen.findByTestId('document-ask:message')?.props.onChangeText('It is eight.'); });
        await screen.pressByTestIdAsync('document-ask:send');
        // The original Session cannot accept input. The person chooses where the same words go.
        await waitForHomeGovernance(() => expect(screen.findByTestId('transcript-send-to-session-option-new-session'), JSON.stringify(outcomes.at(-1))).not.toBeNull());
        expect(screen.findByTestId('document-ask:message')?.props.value).toBe('It is eight.');
        await screen.pressByTestIdAsync('transcript-send-to-session-option-new-session');
        await waitForHomeGovernance(() => expect(drafts).toHaveLength(2));
        expect(drafts[1]).toContain('It is eight.');
        await waitForHomeGovernance(() => expect(screen.findByTestId('document-ask:send')).toBeNull());
        expect(accepted.size).toBe(1);
    } finally {
        await screen.unmount();
    }
});
