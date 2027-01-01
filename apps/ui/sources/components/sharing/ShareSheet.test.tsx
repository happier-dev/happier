import { SHARE_SHEET_HOST } from '@/components/sharing/shareSheetHost';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushHookEffects, renderScreen } from '@/dev/testkit';
import { ShareSheet } from '@happier-dev/plugin-ui/components';
import { t } from '@/text';
import { Platform } from 'react-native';
import * as shareLinks from '@/components/sessions/sharing/publicShareApplicationUrl';
import { seedPersistedHomeProfilesForTests } from '@/dev/testkit/fixtures/persistedHomeProfiles';
import { deleteServerFeaturesSnapshot, primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { getActiveServerId } from '@/sync/domains/server/serverProfiles';
import { createDocumentShareAdapter } from './documents/documentShareAdapter';
import { createTaskShareAdapter } from './tasks/taskShareAdapter';
import { buildShareSheetSelectionStep } from '@happier-dev/plugin-ui/components';
import type { ShareSheetActions, ShareSheetAdapter, ShareSheetModel } from './shareSheetTypes';
import { DisclosureCaret } from '@/components/ui/lists/DisclosureCaret';
import { ArtifactAccessGrantsListResponseV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { presentSharePrincipal } from './sharePrincipalPresentation';
import { SelectionList } from '@/components/ui/selectionList';
import { REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { WIDGET_DEFINITION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/widgets/widgetDefinitionArtifactV1';

const routerPush = vi.hoisted(() => vi.fn());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push: routerPush } }).module);

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
// The virtualized renderer is a third-party boundary; all sharing/list logic stays real.
vi.mock('@legendapp/list/react-native', async () => {
    const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
    return createLegendListModuleMock({ renderItems: true });
});

const noop = () => {};
const actions: ShareSheetActions = {
    setQuery: noop, retryDirectory: noop, loadMore: noop, addPrincipal: noop, retryMutation: noop,
    setAccessLevel: noop, requestRemove: noop, confirmRemove: noop, cancelRemove: noop, explain: noop,
};
const model: ShareSheetModel = {
    revision: 0, editable: true, stale: false, owner: null, grants: [],
    directory: { query: '', sections: [] },
};
const adapter = createDocumentShareAdapter({ artifactId: 'wf-1', kind: 'workflow-definition.v1',
    grants: [], loading: false, readOnly: false, retryContent: noop });

afterEach(() => vi.useRealTimers());

async function startAdding(screen: Awaited<ReturnType<typeof renderScreen>>, inputTestID = 'document-share-search') {
    const input = screen.find(node => node.props?.testID === inputTestID && typeof node.props.onFocus === 'function');
    await act(async () => { input.props.onFocus(); });
}

describe('ShareSheet that only says who is in', () => {
    const viewer = { ...presentSharePrincipal({ ref: { kind: 'account', accountId: 'nora' }, name: 'Nora', viewerAccountId: 'nora' }) };
    const sam = presentSharePrincipal({ ref: { kind: 'account', accountId: 'sam' }, name: 'Sam', username: 'sam-k' });
    const people = (editable: boolean): ShareSheetModel => ({ ...model, editable, owner: { principal: viewer },
        directory: { query: '', sections: [{ kind: 'account', title: 'People', candidates: [], status: 'idle', resolved: true,
            cursor: null, hasMore: false, loadingMore: false, resolveCandidates: async () => [] }] },
        grants: [{ grant: sam.ref, principal: sam, level: { kind: 'editable', value: 'edit', options: ['view', 'edit'] },
            removal: { kind: 'allowed' }, operation: { kind: 'idle' } }] });
    const roster: ShareSheetAdapter = { ...adapter, levels: { view: { label: 'Can read' }, edit: { label: 'Can post' } }, rosterOnly: { title: 'In this discussion' }, notes: ['Only invited people can read this.'] };

    it.each([true, false])('has no field to add with, and only who may change a part gets its choice (manager: %s)', async (editable) => {
        const screen = await renderScreen(<ShareSheet host={SHARE_SHEET_HOST} model={people(editable)} actions={actions}
            adapter={roster} presentation="inline" testID="people" />);
        const text = screen.getTextContent();
        expect(text).toContain('In this discussion');
        expect(text).toContain('Only invited people can read this.');
        expect(text).not.toContain(t('shareSheet.whoHasAccess'));
        expect(text).toContain(t('shareSheet.you'));
        expect(text).not.toContain('Nora');
        expect(screen.findAll(node => /-search$|-browse:/.test(String(node.props?.testID)))).toHaveLength(0);
        expect(screen.findByTestId(`people:document-share-level:${sam.key}`) !== null).toBe(editable);
        expect(text).toContain('Can post');
        await screen.unmount();
    });
});

describe('ShareSheet full presentation', () => {
    it('keeps private identifiers out of a document recipient’s Technical details', async () => {
        const code = 'database_transaction_timeout';
        const recipientAdapter = createDocumentShareAdapter({ artifactId: 'shared-document', kind: 'workflow-definition.v1',
            grants: [], loading: false, readOnly: true, retryContent: noop, issue: {
                code, message: t('approvals.transientFailureTitle'), retryable: true,
                actionFailure: { ok: false, error: code, errorCode: code, requestId: 'document-roster-refusal', effectAttempted: false,
                    failureCause: { phase: 'home.database.transaction', errorClass: 'HttpStatusError', errorCode: code, httpStatus: 503 },
                    details: { reason: 'private_project_slug', status: 'private_team_slug', kind: 'private_machine_slug' } },
            } });
        const screen = await renderScreen(<ShareSheet host={SHARE_SHEET_HOST} model={{ ...model, editable: false }}
            actions={actions} adapter={recipientAdapter} presentation="full" testID="document-share-editor" />);
        expect(screen.getTextContent()).not.toContain('document-roster-refusal');
        await screen.pressByTestIdAsync('document-share-roster-failure-details');
        const details = screen.getTextContent();
        expect(details).toContain(code);
        expect(details).toContain('document-roster-refusal');
        expect(details).toContain('home.database.transaction');
        expect(details).toContain('false');
        expect(details).not.toMatch(/private_(?:project|team|machine)_slug/);
        await screen.unmount();
    });

    it('keeps cold searched directories loading across sources until their answers settle', async () => {
        vi.useFakeTimers();
        const directory: ShareSheetModel['directory'] = { query: 'Ada', sections: (['account', 'group'] as const).map(kind => ({
            kind, title: kind, candidates: [], status: 'loading',
            cursor: null, hasMore: false, loadingMore: false, resolveCandidates: async () => [],
        })) };
        const render = (settled: boolean) => <SelectionList testID="directory-test" inputValue="Ada" onSelect={noop} onRequestClose={noop}
            rootStep={buildShareSheetSelectionStep({ host: SHARE_SHEET_HOST, model: { ...model, revision: settled ? 1 : 0, directory: {
                ...directory, sections: directory.sections.map(section => ({ ...section, status: settled ? 'idle' : 'loading', resolved: settled })),
            } }, actions, adapter, presentation: 'full', idPrefix: '', onExpand: noop })} />;
        const screen = await renderScreen(render(false));
        await flushHookEffects();
        await act(async () => { await vi.advanceTimersByTimeAsync(200); });
        expect(screen.findByTestId('document-share-search-empty')).toBeNull();
        expect(screen.getTextContent()).toContain(t('common.loading'));
        expect(screen.getTextContent()).not.toContain(t('selectionList.emptyMatch'));
        await screen.update(render(true));
        await act(async () => { await vi.advanceTimersByTimeAsync(200); });
        await vi.waitFor(() => expect(screen.findByTestId('document-share-search-empty')).not.toBeNull());
    });

    it('says a loading Team directory once, on its Browse row, and leaves Suggested Teams out until Teams arrive', async () => {
        vi.useFakeTimers();
        const team = presentSharePrincipal({ ref: { kind: 'team', teamId: 'platform' }, name: 'Platform' });
        const rows = [{ principal: team, addition: { kind: 'allowed' as const }, operation: { kind: 'idle' as const } }];
        const render = (arrived: boolean) => <SelectionList testID="directory-test" inputValue="" onSelect={noop} onRequestClose={noop}
            rootStep={buildShareSheetSelectionStep({ host: SHARE_SHEET_HOST, model: { ...model, revision: arrived ? 1 : 0, directory: {
                query: '', sections: [{ kind: 'team', title: 'Teams', candidates: arrived ? rows : [], status: arrived ? 'idle' : 'loading',
                    resolved: arrived, cursor: null, hasMore: false, loadingMore: false, resolveCandidates: async () => arrived ? rows : [] }],
            } }, actions, adapter, presentation: 'full', idPrefix: '', onExpand: noop })} />;
        const screen = await renderScreen(render(false));
        await flushHookEffects();
        await act(async () => { await vi.advanceTimersByTimeAsync(200); });
        expect(screen.findByTestId('document-share-browse:team')).not.toBeNull();
        expect(screen.getTextContent()).toContain(t('common.loading'));
        // The Browse row says it; a headless Suggested Teams section would say it a second time, out of the row column.
        expect(screen.findByTestId('directory-test:section:directory:team')).toBeNull();

        await screen.update(render(true));
        await act(async () => { await vi.advanceTimersByTimeAsync(200); });
        await vi.waitFor(() => expect(screen.findByTestId('directory-test:section:directory:team')).not.toBeNull());
        expect(screen.getTextContent()).toContain('Platform');
        expect(screen.getTextContent()).not.toContain(t('common.loading'));
    });

    it('keeps a selected grant while folded directories become searched asynchronous results across kinds', async () => {
        const chosen = presentSharePrincipal({ ref: { kind: 'account', accountId: 'chosen' }, name: 'Shared person' });
        const candidate = presentSharePrincipal({ ref: { kind: 'account', accountId: 'other' }, name: 'Shared colleague' });
        const candidates = [candidate,
            presentSharePrincipal({ ref: { kind: 'team', teamId: 'design' }, name: 'Shared Team' }),
            presentSharePrincipal({ ref: { kind: 'group', teamId: 'design', groupId: 'editors' }, name: 'Shared Group' }),
        ];
        const state: ShareSheetModel = { ...model, grants: [{
            grant: chosen.ref, principal: chosen, level: { kind: 'editable', value: 'view', options: ['view'] },
            removal: { kind: 'allowed' }, operation: { kind: 'idle' },
        }], directory: { query: '', sections: candidates.map(candidate => ({
            kind: candidate.ref.kind, title: candidate.ref.kind, status: 'idle', candidates: [],
            cursor: null, hasMore: false, loadingMore: false,
            resolveCandidates: async () => (candidate.ref.kind === 'account' ? [chosen, candidate] : [candidate]).map(principal => ({
                principal, addition: { kind: 'allowed' as const }, operation: { kind: 'idle' as const },
            })),
        })) } };
        const build = (query: string, revealSuggestions: boolean) => buildShareSheetSelectionStep({ host: SHARE_SHEET_HOST,
            model: { ...state, directory: { ...state.directory, query } }, actions, adapter,
            presentation: 'full', idPrefix: '', onExpand: noop, revealSuggestions,
        });
        const collapsed = build('', false);
        expect(collapsed.sections.some(section => section.id === 'directory-controls')).toBe(true);
        const searched = build('shared', true);
        for (const step of [collapsed, searched]) {
            const grants = step.sections.filter(section => section.kind === 'static')
                .flatMap(section => section.options).filter(option => option.id === chosen.key);
            expect(grants).toHaveLength(1);
            expect(grants[0]?.label).toBe(chosen.displayName);
        }
        const directories = searched.sections.filter(section => section.kind === 'dynamic');
        expect(directories).toHaveLength(3);
        for (const directory of directories) {
            const result = await directory.resolve('shared', new AbortController().signal);
            // Directories are presented account, group, team by their canonical order.
            const expected = candidates.find(candidate => directory.id === `directory:${candidate.ref.kind}`);
            expect(expected).toBeDefined();
            expect(result.options.map(option => option.id)).toEqual([expected!.key]);
        }
        expect(build('', false).sections.map(section => section.id)).toEqual(collapsed.sections.map(section => section.id));
    });
    it('keeps browse entries above asynchronous suggestions', () => {
        const step = buildShareSheetSelectionStep({ host: SHARE_SHEET_HOST, model: { ...model, directory: { query: '', sections: [{
            kind: 'account', title: 'People', status: 'idle', candidates: [], cursor: null, hasMore: false,
            loadingMore: false, resolveCandidates: async () => [],
        }] } }, actions, adapter, presentation: 'full', idPrefix: '', onExpand: noop });
        expect(step.sections.findIndex(section => section.id.startsWith('directory-controls')))
            .toBeLessThan(step.sections.findIndex(section => section.id === 'directory:account'));
    });

    it.each(['team', 'group'] as const)('keeps lazy %s browsing reachable until an empty directory resolves', async (kind) => {
        vi.useFakeTimers();
        let reads = 0;
        function DirectorySheet({ ownsTeam }: { ownsTeam: boolean }) {
            const [resolved, setResolved] = React.useState(false);
            const rows = React.useMemo(() => ownsTeam ? [{
                principal: presentSharePrincipal({ ref: kind === 'team'
                    ? { kind: 'team', teamId: 'design' } : { kind: 'group', teamId: 'design', groupId: 'editors' }, name: 'Design' }),
                addition: { kind: 'allowed' as const }, operation: { kind: 'idle' as const },
            }] : [], [ownsTeam]);
            const resolve = React.useCallback(async () => { reads++; setResolved(true); return rows; }, [rows]);
            return <ShareSheet host={SHARE_SHEET_HOST} model={{ ...model, directory: { query: '', sections: [{
                kind, title: kind === 'team' ? 'Teams' : 'Groups', status: 'idle', candidates: resolved ? rows : [],
                resolved, cursor: null, hasMore: false, loadingMore: false, resolveCandidates: resolve,
            }] } }} actions={actions} adapter={adapter} presentation="inline" testID="document-share-editor" />;
        }
        for (const ownsTeam of [true, false]) {
            const screen = await renderScreen(<DirectorySheet ownsTeam={ownsTeam} />);
            await flushHookEffects({ runOnlyPendingTimers: true });
            expect(reads).toBe(0);
            expect(screen.findByTestId(`document-share-browse:${kind}`)).not.toBeNull();
            await screen.pressByTestIdAsync(`document-share-browse:${kind}`);
            await flushHookEffects({ runOnlyPendingTimers: true });
            expect(reads).toBeGreaterThan(0);
            if (ownsTeam) expect(screen.getTextContent()).toContain('Design');
            // Return to the root with the settled directory projection.
            await screen.update(<ShareSheet host={SHARE_SHEET_HOST} model={{ ...model, directory: { query: '', sections: [{
                kind, title: 'Directory', status: 'idle', candidates: [], resolved: true,
                cursor: null, hasMore: false, loadingMore: false, resolveCandidates: async () => [],
            }] } }} actions={actions} adapter={adapter} presentation="inline" testID="document-share-editor" />);
            if (!ownsTeam) expect(screen.findByTestId(`document-share-browse:${kind}`)).toBeNull();
            await screen.unmount();
            reads = 0;
        }
    });
    it('renders reported template versions on their existing recipient rows and distinguishes no report from unavailable', async () => {
        const grant = { accessLevel: 'view', createdByAccountId: 'author', createdAt: 1 };
        const response = ArtifactAccessGrantsListResponseV1Schema.parse({ artifactId: 'template', ownerAccountId: 'author', access: 'owner', grants: [
            { ...grant, principal: { kind: 'account', accountId: 'maya' }, display: { name: 'Maya' }, acceptedVersions: [
                { version: '1.0.0', copies: 2, reportedAt: 100 }, { version: '2.0.0', copies: 1, reportedAt: 200 },
            ] },
            { ...grant, principal: { kind: 'account', accountId: 'nora' }, display: { name: 'Nora' }, acceptedVersions: [] },
            { ...grant, principal: { kind: 'account', accountId: 'alex' }, display: { name: 'Alex' } },
            { ...grant, principal: { kind: 'team', teamId: 'design' }, display: { name: 'Design' } },
        ] });
        const roster: ShareSheetModel = { ...model, grants: response.grants.map(row => ({
            grant: row.principal, principal: presentSharePrincipal({ ref: row.principal, name: row.display.name }),
            level: { kind: 'editable', value: row.accessLevel, options: ['view'] },
            removal: { kind: 'allowed' }, operation: { kind: 'idle' },
        })) };
        const templateAdapter = createDocumentShareAdapter({ artifactId: response.artifactId, kind: 'bot_template.v1',
            grants: response.grants, loading: false, readOnly: false, retryContent: noop });
        const screen = await renderScreen(<ShareSheet host={SHARE_SHEET_HOST} model={roster} actions={actions}
            adapter={templateAdapter} presentation="full" testID="document-share-editor" />);
        expect(screen.getTextContent()).toContain('Last reported 1.0.0 · copies: 2');
        expect(screen.getTextContent()).toContain('Last reported 2.0.0 · copies: 1');
        const step = buildShareSheetSelectionStep({ host: SHARE_SHEET_HOST, model: roster, actions, adapter: templateAdapter,
            presentation: 'full', onExpand: noop, idPrefix: '' });
        const current = step.sections.find(section => section.id === 'current');
        if (current?.kind !== 'static') throw new Error('Expected existing recipient rows');
        const rows = new Map(current.options.map(option => [option.id, option]));
        expect(rows.get('account:maya')?.accessibilityLabel).toContain('1.0.0');
        expect(rows.get('account:nora')?.subtitle).toBe('No version reported');
        expect(rows.get('account:alex')?.subtitle).toBe('Version reports unavailable');
        expect(rows.get('team:design')?.subtitle).toContain('Version reports unavailable');
        expect(rows.get('team:design')?.subtitle).not.toContain('1.0.0');
        await screen.pressByTestIdAsync('document-share-grant-account:maya');
        expect(screen.findByTestId('document-share-version-reports:account:maya')).not.toBeNull();

        await screen.update(<ShareSheet host={SHARE_SHEET_HOST} model={roster} actions={actions} adapter={adapter}
            presentation="full" testID="document-share-editor" />);
        expect(screen.getTextContent()).not.toContain('Last reported');
        expect(screen.getTextContent()).not.toContain('Version reports unavailable');
    });
    it('offers adding suggestions separately from granted access, without implying a selected grant', async () => {
        vi.useFakeTimers();
        const add = vi.fn();
        const candidates: ShareSheetModel = { ...model, directory: { query: '', sections: [{
            kind: 'account', title: 'People', status: 'idle', cursor: null, hasMore: false, loadingMore: false,
            candidates: [{ principal: { ref: { kind: 'account', accountId: 'maya' }, key: 'account:maya',
                displayName: 'Maya', accessibilityLabel: 'Maya' }, addition: { kind: 'allowed' }, operation: { kind: 'idle' } }],
        }] } };
        const screen = await renderScreen(<ShareSheet host={SHARE_SHEET_HOST} model={candidates} actions={{ ...actions, addPrincipal: add }}
            adapter={adapter} presentation="full" testID="document-share-editor" />);
        await startAdding(screen);
        await flushHookEffects({ runOnlyPendingTimers: true });
        await screen.pressByTestIdAsync('document-share-add:account:maya');
        expect(add).toHaveBeenCalledWith({ kind: 'account', accountId: 'maya' });
        expect(screen.findByTestId('document-share-grant-account:maya')).toBeNull();
        expect(screen.findAll(node => typeof node.props.testID === 'string'
            && node.props.testID.includes('option-selected-mark'))).toEqual([]);
    });
    it('empties the search once the person added from it has access', async () => {
        vi.useFakeTimers();
        const maya = { ref: { kind: 'account' as const, accountId: 'maya' }, key: 'account:maya', displayName: 'Maya', accessibilityLabel: 'Maya' };
        const searching: ShareSheetModel = { ...model, grants: [], directory: { query: 'may', sections: [{
            kind: 'account', title: 'People', status: 'idle', cursor: null, hasMore: false, loadingMore: false,
            candidates: [{ principal: maya, addition: { kind: 'allowed' }, operation: { kind: 'idle' } }],
        }] } };
        const setQuery = vi.fn();
        const sheet = (current: ShareSheetModel) => <ShareSheet host={SHARE_SHEET_HOST} model={current} actions={{ ...actions, setQuery }}
            adapter={adapter} presentation="full" testID="document-share-editor" />;
        const screen = await renderScreen(sheet(searching));
        await flushHookEffects({ runOnlyPendingTimers: true });
        await screen.pressByTestIdAsync('document-share-add:account:maya');
        expect(setQuery).not.toHaveBeenCalled();
        await screen.update(sheet({ ...searching, grants: [{ grant: maya.ref, principal: maya,
            level: { kind: 'editable', value: 'view', options: ['view'] }, removal: { kind: 'allowed' }, operation: { kind: 'idle' } }] }));
        expect(setQuery).toHaveBeenCalledExactlyOnceWith('');
    });
    it('announces adapter readiness and responsibility as part of the principal row', () => {
        const roster: ShareSheetModel = { ...model, grants: [{
            grant: { kind: 'account', accountId: 'bob' },
            principal: { ref: { kind: 'account', accountId: 'bob' }, key: 'account:bob', displayName: 'Bob', accessibilityLabel: 'Bob' },
            level: { kind: 'editable', value: 'view', options: ['view'] },
            removal: { kind: 'allowed' }, operation: { kind: 'idle' },
        }] };
        const step = buildShareSheetSelectionStep({ host: SHARE_SHEET_HOST, model: roster, actions,
            adapter: { ...adapter, principalTags: () => ['Encrypted access pending', 'Responsible'] },
            presentation: 'full', onExpand: noop, idPrefix: '' });
        const current = step.sections.find(section => section.id === 'current');
        expect(current?.kind === 'static' ? current.options[0]?.accessibilityLabel : undefined)
            .toBe('Bob, Encrypted access pending, Responsible');
    });
    it('opens a public-link editor through the same roster row for every adapter', async () => {
        const open = vi.fn();
        const screen = await renderScreen(<ShareSheet host={SHARE_SHEET_HOST} model={model} actions={actions}
            adapter={{ ...adapter, publicLink: { stateLabel: 'Off', onOpen: open } }} presentation="full" testID="document-share-editor" />);
        await screen.pressByTestIdAsync('document-share-public-link');
        expect(open).toHaveBeenCalledOnce();
    });
    it('uses the adapter supported levels for both the grant controls and the full help legend', async () => {
        const machineAdapter = { ...adapter, levels: {
            view: { label: 'Use', help: 'Run work' },
            admin: { label: 'Manage', help: 'Share access' },
        } };
        const roster: ShareSheetModel = { ...model, grants: [{
            grant: { kind: 'account', accountId: 'bob' },
            principal: { ref: { kind: 'account', accountId: 'bob' }, key: 'account:bob', displayName: 'Bob', accessibilityLabel: 'Bob' },
            level: { kind: 'editable', value: 'view', options: ['view', 'edit', 'admin'] },
            removal: { kind: 'allowed' }, operation: { kind: 'idle' },
        }] };
        const screen = await renderScreen(<ShareSheet host={SHARE_SHEET_HOST} model={roster} actions={actions}
            adapter={machineAdapter} presentation="full" testID="machine-share-editor" />);
        expect(screen.findByTestId('machine-share-editor:document-share-help')).not.toBeNull();
        await screen.pressByTestIdAsync('machine-share-editor:document-share-grant-account:bob');
        expect(screen.findByTestId('machine-share-editor:document-share-level:account:bob:view')).not.toBeNull();
        expect(screen.findByTestId('machine-share-editor:document-share-level:account:bob:admin')).not.toBeNull();
        expect(screen.findByTestId('machine-share-editor:document-share-level:account:bob:edit')).toBeNull();
    });
    it('says what each offered level allows where a recipient’s level is chosen, with the meanings behind the head (a Review’s Edit decides findings)', async () => {
        const review = createDocumentShareAdapter({ artifactId: 'review-1', kind: REVIEW_ARTIFACT_KIND_V1,
            grants: [], loading: false, readOnly: false, retryContent: noop });
        const roster: ShareSheetModel = { ...model, grants: [{
            grant: { kind: 'team', teamId: 'qa' },
            principal: { ref: { kind: 'team', teamId: 'qa' }, key: 'team:qa', displayName: 'Reviews QA', accessibilityLabel: 'Reviews QA' },
            level: { kind: 'editable', value: 'view', options: ['view', 'edit', 'admin'] },
            removal: { kind: 'allowed' }, operation: { kind: 'idle' },
        }] };
        // The Review sheet's presentation: the head hosts the meanings, so no Details row rests in the list.
        const screen = await renderScreen(<ShareSheet host={SHARE_SHEET_HOST} model={roster} actions={actions}
            adapter={review} presentation="full" testID="document-share-editor" publishHeaderActions={() => {}} />);
        expect(screen.findByTestId('document-share-help')).toBeNull();
        expect(screen.getTextContent()).not.toContain(t('shareSheet.documents.help.reviewEdit'));
        await screen.pressByTestIdAsync('document-share-grant-team:qa');
        const opened = screen.getTextContent();
        for (const help of ['reviewView', 'reviewEdit', 'reviewAdmin'] as const) {
            expect(opened).toContain(t(`shareSheet.documents.help.${help}`));
        }
    });
    const documentShare = (kind: string | null) => createDocumentShareAdapter({ artifactId: 'shared-1', kind,
        grants: [], loading: false, readOnly: false, retryContent: noop });
    const openGrant = async (shareAdapter: ShareSheetAdapter, options: readonly ('view' | 'edit' | 'admin')[]) => {
        const roster: ShareSheetModel = { ...model, grants: [{
            grant: { kind: 'team', teamId: 'qa' },
            principal: { ref: { kind: 'team', teamId: 'qa' }, key: 'team:qa', displayName: 'QA', accessibilityLabel: 'QA' },
            level: { kind: 'editable', value: 'view', options: [...options] },
            removal: { kind: 'allowed' }, operation: { kind: 'idle' },
        }] };
        const screen = await renderScreen(<ShareSheet host={SHARE_SHEET_HOST} model={roster} actions={actions}
            adapter={shareAdapter} presentation="full" testID="kind-share" />);
        await screen.pressByTestIdAsync(`kind-share:${shareAdapter.namespace}-grant-team:qa`);
        return screen;
    };
    it.each([
        ['document', () => documentShare(null), ['view', 'edit', 'admin'], () => [t('shareSheet.documents.help.documentUse'),
            t('shareSheet.documents.help.editForEveryone'), t('shareSheet.documents.help.adminOwnerShares')]],
        ['task', () => createTaskShareAdapter({ disclosure: null, encrypted: false, readiness: new Map(), loading: false, readOnly: false, retryContent: noop }),
            ['view', 'edit'], () => [t('shareSheet.tasks.help.view'), t('shareSheet.tasks.help.edit')]],
    ] as const)('says what each level of a %s share allows in the open recipient row', async (_kind, createAdapter, options, meanings) => {
        const shown = (await openGrant(createAdapter(), options)).getTextContent();
        for (const meaning of meanings()) expect(shown).toContain(` — ${meaning}`);
    });
    it('says nothing for levels that do not do what they would say: a saved widget’s, and a Bot template’s edit and admin', async () => {
        const widget = await openGrant(documentShare(WIDGET_DEFINITION_ARTIFACT_KIND_V1), ['view', 'edit', 'admin']);
        expect(widget.findByTestId('kind-share:document-share-level:team:qa:edit')).not.toBeNull();
        expect(widget.getTextContent()).not.toContain(' — ');
        const template = await openGrant(documentShare('bot_template.v1'), ['view', 'edit', 'admin']);
        expect(template.findByTestId('kind-share:document-share-level:team:qa:admin')).not.toBeNull();
        const shown = template.getTextContent();
        expect(shown).toContain(` — ${t('shareSheet.documents.help.documentUse')}`);
        expect(shown).not.toContain(t('shareSheet.documents.help.editForEveryone'));
        expect(shown).not.toContain(t('shareSheet.documents.help.adminOwnerShares'));
    });
    it('never tells a deployment guest’s manager that the guest could change the deployment or its sharing', async () => {
        const link = await openGrant(documentShare(DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1), ['view', 'edit', 'admin']);
        expect(link.findByTestId('kind-share:document-share-level:team:qa:edit')).toBeNull();
        expect(link.findByTestId('kind-share:document-share-level:team:qa:admin')).toBeNull();
        const shown = link.getTextContent();
        expect(shown).not.toContain(t('shareSheet.documents.help.editForEveryone'));
        expect(shown).not.toContain(t('shareSheet.documents.help.adminOwnerShares'));
        expect(shown).not.toContain(' — ');
    });
    it('puts Remove on a recipient row when the sheet has only one level, without opening the row first', async () => {
        const requestRemove = vi.fn();
        const oneLevel = { ...adapter, levels: { view: { label: 'Give them the value' } }, showsLevelLock: () => true };
        const roster: ShareSheetModel = { ...model, grants: [{
            grant: { kind: 'account', accountId: 'bob' },
            principal: { ref: { kind: 'account', accountId: 'bob' }, key: 'account:bob', displayName: 'Bob', accessibilityLabel: 'Bob' },
            level: { kind: 'locked', value: 'view', reason: { code: 'one_level', message: 'One level' } },
            removal: { kind: 'allowed' }, operation: { kind: 'idle' },
        }] };
        const screen = await renderScreen(<ShareSheet host={SHARE_SHEET_HOST} model={roster} actions={{ ...actions, requestRemove }}
            adapter={oneLevel} presentation="inline" testID="secret-share" />);
        // The level is the same for everyone, so the row's one control is Remove, visible at rest.
        expect(screen.findByTestId('secret-share:document-share-level:account:bob')).toBeNull();
        await screen.pressByTestIdAsync('secret-share:document-share-remove:account:bob');
        expect(requestRemove).toHaveBeenCalledWith({ kind: 'account', accountId: 'bob' }, 'account:bob');
    });
    it('offers Retry on a failed row at rest, in place of its level, with the reason in the error tone', async () => {
        const reason = 'That did not go through. Nothing was changed.';
        const failedRoster: ShareSheetModel = { ...model, grants: [{
            grant: { kind: 'account', accountId: 'bob' },
            principal: { ref: { kind: 'account', accountId: 'bob' }, key: 'account:bob', displayName: 'Bob', accessibilityLabel: 'Bob' },
            level: { kind: 'locked', value: 'view', reason: { code: 'held', message: 'Held' } },
            removal: { kind: 'allowed' }, operation: { kind: 'error', error: { code: 'offer_failed', message: reason, retryable: true } },
        }] };
        const oneLevel = { ...adapter, levels: { view: { label: 'Give them the value' } } };
        // Both trailing slots: a row with a level, and a one-level sheet's row whose control is Remove.
        for (const rowAdapter of [adapter, oneLevel]) {
            const retryMutation = vi.fn();
            const screen = await renderScreen(<ShareSheet host={SHARE_SHEET_HOST} model={failedRoster} actions={{ ...actions, retryMutation }}
                adapter={rowAdapter} presentation="full" testID="share" />);
            const retries = () => screen.findAll(node => node.props?.testID === 'share:document-share-retry:account:bob').length;
            // At rest, without opening the row: the failure is not shown as a held level, and its reason reads as an error.
            expect(screen.findByTestId('share:document-share-level:account:bob')).toBeNull();
            expect(screen.findByTestId('share:document-share-remove:account:bob')).toBeNull();
            expect(screen.findAll(node => node.props?.tone === 'destructive' && node.props.children === reason)).not.toHaveLength(0);
            const atRest = retries();
            expect(atRest).toBeGreaterThan(0);
            await screen.pressByTestIdAsync('share:document-share-retry:account:bob');
            expect(retryMutation).toHaveBeenCalledWith({ kind: 'account', accountId: 'bob' }, 'account:bob');
            if (rowAdapter === adapter) {
                // Opening the row does not offer the same Retry a second time.
                await screen.pressByTestIdAsync('share:document-share-grant-account:bob');
                expect(retries()).toBe(atRest);
            }
            await screen.unmount();
        }
    });
    it('keeps the level explanation outside the selectable roster and offers a direct completion action', async () => {
        const close = vi.fn();
        const sendCopy = vi.fn();
        const screen = await renderScreen(<ShareSheet host={SHARE_SHEET_HOST} model={model} actions={actions}
            adapter={{ ...adapter, sendCopy }} presentation="full" onRequestClose={close} testID="document-share-editor" />);

        expect(screen.findByTestId('document-share-help')).not.toBeNull();
        expect(screen.findAll(node => typeof node.props.testID === 'string'
            && node.props.testID.includes(':option:level-help:'))).toEqual([]);
        expect(screen.findByTestId('document-share-editor:list:document-share:option:send-copy')).toBeNull();
        await screen.pressByTestIdAsync('document-share-send-copy');
        expect(sendCopy).toHaveBeenCalledOnce();
        await screen.pressByTestIdAsync('document-share-done');
        expect(close).toHaveBeenCalledOnce();
    });

    it('keeps a suggestion heading out until its first load resolves, so opening the sheet moves nothing twice', async () => {
        vi.useFakeTimers();
        const heading = t('shareSheet.suggestions', { kind: 'People' });
        const loading: ShareSheetModel = { ...model, directory: { query: '', sections: [{
            kind: 'account', title: 'People', status: 'loading', cursor: null, hasMore: false, loadingMore: false, candidates: [],
        }] } };
        const screen = await renderScreen(<ShareSheet host={SHARE_SHEET_HOST} model={loading} actions={actions}
            adapter={adapter} presentation="inline" testID="document-share-editor" />);
        await startAdding(screen);
        await flushHookEffects({ advanceTimersMs: 1 });
        expect(screen.getTextContent()).not.toContain(heading);
        await screen.update(<ShareSheet host={SHARE_SHEET_HOST} model={{ ...loading, revision: 1, directory: { query: '', sections: [{
            ...loading.directory.sections[0]!, status: 'idle',
            candidates: [{ principal: { ref: { kind: 'account', accountId: 'maya' }, key: 'account:maya',
                displayName: 'Maya', accessibilityLabel: 'Maya' }, addition: { kind: 'allowed' }, operation: { kind: 'idle' } }],
        }] } }} actions={actions} adapter={adapter} presentation="inline" testID="document-share-editor" />);
        await flushHookEffects({ runOnlyPendingTimers: true });
        expect(screen.getTextContent()).toContain(heading);
    });

    it('lists directory suggestions only once someone starts adding, keeping every directory one Browse away before that', async () => {
        vi.useFakeTimers();
        const person = (id: string) => ({ principal: { ref: { kind: 'account' as const, accountId: id }, key: `account:${id}`,
            displayName: id, accessibilityLabel: id }, addition: { kind: 'allowed' as const }, operation: { kind: 'idle' as const } });
        const team = { principal: { ref: { kind: 'team' as const, teamId: 'design' }, key: 'team:design',
            displayName: 'Design', accessibilityLabel: 'Design' }, addition: { kind: 'allowed' as const }, operation: { kind: 'idle' as const } };
        const directory = (query: string): ShareSheetModel => ({ ...model, directory: { query, sections: [
            { kind: 'account', title: 'People', status: 'idle', cursor: null, hasMore: false, loadingMore: false, candidates: [person('grace'), person('nora')] },
            { kind: 'team', title: 'Teams', status: 'idle', cursor: null, hasMore: false, loadingMore: false, candidates: [team] },
        ] } });
        const screen = await renderScreen(<ShareSheet host={SHARE_SHEET_HOST} model={directory('')} actions={actions}
            adapter={adapter} presentation="inline" testID="document-share-editor" />);
        await flushHookEffects({ runOnlyPendingTimers: true });
        // At rest the sheet is the roster: no suggestion rows, but each directory stays browsable.
        expect(screen.findByTestId('document-share-candidate-account:grace')).toBeNull();
        expect(screen.findByTestId('document-share-candidate-team:design')).toBeNull();
        expect(screen.getTextContent()).not.toContain(t('shareSheet.suggestions', { kind: 'People' }));
        expect(screen.findByTestId('document-share-browse:account')).not.toBeNull();
        expect(screen.findByTestId('document-share-browse:team')).not.toBeNull();

        await startAdding(screen);
        await flushHookEffects({ runOnlyPendingTimers: true });
        expect(screen.findByTestId('document-share-candidate-account:grace')).not.toBeNull();
        expect(screen.findByTestId('document-share-candidate-team:design')).not.toBeNull();
        // Every person is already listed, so People needs no Browse entry while suggestions show.
        expect(screen.findByTestId('document-share-browse:account')).toBeNull();
        expect(screen.findByTestId('document-share-browse:team')).not.toBeNull();
    });

    it('leads with the matches while a query is typed, then who already has access', () => {
        const typed = (query: string): ShareSheetModel => ({ ...model, directory: { query, sections: [{
            kind: 'account', title: 'People', status: 'idle', cursor: null, hasMore: false, loadingMore: false, candidates: [] }] } });
        const sectionIds = (value: ShareSheetModel) => buildShareSheetSelectionStep({ host: SHARE_SHEET_HOST, model: value, actions,
            adapter: { ...adapter, sections: () => ({ afterAccess: [{ kind: 'static', id: 'answerers', options: [] }],
                trailing: [{ kind: 'static', id: 'agent-results', options: [] }] }) },
            presentation: 'inline', onExpand: noop, idPrefix: '', revealSuggestions: true }).sections.map(section => section.id);
        const atRest = sectionIds(typed(''));
        expect(atRest.indexOf('current')).toBeLessThan(atRest.indexOf('directory:account'));
        const searching = sectionIds(typed('ma'));
        expect(searching.indexOf('directory:account')).toBeLessThan(searching.indexOf('current'));
        expect(searching.indexOf('agent-results')).toBeLessThan(searching.indexOf('current'));
        expect(searching.indexOf('current')).toBeLessThan(searching.indexOf('answerers'));
    });
    it('keeps a searched people directory one Browse away while a query is typed and after it is cleared', () => {
        // The people directory is a server search: a typed query that matches no one leaves no further page
        // for that query, but everyone else is still there to browse (OPUS5-B: Browse all people vanished).
        const searched = (query: string): ShareSheetModel => ({ ...model, directory: { query, sections: [{
            kind: 'account', title: 'People', status: 'idle', cursor: null, hasMore: false, loadingMore: false, candidates: [],
            resolveCandidates: async () => [] }] } });
        const optionIds = (value: ShareSheetModel) => buildShareSheetSelectionStep({ host: SHARE_SHEET_HOST, model: value, actions, adapter, presentation: 'full',
            onExpand: noop, idPrefix: '', revealSuggestions: true }).sections.flatMap(section => section.kind === 'static'
            ? section.options.map(option => option.id) : []);
        expect(optionIds(searched('qa-th'))).toContain('browse:account');
        expect(optionIds(searched(''))).toContain('browse:account');
    });
    it('says who the people directory lists and where to connect with someone when it has no one to offer', () => {
        const people = (partial: Partial<ShareSheetModel['directory']['sections'][number]>, query = ''): ShareSheetModel => ({ ...model,
            directory: { query, sections: [{ kind: 'account', title: 'People', status: 'idle', cursor: null, hasMore: false,
                loadingMore: false, candidates: [], ...partial }] } });
        const sectionIds = (value: ShareSheetModel) => buildShareSheetSelectionStep({ host: SHARE_SHEET_HOST, model: value, actions, adapter, presentation: 'full',
            onExpand: noop, idPrefix: '', directoryKind: 'account' }).sections.map(section => section.id);
        expect(sectionIds(people({}))).toContain('directory-empty');
        // Still loading, another page to come, a typed search and a directory with someone in it are not this state.
        expect(sectionIds(people({ status: 'loading' }))).not.toContain('directory-empty');
        expect(sectionIds(people({ hasMore: true }))).not.toContain('directory-empty');
        expect(sectionIds(people({}, 'ma'))).not.toContain('directory-empty');
        expect(sectionIds(people({ candidates: [{ principal: { ref: { kind: 'account', accountId: 'maya' }, key: 'account:maya',
            displayName: 'Maya', accessibilityLabel: 'Maya' }, addition: { kind: 'allowed' }, operation: { kind: 'idle' } }] })))
            .not.toContain('directory-empty');
    });
    it('names why a candidate cannot be added instead of offering Add, and explains it on press', async () => {
        vi.useFakeTimers();
        const explain = vi.fn();
        const add = vi.fn();
        const reason = { code: 'team_external_sharing_disabled', message: 'Grace is outside Product Reliability, which doesn’t share outside the Team.' };
        const refused: ShareSheetModel = { ...model, directory: { query: 'gr', sections: [{
            kind: 'account', title: 'People', status: 'idle', cursor: null, hasMore: false, loadingMore: false,
            candidates: [{ principal: { ref: { kind: 'account', accountId: 'grace' }, key: 'account:grace',
                displayName: 'Grace', accessibilityLabel: 'Grace' }, addition: { kind: 'blocked', reason }, operation: { kind: 'idle' } }],
        }] } };
        const screen = await renderScreen(<ShareSheet host={SHARE_SHEET_HOST} model={refused} actions={{ ...actions, explain, addPrincipal: add }}
            adapter={adapter} presentation="inline" testID="document-share-editor" />);
        await flushHookEffects({ runOnlyPendingTimers: true });
        expect(screen.findByTestId('document-share-candidate-account:grace')).not.toBeNull();
        expect(screen.findByTestId('document-share-add:account:grace')).toBeNull();
        expect(screen.getTextContent()).toContain(t('shareSheet.cantAdd'));
        await screen.pressByTestIdAsync('document-share-candidate-account:grace');
        expect(explain).toHaveBeenCalledWith(reason);
        expect(add).not.toHaveBeenCalled();
    });

    it('lists matching suggestions for a typed query without a focus event (a restored search)', async () => {
        vi.useFakeTimers();
        const typed: ShareSheetModel = { ...model, directory: { query: 'gr', sections: [{
            kind: 'account', title: 'People', status: 'idle', cursor: null, hasMore: false, loadingMore: false,
            candidates: [{ principal: { ref: { kind: 'account', accountId: 'grace' }, key: 'account:grace',
                displayName: 'Grace', accessibilityLabel: 'Grace' }, addition: { kind: 'allowed' }, operation: { kind: 'idle' } }],
        }] } };
        const screen = await renderScreen(<ShareSheet host={SHARE_SHEET_HOST} model={typed} actions={actions}
            adapter={adapter} presentation="inline" testID="document-share-editor" />);
        await flushHookEffects({ runOnlyPendingTimers: true });
        expect(screen.findByTestId('document-share-candidate-account:grace')).not.toBeNull();
    });

    it('hides empty Team and Team-group browse actions and keeps a directory with another page reachable', async () => {
        const directories = ['team', 'group'] as const;
        const loadingModel: ShareSheetModel = { ...model, directory: { query: '', sections: directories.map(kind => ({
            kind, title: kind === 'team' ? 'Teams' : 'Groups', candidates: [], status: 'loading',
            cursor: null, hasMore: false, loadingMore: false,
        })) } };
        const screen = await renderScreen(<ShareSheet host={SHARE_SHEET_HOST} model={loadingModel} actions={actions}
            adapter={adapter} presentation="full" testID="document-share-editor" />);
        await flushHookEffects();
        for (const kind of directories) expect(screen.findByTestId(`document-share-browse:${kind}`)).toBeNull();
        await screen.update(<ShareSheet host={SHARE_SHEET_HOST} model={{ ...loadingModel, revision: 1, directory: { query: '',
            sections: loadingModel.directory.sections.map(source => ({ ...source, status: 'idle' })) } }}
            actions={actions} adapter={adapter} presentation="full" testID="document-share-editor" />);
        await flushHookEffects();
        for (const kind of directories) expect(screen.findByTestId(`document-share-browse:${kind}`)).toBeNull();
        await screen.update(<ShareSheet host={SHARE_SHEET_HOST} model={{ ...loadingModel, revision: 2, directory: { query: '',
            sections: loadingModel.directory.sections.map(source => ({ ...source, status: 'idle', hasMore: source.kind === 'team' })) } }}
            actions={actions} adapter={adapter} presentation="full" testID="document-share-editor" />);
        await flushHookEffects();
        expect(screen.findByTestId('document-share-browse:team')).not.toBeNull();
        expect(screen.findByTestId('document-share-browse:group')).toBeNull();
    });

    it('says who a typed search can reach and leads to connecting when no one matches', async () => {
        const searched = (query: string): ShareSheetModel => ({ ...model, directory: { query, sections: [{
            kind: 'account', title: 'People', status: 'idle', cursor: null, hasMore: false, loadingMore: false, candidates: [],
            resolveCandidates: async () => [] }] } });
        const resolvePeople = async (query: string) => {
            const section = buildShareSheetSelectionStep({ host: SHARE_SHEET_HOST, model: searched(query), actions, adapter, presentation: 'compact',
                onExpand: noop, idPrefix: '', revealSuggestions: true }).sections.find(entry => entry.id === 'directory:account');
            if (section?.kind !== 'dynamic') throw new Error('people suggestions missing');
            return (await section.resolve(query, new AbortController().signal)).options;
        };
        // Before anything is typed an empty suggestion list stays quiet (the Browse step explains the directory).
        expect(await resolvePeople('')).toEqual([]);
        const [empty, ...rest] = await resolvePeople('zed');
        expect(rest).toEqual([]);
        expect(empty?.label).toBe(t('shareSheet.noMatchingPeople', { query: 'zed' }));
        const screen = await renderScreen(<>{empty?.content}</>);
        expect(screen.getTextContent()).toContain(t('shareSheet.noMatchingPeople', { query: 'zed' }));
        await screen.pressByTestIdAsync('document-share-search-empty-find-friends');
        expect(routerPush).toHaveBeenCalledWith('/friends');
    });
    it('does not claim that no one matches when the people search could not run', async () => {
        const lost: ShareSheetModel = { ...model, directory: { query: 'zed', sections: [{
            kind: 'account', title: 'People', status: 'error', error: { code: 'server_unreachable', message: 'Offline', retryable: true },
            cursor: null, hasMore: false, loadingMore: false, candidates: [],
            resolveCandidates: async (_query, _signal, reportIncomplete) => { reportIncomplete?.(); return []; } }] } };
        const section = buildShareSheetSelectionStep({ host: SHARE_SHEET_HOST, model: lost, actions, adapter, presentation: 'compact',
            onExpand: noop, idPrefix: '', revealSuggestions: true }).sections.find(entry => entry.id === 'directory:account');
        if (section?.kind !== 'dynamic') throw new Error('people suggestions missing');
        expect(await section.resolve('zed', new AbortController().signal)).toEqual({ options: [], emptyHint: t('shareSheet.searchIncomplete') });
    });
    it('does not ask to connect first when the search only finds someone who already has access', async () => {
        const bob = { ref: { kind: 'account', accountId: 'bob' }, key: 'account:bob', displayName: 'Bob', accessibilityLabel: 'Bob' } as const;
        const added: ShareSheetModel = { ...model, grants: [{
            grant: { kind: 'account', accountId: 'bob' }, principal: bob,
            level: { kind: 'editable', value: 'view', options: ['view'] }, removal: { kind: 'allowed' }, operation: { kind: 'idle' },
        }], directory: { query: 'Bob', sections: [{
            kind: 'account', title: 'People', status: 'idle', cursor: null, hasMore: false, loadingMore: false, candidates: [],
            resolveCandidates: async () => [{ principal: bob, addition: { kind: 'allowed' }, operation: { kind: 'idle' } }] }] } };
        const section = buildShareSheetSelectionStep({ host: SHARE_SHEET_HOST, model: added, actions, adapter, presentation: 'compact',
            onExpand: noop, idPrefix: '', revealSuggestions: true }).sections.find(entry => entry.id === 'directory:account');
        if (section?.kind !== 'dynamic') throw new Error('people suggestions missing');
        const options = (await section.resolve('Bob', new AbortController().signal)).options;
        expect(options.map(option => option.label)).not.toContain(t('shareSheet.noMatchingPeople', { query: 'Bob' }));
    });
    it('does not ask to connect first when the typed name is a Team that is already on the sheet', async () => {
        const payments = { ref: { kind: 'team', teamId: 'payments' }, key: 'team:payments', displayName: 'Payments', accessibilityLabel: 'Payments' } as const;
        const shared: ShareSheetModel = { ...model, grants: [{
            grant: { kind: 'team', teamId: 'payments' }, principal: payments,
            level: { kind: 'editable', value: 'view', options: ['view'] }, removal: { kind: 'allowed' }, operation: { kind: 'idle' },
        }], directory: { query: 'paym', sections: [{
            kind: 'account', title: 'People', status: 'idle', cursor: null, hasMore: false, loadingMore: false, candidates: [],
            resolveCandidates: async () => [] }] } };
        const section = buildShareSheetSelectionStep({ host: SHARE_SHEET_HOST, model: shared, actions, adapter, presentation: 'compact',
            onExpand: noop, idPrefix: '', revealSuggestions: true }).sections.find(entry => entry.id === 'directory:account');
        if (section?.kind !== 'dynamic') throw new Error('people suggestions missing');
        expect((await section.resolve('paym', new AbortController().signal)).options).toEqual([]);
        expect((await section.resolve('zed', new AbortController().signal)).options.map(option => option.label))
            .toEqual([t('shareSheet.noMatchingPeople', { query: 'zed' })]);
    });
    it('opens and closes the Details disclosure in place with the turning caret rows use elsewhere', async () => {
        const screen = await renderScreen(<ShareSheet host={SHARE_SHEET_HOST} model={model} actions={actions}
            adapter={adapter} presentation="full" testID="document-share-editor" />);
        const caret = () => screen.findAllByType(DisclosureCaret).map(node => node.props.expanded as boolean);
        expect(caret()).toEqual([false]);
        expect(screen.findByTestId('document-share-help-content')).toBeNull();
        await screen.pressByTestIdAsync('document-share-help');
        expect(caret()).toEqual([true]);
        expect(screen.findByTestId('document-share-help-content')).not.toBeNull();
        await screen.pressByTestIdAsync('document-share-help');
        expect(caret()).toEqual([false]);
        expect(screen.findByTestId('document-share-help-content')).toBeNull();
    });

    it('opens a public link that expands in place as a disclosure, with the turning caret and no navigation chevron (DESIGN-ACCEPT-144 #4)', async () => {
        const screen = await renderScreen(<ShareSheet host={SHARE_SHEET_HOST} model={model} actions={actions}
            adapter={{ ...adapter, publicLink: { stateLabel: 'Off', renderContent: () => null } }}
            presentation="full" testID="document-share-editor" />);
        const publicCaret = () => screen.findAllByType(DisclosureCaret).map(node => node.props.expanded as boolean);
        // Every caret drawn is a disclosure's own (Details and the public link): the state draws no navigation chevron.
        const carets = () => screen.findAll(node => node.props?.name === 'caret-right');
        expect(publicCaret()).toEqual([false, false]);
        expect(carets()).toHaveLength(screen.findAllByType(DisclosureCaret).length);
        await screen.pressByTestIdAsync('document-share-public-link');
        expect(publicCaret()).toEqual([true, false]);
        await screen.pressByTestIdAsync('document-share-public-link');
        expect(publicCaret()).toEqual([false, false]);
    });

    describe('People composition (the two-tab sheet)', () => {
        const viewer = presentSharePrincipal({ ref: { kind: 'account', accountId: 'me' }, viewerAccountId: 'me',
            profile: { id: 'me', name: 'Mika Tanaka', username: 'mika' } as never });
        const ari = presentSharePrincipal({ ref: { kind: 'account', accountId: 'ari' }, name: 'Ari Novak' });
        const team = presentSharePrincipal({ ref: { kind: 'team', teamId: 'acme' }, name: 'Acme Design' });
        const peopleAdapter = { ...adapter, publicLink: { stateLabel: 'Off', placement: 'tab' as const, renderContent: () => null },
            linkPath: '/artifacts/wf-1' };
        const directory = (resolve: (query: string) => readonly typeof ari[]) => ({ query: '', sections: [{
            kind: 'account' as const, title: 'People', status: 'idle' as const, candidates: [], cursor: null, hasMore: true, loadingMore: false,
            resolveCandidates: async (query: string) => resolve(query).map(principal => ({ principal,
                addition: { kind: 'allowed' as const }, operation: { kind: 'idle' as const } })),
        }, { kind: 'team' as const, title: 'Teams', status: 'idle' as const, candidates: [{ principal: team,
            addition: { kind: 'allowed' as const }, operation: { kind: 'idle' as const } }], cursor: null, hasMore: false, loadingMore: false }] });
        const peopleModel: ShareSheetModel = { ...model, owner: { principal: viewer }, directory: directory(() => [ari]) };

        it('scrolls the access summary with the People roster and keeps it out of the guest Link tab', async () => {
            const screen = await renderScreen(<ShareSheet host={SHARE_SHEET_HOST} model={peopleModel} actions={actions}
                adapter={{ ...peopleAdapter, summary: [{ icon: 'users', text: 'Only you can open it.' }] }}
                onRequestClose={noop} presentation="full" testID="document-share-editor" />);
            const rosterFooter = screen.findByTestId('document-share-editor:list:bodyFooter');
            expect(rosterFooter).not.toBeNull();
            expect(rosterFooter?.findAll(node => node.props?.testID === 'document-share-summary').length ?? 0).toBeGreaterThan(0);
            expect(screen.getTextContent()).toContain(t('shareSheet.footnote'));
            await screen.pressByTestIdAsync('document-share-public-link');
            // A link keeps what it was made with, so the note about People doesn't stand under it.
            expect(screen.getTextContent()).not.toContain(t('shareSheet.footnote'));
            expect(screen.findByTestId('document-share-pane:link')).not.toBeNull();
            expect(screen.findByTestId('document-share-pane:link')?.findAll(node => node.props?.testID === 'document-share-summary')).toEqual([]);
        });

        it('opens on the add field and its Invite, the roster with no heading, the viewer marked you, and no Browse rows', async () => {
            const screen = await renderScreen(<ShareSheet host={SHARE_SHEET_HOST} model={peopleModel} actions={actions}
                adapter={peopleAdapter} onRequestClose={() => {}} presentation="full" testID="document-share-editor" />);
            expect(screen.findByTestId('document-share-invite')).not.toBeNull();
            const text = screen.getTextContent();
            expect(text).not.toContain(t('shareSheet.whoHasAccess'));
            expect(text).not.toContain(t('shareSheet.browsePeople'));
            expect(text).not.toContain(t('shareSheet.browseTeams'));
            const owner = screen.find(node => node.props?.titleQualifier === t('homeGovernance.person.you'));
            expect(owner.props.title).toBe('Mika Tanaka');
            expect(owner.props.subtitle).toBe('@mika');
        });

        it('invites the person the field names through the people directory, then clears the field once they have access', async () => {
            const added: unknown[] = [];
            const queries: string[] = [];
            const sheet = (grants: ShareSheetModel['grants']) => <ShareSheet host={SHARE_SHEET_HOST}
                model={{ ...peopleModel, grants, directory: { ...directory(() => [ari]), query: 'ari' } }}
                actions={{ ...actions, addPrincipal: ref => { added.push(ref); }, setQuery: query => { queries.push(query); } }}
                adapter={peopleAdapter} onRequestClose={() => {}} presentation="full" testID="document-share-editor" />;
            const screen = await renderScreen(sheet([]));
            await screen.pressByTestIdAsync('document-share-invite');
            await vi.waitFor(() => expect(added).toEqual([{ kind: 'account', accountId: 'ari' }]));
            expect(queries).toEqual([]);
            await screen.update(sheet([{ grant: { kind: 'account', accountId: 'ari' }, principal: ari, level: { kind: 'editable', value: 'view', options: ['view'] },
                removal: { kind: 'allowed' }, operation: { kind: 'idle' } }]));
            expect(queries).toEqual(['']);
        });

        it('adds nobody when the typed words name several people, and the one they name exactly', async () => {
            const samOkafor = presentSharePrincipal({ ref: { kind: 'account', accountId: 'sam-o' }, name: 'Sam Okafor' });
            const samuel = presentSharePrincipal({ ref: { kind: 'account', accountId: 'sam-l' }, name: 'Samuel Lind' });
            const added: unknown[] = [];
            const queries: string[] = [];
            const invite = async (query: string) => {
                const screen = await renderScreen(<ShareSheet host={SHARE_SHEET_HOST}
                    model={{ ...peopleModel, directory: { ...directory(() => [samuel, samOkafor]), query } }}
                    actions={{ ...actions, addPrincipal: ref => { added.push(ref); }, setQuery: next => { queries.push(next); } }}
                    adapter={peopleAdapter} onRequestClose={() => {}} presentation="full" testID="document-share-editor" />);
                await screen.pressByTestIdAsync('document-share-invite');
                await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
                await screen.unmount();
            };
            await invite('sam');
            expect(added).toEqual([]);
            expect(queries).toEqual([]);
            await invite('sam okafor');
            expect(added).toEqual([{ kind: 'account', accountId: 'sam-o' }]);
        });

        it('keeps an existing exact grant and offers the longer name as a suggestion', async () => {
            const longer = presentSharePrincipal({ ref: { kind: 'account', accountId: 'ari-long' }, name: 'Ariana Novak' });
            const addPrincipal = vi.fn();
            const sheet = (query: string) => <ShareSheet host={SHARE_SHEET_HOST}
                model={{ ...peopleModel, grants: [{ grant: ari.ref, principal: ari,
                    level: { kind: 'editable', value: 'view', options: ['view'] }, removal: { kind: 'allowed' },
                    operation: { kind: 'idle' } }], directory: { ...directory(() => [longer]), query } }}
                actions={{ ...actions, addPrincipal }}
                adapter={peopleAdapter} presentation="full" testID="document-share-editor" />;
            const screen = await renderScreen(sheet('Ari Novak'));
            await screen.pressByTestIdAsync('document-share-invite');
            await flushHookEffects();
            expect(addPrincipal).not.toHaveBeenCalled();
            expect(screen.findByTestId('document-share-grant-account:ari')).not.toBeNull();
            await vi.waitFor(() => expect(screen.findByTestId('document-share-candidate-account:ari-long')).not.toBeNull());

            await screen.update(sheet('Arian'));
            await screen.pressByTestIdAsync('document-share-invite');
            await vi.waitFor(() => expect(addPrincipal).toHaveBeenCalledExactlyOnceWith(longer.ref));
        });

        it('leaves the choice between two people of one name when one of them already has access', async () => {
            const namesake = presentSharePrincipal({ ref: { kind: 'account', accountId: 'ari-other' }, name: 'Ari Novak' });
            const addPrincipal = vi.fn();
            const screen = await renderScreen(<ShareSheet host={SHARE_SHEET_HOST}
                model={{ ...peopleModel, grants: [{ grant: ari.ref, principal: ari,
                    level: { kind: 'editable', value: 'view', options: ['view'] }, removal: { kind: 'allowed' },
                    operation: { kind: 'idle' } }], directory: { ...directory(() => [namesake]), query: 'Ari Novak' } }}
                actions={{ ...actions, addPrincipal }}
                adapter={peopleAdapter} presentation="full" testID="document-share-editor" />);
            await screen.pressByTestIdAsync('document-share-invite');
            await vi.waitFor(() => expect(screen.findByTestId('document-share-candidate-account:ari-other')).not.toBeNull());
            expect(addPrincipal).not.toHaveBeenCalled();
        });

        it('falls through to the Teams when no person matches, and adds nobody when nothing does', async () => {
            const added: unknown[] = [];
            const render = (query: string) => renderScreen(<ShareSheet host={SHARE_SHEET_HOST}
                model={{ ...peopleModel, directory: { ...directory(() => []), query } }}
                actions={{ ...actions, addPrincipal: ref => { added.push(ref); } }}
                adapter={peopleAdapter} onRequestClose={() => {}} presentation="full" testID="document-share-editor" />);
            const acme = await render('acme');
            await acme.pressByTestIdAsync('document-share-invite');
            await vi.waitFor(() => expect(added).toEqual([{ kind: 'team', teamId: 'acme' }]));
            await acme.unmount();
            const none = await render('nobody');
            await none.pressByTestIdAsync('document-share-invite');
            await flushHookEffects();
            expect(added).toHaveLength(1);
        });

        it('invites the named Team when a Group displays that Team as context', async () => {
            const reviewers = presentSharePrincipal({ ref: { kind: 'group', teamId: 'acme', groupId: 'reviewers' },
                name: 'Release Reviewers', teamName: 'Acme Design' });
            const candidates = directory(() => []);
            const added: unknown[] = [];
            const screen = await renderScreen(<ShareSheet host={SHARE_SHEET_HOST}
                model={{ ...peopleModel, directory: { query: 'Acme Design', sections: [...candidates.sections, {
                    kind: 'group', title: 'Groups', status: 'idle', cursor: null, hasMore: false, loadingMore: false,
                    candidates: [{ principal: reviewers, addition: { kind: 'allowed' }, operation: { kind: 'idle' } }],
                }] } }}
                actions={{ ...actions, addPrincipal: ref => { added.push(ref); } }}
                adapter={peopleAdapter} onRequestClose={noop} presentation="full" testID="document-share-editor" />);

            await screen.pressByTestIdAsync('document-share-invite');

            await vi.waitFor(() => expect(added).toEqual([{ kind: 'team', teamId: 'acme' }]));
        });

        it('keeps a typed Group and its refusal in view when Invite could not share with it', async () => {
            const reviewers = presentSharePrincipal({ ref: { kind: 'group', teamId: 'acme', groupId: 'reviewers' }, name: 'Release Reviewers' });
            function Sheet() {
                const [query, setQuery] = React.useState('release reviewers');
                const [refused, setRefused] = React.useState(false);
                return <ShareSheet host={SHARE_SHEET_HOST} model={{ ...peopleModel, revision: refused ? 1 : 0, directory: { query, sections: [{
                    kind: 'group', title: 'Groups', status: 'idle', cursor: null, hasMore: false, loadingMore: false,
                    candidates: [{ principal: reviewers, addition: { kind: 'allowed' }, operation: refused
                        ? { kind: 'error', error: { code: 'artifact_access_failed', message: 'The Doc was not shared.', retryable: true } } : { kind: 'idle' } }],
                }] } }} actions={{ ...actions, setQuery, addPrincipal: () => setRefused(true) }}
                    adapter={peopleAdapter} onRequestClose={noop} presentation="full" testID="document-share-editor" />;
            }
            const screen = await renderScreen(<Sheet />);
            await screen.pressByTestIdAsync('document-share-invite');
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('The Doc was not shared.'));
            expect(screen.findByTestId(`document-share-candidate-${reviewers.key}`)).not.toBeNull();
        });

        it('hands Copy link and the level meanings to the presenting head, not the footer or a resting row', async () => {
            let head: React.ReactNode = null;
            const desktopHost = { ...SHARE_SHEET_HOST,
                usePresentation() { return { ...SHARE_SHEET_HOST.usePresentation(), phone: false }; } };
            const screen = await renderScreen(<ShareSheet host={desktopHost} model={peopleModel} actions={actions}
                adapter={peopleAdapter} onRequestClose={() => {}} presentation="full" testID="document-share-editor"
                publishHeaderActions={actions => { head = actions; }} />);
            expect(screen.findByTestId('document-share-help')).toBeNull();
            expect(screen.findAll(node => node.props?.testID === 'document-share-copy-link')).toHaveLength(0);
            const headScreen = await renderScreen(<>{head}</>);
            expect(headScreen.findByTestId('document-share-copy-link')).not.toBeNull();
            const menu = headScreen.find(node => Array.isArray(node.props?.actions) && node.props.testID === 'document-share-more');
            expect(menu.props.actions.map((action: { id: string }) => action.id)).toEqual(['access-help']);
            await act(async () => { menu.props.actions[0].onSelect(); });
            expect(screen.findByTestId('document-share-help')).not.toBeNull();
        });

        it("puts the domain's own rare operation in the head's menu, or in the list where there is no head", async () => {
            let head: React.ReactNode = null;
            const onSelect = vi.fn();
            const withMenu = { ...peopleAdapter, headerMenu: [{ id: 'per-person', title: 'Show per person', testID: 'per-person', onSelect }] };
            const hosted = await renderScreen(<ShareSheet host={SHARE_SHEET_HOST} model={peopleModel} actions={actions}
                adapter={withMenu} onRequestClose={noop} presentation="full" testID="document-share-editor"
                publishHeaderActions={actions => { head = actions; }} />);
            expect(hosted.findByTestId('per-person')).toBeNull();
            const headScreen = await renderScreen(<>{head}</>);
            const menu = headScreen.find(node => Array.isArray(node.props?.actions) && node.props.testID === 'document-share-more');
            await act(async () => { menu.props.actions.find((action: { id: string }) => action.id === 'per-person').onSelect(); });
            expect(onSelect).toHaveBeenCalledTimes(1);
            const plain = await renderScreen(<ShareSheet host={SHARE_SHEET_HOST} model={peopleModel} actions={actions}
                adapter={withMenu} onRequestClose={noop} presentation="full" testID="document-share-editor" />);
            await plain.pressByTestIdAsync('per-person');
            expect(onSelect).toHaveBeenCalledTimes(2);
        });

        it('keeps the signed-in Copy link in the phone menu alongside the guest Link tab', async () => {
            let head: React.ReactNode = null;
            const writeClipboard = vi.fn(async (_value: string) => true);
            const phoneHost = {
                ...SHARE_SHEET_HOST,
                usePresentation() { return { ...SHARE_SHEET_HOST.usePresentation(), phone: true, writeClipboard }; },
            };
            const screen = await renderScreen(<ShareSheet host={phoneHost} model={peopleModel} actions={actions}
                adapter={peopleAdapter} onRequestClose={noop} presentation="full" testID="document-share-editor"
                publishHeaderActions={actions => { head = actions; }} />);
            const headScreen = await renderScreen(<>{head}</>);
            expect(headScreen.findByTestId('document-share-copy-link')).toBeNull();
            const menu = headScreen.find(node => Array.isArray(node.props?.actions) && node.props.testID === 'document-share-more');
            const copyLink = menu.props.actions.find((action: { id: string }) => action.id === 'copy-link');
            await act(async () => { copyLink.onSelect(); });
            expect(writeClipboard).toHaveBeenCalledWith(`${phoneHost.applicationBaseUrl()}/artifacts/wf-1`);
            await screen.pressByTestIdAsync('document-share-public-link');
            expect(screen.findByTestId('document-share-pane:link')).not.toBeNull();
        });

        it.each([
            { runtime: 'phone with an announced App', os: 'ios', origin: undefined, desktop: false, home: 'https://other.example.test:9499',
                webappUrl: 'https://other.example.test:9501', expected: 'https://other.example.test:9501/artifacts/wf-1?server=https%3A%2F%2Fother.example.test%3A9499' },
            { runtime: 'packaged desktop with an announced App', os: 'web', origin: 'tauri://localhost', desktop: true, home: 'https://other.example.test:9499',
                webappUrl: 'https://other.example.test:9501', expected: 'https://other.example.test:9501/artifacts/wf-1?server=https%3A%2F%2Fother.example.test%3A9499' },
            { runtime: 'hosted alpha', os: 'ios', origin: undefined, desktop: false, home: 'https://api-alpha.happier.dev',
                webappUrl: 'https://other.example.test', expected: 'https://alpha.happier.dev/artifacts/wf-1?server=https%3A%2F%2Fapi-alpha.happier.dev' },
            { runtime: 'alpha phone', os: 'ios', origin: undefined, desktop: false, home: 'https://other.example.test',
                expected: 'https://other.example.test/artifacts/wf-1?server=https%3A%2F%2Fother.example.test' },
            { runtime: 'packaged desktop (custom scheme)', os: 'web', origin: 'tauri://localhost', desktop: true, home: 'https://other.example.test',
                expected: 'https://other.example.test/artifacts/wf-1?server=https%3A%2F%2Fother.example.test' },
            { runtime: 'packaged desktop (HTTP)', os: 'web', origin: 'http://tauri.localhost', desktop: true, home: 'https://other.example.test',
                expected: 'https://other.example.test/artifacts/wf-1?server=https%3A%2F%2Fother.example.test' },
            { runtime: 'private Home', os: 'ios', origin: undefined, desktop: false, home: 'http://127.0.0.1:3100',
                expected: 'http://127.0.0.1:3100/artifacts/wf-1?server=http%3A%2F%2F127.0.0.1%3A3100' },
            { runtime: 'desktop on the Home\'s own computer', os: 'web', origin: 'tauri://localhost', desktop: true, home: 'http://127.0.0.1:3100', shareable: 'https://home.example.test',
                expected: 'https://home.example.test/artifacts/wf-1?server=https%3A%2F%2Fhome.example.test' },
            { runtime: 'ordinary web tab', os: 'web', origin: 'https://web.example.test', desktop: false, home: 'https://other.example.test',
                webappUrl: 'https://other.example.test:9501', expected: 'https://web.example.test/app/artifacts/wf-1' },
        ] as const)('copies the document address from $runtime with a different Home active', async ({ os, origin, desktop, home, expected, ...item }) => {
            const originalPlatform = Platform.OS;
            Platform.OS = os;
            vi.stubEnv('EXPO_PUBLIC_HAPPIER_RELEASE_CHANNEL', 'alpha');
            vi.stubEnv('EXPO_PUBLIC_HAPPY_WEBAPP_URL', '');
            vi.stubEnv('EXPO_BASE_URL', '/app/');
            vi.stubGlobal('location', origin ? { origin } : undefined);
            vi.stubGlobal('isTauri', desktop);
            const profiles = [
                { id: 'active-home', name: 'Active Home', serverUrl: 'https://active.example.test', createdAt: 1, updatedAt: 1, lastUsedAt: 1 },
                { id: 'document-home', name: 'Document Home', serverUrl: home,
                    ...('shareable' in item ? { shareableServerUrl: item.shareable, shareableServerUrlValidatedAgainstServerUrl: home } : {}), createdAt: 1, updatedAt: 1, lastUsedAt: 1 },
            ];
            try {
                await seedPersistedHomeProfilesForTests({ profiles, activeServerId: 'active-home' });
                expect(getActiveServerId()).toBe('active-home');
                if ('webappUrl' in item) {
                    const features = createRootLayoutFeaturesResponse();
                    features.capabilities.server.webappUrl = item.webappUrl;
                    primeServerFeaturesSnapshot({ serverId: 'document-home', snapshot: { status: 'ready', features } });
                }
                const writeClipboard = vi.fn(async (_value: string) => true);
                const host = { ...SHARE_SHEET_HOST,
                    usePresentation() { return { ...SHARE_SHEET_HOST.usePresentation(), phone: false, writeClipboard }; } };
                const screen = await renderScreen(<ShareSheet host={host} model={peopleModel} actions={actions}
                    adapter={peopleAdapter} presentation="full" testID="document-share-editor"
                    resolveLinkPath={path => shareLinks.resolvePublicShareApplicationUrl(path, 'document-home')} />);
                try {
                    await screen.pressByTestIdAsync('document-share-copy-link');
                    expect(writeClipboard).toHaveBeenCalledWith(expected);
                } finally {
                    await screen.unmount();
                }
            } finally {
                Platform.OS = originalPlatform;
                vi.unstubAllEnvs();
                vi.unstubAllGlobals();
                deleteServerFeaturesSnapshot({ serverId: 'document-home' });
                await seedPersistedHomeProfilesForTests({ profiles: [], activeServerId: '' });
            }
        });

        it('copies the live link that lets its reader in, once there is one', async () => {
            let head: React.ReactNode = null;
            const writeClipboard = vi.fn(async (_value: string) => true);
            const host = { ...SHARE_SHEET_HOST,
                usePresentation() { return { ...SHARE_SHEET_HOST.usePresentation(), phone: false, writeClipboard }; } };
            await renderScreen(<ShareSheet host={host} model={peopleModel} actions={actions}
                adapter={{ ...peopleAdapter, linkUrl: 'https://app.example/share/artifact/key' }} onRequestClose={noop} presentation="full"
                testID="document-share-editor" publishHeaderActions={actions => { head = actions; }}
                resolveLinkPath={() => { throw new Error('an issued link does not need a member route'); }} />);
            const headScreen = await renderScreen(<>{head}</>);
            await headScreen.pressByTestIdAsync('document-share-copy-link');
            expect(writeClipboard).toHaveBeenCalledWith('https://app.example/share/artifact/key');
        });
    });

    it('shows whoever is chosen but not shared with yet while browsing for the next person', async () => {
        const nora = presentSharePrincipal({ ref: { kind: 'account', accountId: 'nora' }, name: 'Nora', username: 'nora-k' });
        const staged = (chosen: boolean): ShareSheetModel => ({ ...model, draft: true, revision: chosen ? 1 : 0,
            grants: chosen ? [{ grant: nora.ref, principal: nora, level: { kind: 'editable', value: 'view', options: ['view'] },
                removal: { kind: 'allowed' }, operation: { kind: 'idle' }, upcoming: true }] : [],
            directory: { query: '', sections: [{ kind: 'account', title: 'People', status: 'idle', cursor: null, hasMore: false,
                loadingMore: false, resolveCandidates: async () => [{ principal: nora, addition: { kind: 'allowed' }, operation: { kind: 'idle' } }],
                candidates: [] }] } });
        const sheet = (chosen: boolean) => <ShareSheet host={SHARE_SHEET_HOST} model={staged(chosen)} actions={actions}
            adapter={adapter} presentation="full" testID="document-share-editor" openDirectoryRequest="account" />;
        const screen = await renderScreen(sheet(false));
        expect(screen.findByTestId(`document-share-grant-${nora.key}`)).toBeNull();
        await screen.update(sheet(true));
        expect(screen.findByTestId('document-share-editor:list:header:leading:back-chip')).not.toBeNull();
        expect(screen.findByTestId(`document-share-grant-${nora.key}`)).not.toBeNull();
        await screen.unmount();
    });

    it('retains an adapter before-grant disclosure when browsing a pushed directory step', async () => {
        const disclosureAdapter = { ...adapter, showLeadingOnDirectorySteps: true,
            sections: () => ({ leading: [{ kind: 'static' as const, id: 'trust', options: [{
                id: 'trust', testID: 'machine-trust', label: 'Trusted OS access', disabled: true,
            }] }] }),
        };
        const withTeam: ShareSheetModel = { ...model, directory: { query: '', sections: [{
            kind: 'team', title: 'Teams', candidates: [], status: 'idle', cursor: 'next', hasMore: true, loadingMore: false,
        }] } };
        const screen = await renderScreen(<ShareSheet host={SHARE_SHEET_HOST} model={withTeam} actions={actions}
            adapter={disclosureAdapter} presentation="full" testID="document-share-editor" />);
        expect(screen.findByTestId('machine-trust')).not.toBeNull();
        await screen.pressByTestIdAsync('document-share-browse:team');
        expect(screen.findByTestId('machine-trust')).not.toBeNull();
        await screen.pressByTestIdAsync('document-share-editor:list:header:leading:back-chip');
        expect(screen.findByTestId('document-share-browse:team')).not.toBeNull();
    });
});
