import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeferred, flushHookEffects, renderScreen, standardCleanup, teamSummaryFixture } from '@/dev/testkit';
import { installPromptStacksCommonModuleMocks } from '@/components/settings/prompts/stacks/promptStacksScreenTestHelpers';
import { bindHomeDomainActionHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1, ProjectAccountRowMutationRequestV1Schema, ProjectAccountRowReadRequestV1Schema, type ProjectAccountRowV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { PROJECT_SOURCES_READ_BATCH_PATH_V1, ProjectSourcesUpdateInputV1Schema, type ProjectSourceV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { ArtifactAccessGrantsListResponseV1Schema, type ArtifactAccessGrantRowV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { ServerCredentialAccountScopeBindingProvider, useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Storage, the Project rows domain and the Context model stay real; only platform boundaries are mocked.
installPromptStacksCommonModuleMocks({ storage: importOriginal => importOriginal() });
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
await loadSyncSingletonForTests();
afterEach(async () => { standardCleanup(); await homes.reset(); });

vi.mock('@/components/ui/popover', async importOriginal => {
    const { createInlinePopoverModuleMock } = await import('@/dev/testkit/mocks/popover');
    return createInlinePopoverModuleMock(importOriginal);
});

vi.mock('@/components/ui/layout/layout', () => ({
    layout: { maxWidth: 1000 },
    useLayoutMaxWidth: () => 1000,
    useLayoutMaxWidthStyle: () => ({ maxWidth: 1000 }),
}));
vi.mock('@/components/ui/lists/ItemRowActions', () => ({
    ItemRowActions: (props: Record<string, unknown>) => React.createElement('ItemRowActions', props),
}));

const { storage } = await import('@/sync/domains/state/storageStore');
const { settingsDefaults } = await import('@/sync/domains/settings/settings');
const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { ProjectContextBody } = await import('./ProjectContextBody');
const { ProjectMemoryBody } = await import('../memory/ProjectMemoryBody');
const { PromptStackDocumentMenu } = await import('@/components/settings/prompts/stacks/PromptStackDocumentMenu');
const baseline = storage.getState();
let caseSignal: AbortSignal;

async function settled(check: () => void) {
    const signal = caseSignal;
    await waitForHomeGovernance(async () => {
        signal.throwIfAborted();
        await flushHookEffects();
        signal.throwIfAborted();
        check();
    });
}

const scope = { serverId: 'project-context-home', accountId: 'project-context-account' };
const workspaceRef = { id: 'wr_1', serverId: scope.serverId, machineId: 'm1', rootPath: '/repo/happier', projectKey: 'happier', createdAtMs: 1 };
const entry = (id: string, artifactId: string) => ({ id, ref: { kind: 'doc' as const, artifactId }, enabled: true, placement: 'system_append' as const });
const artifact = (id: string, kind: string, title: string) => ({ id, title, headerVersion: 1, bodyVersion: 1, ownerAccountId: scope.accountId,
    access: 'owner' as const, header: { kind, title }, body: null, createdAt: 1, updatedAt: 1, seq: 1, isDecrypted: true as const });

describe('ProjectContextBody', () => {
    beforeEach(({ signal }) => {
        caseSignal = signal;
        installHomeGovernanceBoundaries(homes);
        storage.setState(baseline, true);
        storage.setState({ settings: settingsDefaults, settingsVersion: 7, settingsScope: scope, profileScope: scope, isDataReady: true });
        publishAppliedActiveServerSnapshot({ serverId: scope.serverId, serverUrl: 'https://project-context.invalid', generation: 1 });
        storage.getState().activateProjectAccountRowsScope(scope);
        storage.getState().applyProjectAccountRowsForScope(scope, { scope, status: 'ready', coverage: 'complete', workspaceRefs: [workspaceRef], relationships: [],
            organizations: [{ key: { kind: 'project-organization', serverId: scope.serverId, projectKey: 'happier' }, revision: 3,
                value: { promptStack: [entry('memory-entry', 'memory-1'), entry('guide-entry', 'guide-1'), entry('gone-entry', 'gone-1')] } }],
            revisionsByPhysicalKey: {} });
        storage.getState().applyArtifacts([artifact('memory-1', 'memory_doc.v1', 'Project memory'), artifact('guide-1', 'prompt_doc.v2', 'API style guide')]);
    });

    it('offers remember before the Project has a memory document', async () => {
        storage.getState().applyArtifacts([artifact('guide-1', 'prompt_doc.v2', 'API style guide')]);
        storage.getState().applyProjectAccountRowsForScope(scope, { scope, status: 'ready', coverage: 'complete', workspaceRefs: [workspaceRef], relationships: [],
            organizations: [{ key: { kind: 'project-organization', serverId: scope.serverId, projectKey: 'happier' }, revision: 4,
                value: { promptStack: [entry('guide-entry', 'guide-1')] } }], revisionsByPhysicalKey: {} });
        const screen = await renderScreen(<ProjectContextBody workspaceRef={workspaceRef} />);
        expect(screen.findByTestId('project-context.memory.remember')).toBeTruthy();
        await screen.pressByTestIdAsync('project-context.memory.remember');
        expect(screen.findByTestId('project-context.memory.draft')).toBeTruthy();
    });

    it('keeps the Memory page search field in place while its memory is first read, so it does not appear when the document resolves', async () => {
        storage.getState().clearProjectAccountRowsScope();
        storage.getState().activateProjectAccountRowsScope(scope);
        const screen = await renderScreen(<ProjectMemoryBody workspaceRef={workspaceRef} />);
        expect(screen.findByTestId('project-memory.memory.loading')).toBeTruthy();
        expect(screen.findByTestId('project-memory.memory.searchPanel.input')).toBeTruthy();
        // The Context page is one section among others: its search stays the section's own icon.
        const context = await renderScreen(<ProjectContextBody workspaceRef={workspaceRef} />);
        expect(context.findByTestId('project-context.memory.searchPanel.input')).toBeNull();
    });

    describe.each([
        ['Context', ProjectContextBody, 'project-context.memory', ['none', 'remember']],
        // The Memory page is a page of its own memory: confirmed absence is its one empty state, with the first save as its action.
        ['Memory', ProjectMemoryBody, 'project-memory.memory', ['firstUse', 'firstUse-action']],
    ] as const)('%s Project read status', (_name, Body, memoryTestID, [absent, firstSave]) => {
        it('does not turn an unresolved attached document kind into confirmed empty memory', async () => {
            storage.getState().applyProjectAccountRowsForScope(scope, { scope, status: 'ready', coverage: 'complete',
                workspaceRefs: [workspaceRef], relationships: [], organizations: [{ key: {
                    kind: 'project-organization', serverId: scope.serverId, projectKey: 'happier',
                }, revision: 4, value: { promptStack: [entry('unknown-kind', 'not-opened')] } }], revisionsByPhysicalKey: {} });
            const screen = await renderScreen(<Body workspaceRef={workspaceRef} />);
            expect(Boolean(screen.findByTestId(`${memoryTestID}.none`))).toBe(false);
            expect(Boolean(screen.findByTestId(`${memoryTestID}.remember`))).toBe(false);
            expect(screen.findByTestId(`${memoryTestID}.loading`)).toBeTruthy();
            expect(screen.findByTestId(`${memoryTestID}.unavailable`)).toBeNull();
        });

        it('keeps unknown memory loading until a complete Project read establishes absence', async () => {
            storage.getState().clearProjectAccountRowsScope();
            storage.getState().activateProjectAccountRowsScope(scope);
            const screen = await renderScreen(<Body workspaceRef={workspaceRef} />);
            expect(screen.findByTestId(`${memoryTestID}.none`)).toBeNull();
            expect(screen.findByTestId(`${memoryTestID}.remember`)).toBeNull();
            expect(screen.findByTestId(`${memoryTestID}.loading`)).toBeTruthy();

            await act(async () => {
                storage.getState().applyProjectAccountRowsForScope(scope, { scope, status: 'ready', coverage: 'partial',
                    workspaceRefs: [workspaceRef], relationships: [], organizations: [], revisionsByPhysicalKey: {} });
            });
            expect(screen.findByTestId(`${memoryTestID}.none`)).toBeNull();
            expect(screen.findByTestId(`${memoryTestID}.loading`)).toBeTruthy();

            await act(async () => {
                storage.getState().applyProjectAccountRowsForScope(scope, { scope, status: 'ready', coverage: 'complete',
                    workspaceRefs: [workspaceRef], relationships: [], organizations: [], revisionsByPhysicalKey: {} });
            });
            expect(screen.findByTestId(`${memoryTestID}.loading`)).toBeNull();
            expect(screen.findByTestId(`${memoryTestID}.${absent}`)).toBeTruthy();
            expect(screen.findByTestId(`${memoryTestID}.${firstSave}`)).toBeTruthy();
        });

        it.each(['error', 'locked', 'refused'] as const)('does not report a failed %s Project read as empty memory', async (status) => {
            storage.getState().clearProjectAccountRowsScope();
            storage.getState().activateProjectAccountRowsScope(scope);
            storage.getState().setProjectAccountRowsStatusForScope(scope, status);
            const screen = await renderScreen(<Body workspaceRef={workspaceRef} />);
            expect(screen.findByTestId(`${memoryTestID}.none`)).toBeNull();
            expect(screen.findByTestId(`${memoryTestID}.remember`)).toBeNull();
            expect(screen.findByTestId(`${memoryTestID}.unavailable`)).toBeTruthy();
        });
    });

    it('draws the personal Project layer: memory in its own section, documents as rows, an unreadable one without its title', async () => {
        const lockedArtifact: DecryptedArtifact = { id: 'gone-1', title: null, header: null, rawHeader: null,
            storageMode: 'e2ee', kindHint: 'prompt_doc.v2', isDecrypted: false, headerVersion: 1,
            createdAt: 1, updatedAt: 1, seq: 1, availability: { kind: 'locked', reason: 'encryption_material_unavailable' } };
        storage.getState().applyArtifacts([lockedArtifact]);
        const screen = await renderScreen(<ProjectContextBody workspaceRef={workspaceRef} />);
        const rowTitle = (testID: string) => screen.findAllByTestId(testID).map((node) => node.props.title).find((title) => typeof title === 'string');

        // A Project with no Source has one layer: the viewer's own.
        expect(screen.findByTestId('project-context.shared.add')).toBeNull();
        expect(screen.findByTestId('project-context.personal.add')).toBeTruthy();
        expect(rowTitle('project-context.personal.guide-entry')).toBe('API style guide');

        // The memory document is the memory section's, never a second row in the list.
        expect(screen.findByTestId('project-context.personal.memory-entry')).toBeNull();
        expect(screen.findByTestId('project-context.memory.detach')).toBeTruthy();

        // A document this device can't open yet keeps its row and its Remove, and says so in the words of its own page.
        await settled(() => expect(rowTitle('project-context.personal.gone-entry')).toBe('settingsAccount.restoreRequiredTitle'));
        const actionIds = screen.findAllByType('ItemRowActions' as never).map((node) => (node.props.actions as { id: string }[]).map((action) => action.id));
        expect(actionIds).toContainEqual(['delete']);
        expect(actionIds).toContainEqual(['edit', 'moveUp', 'moveDown',
            'budget.all', 'budget.3000', 'budget.9000', 'budget.24000', 'delete']);
        await screen.pressByTestIdAsync('project-context.personal.add');
        expect(screen.findByType(PromptStackDocumentMenu)).toBeTruthy();
    });

    it('does not substitute personal memory for an unavailable Source-owned Project memory', async () => {
        const screen = await renderScreen(<ProjectContextBody workspaceRef={{ ...workspaceRef,
            source: { sourceId: 'source-1', revision: 1 },
        }} />);
        // Retained personal memory remains a personal document; it is not the Source's memory.
        expect(Boolean(screen.findByTestId('project-context.personal.memory-entry'))).toBe(true);
        expect(Boolean(screen.findByTestId('project-context.memory.detach'))).toBe(false);
        expect(Boolean(screen.findByTestId('project-context.memory.remember'))).toBe(false);
    });

    it.each([true, false])('opens the addressed Source and Memory with credential available = %s', async signedIn => {
        const serverUrl = 'https://addressed-project.test';
        const accountId = 'addressed-account';
        const serverId = await homes.addHome({ name: 'Addressed Project', serverUrl, accountId: signedIn ? accountId : null });
        const source: ProjectSourceV1 = { id: 'source-1', revision: 1, name: 'Addressed project',
            repository: { provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
                repository: { nameWithOwner: 'happier/repo', visibility: 'private' }, protocol: 'https' },
            audience: [], owner: { kind: 'account', accountId }, createdByAccountId: accountId,
            attachments: [entry('memory-entry', 'memory-1'), entry('guide-entry', 'guide-1')]
                .map(item => ({ purpose: 'context' as const, entry: item })) };
        homes.answer(serverId, '/v1/projects/sources/source-1', { body: { ok: true, source, canManage: false } });
        for (const [id, kind, title, body] of [
            ['memory-1', 'memory_doc.v1', 'Addressed memory', { v: 1, index: [
                { id: 'fact', text: 'Addressed memory fact', createdAtMs: 1, sourceSessionRef: null },
            ], topics: [] }],
            ['guide-1', 'prompt_doc.v2', 'Addressed guide', { v: 1, markdown: 'Addressed context', createdAtMs: 1, updatedAtMs: 1 }],
        ] as const) {
            homes.artifacts(serverId).replaceStoredRow({ id, ownerAccountId: accountId, access: 'owner',
                encryptionMode: 'plain', publicAudience: 'none', header: encodePlainArtifactStoredContent({ v: 1, kind, title }),
                body: encodePlainArtifactStoredContent({ body: JSON.stringify(body) }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                headerVersion: 1, bodyVersion: 1, createdAt: 1, updatedAt: 1, seq: 1 });
        }
        const target = { ...workspaceRef, serverId, source: { sourceId: source.id, revision: 1 } };
        function AddressedProject() {
            const state = useServerCredentialAccountScopeBinding(serverId);
            return <ServerCredentialAccountScopeBindingProvider serverId={serverId} state={state}>
                <ProjectContextBody workspaceRef={target} />
                <ProjectMemoryBody workspaceRef={target} />
            </ServerCredentialAccountScopeBindingProvider>;
        }
        const screen = await renderScreen(<AddressedProject />);
        await settled(() => {
            if (signedIn) {
                expect(screen.findAllByTestId('project-context.shared.guide-entry').some(node => node.props.title === 'Addressed guide')).toBe(true);
                expect(screen.getTextContent()).toContain('Addressed memory fact');
                expect(screen.findByTestId('memory-document')).toBeTruthy();
            } else {
                expect(screen.findByTestId('project-context.shared.unavailable')).toBeTruthy();
                expect(screen.findByTestId('project-memory.memory.unavailable')).toBeTruthy();
                expect(screen.findByTestId('memory-document')).toBeNull();
            }
            expect(screen.findByTestId('project-context.personal.guide-entry')).toBeNull();
            expect(screen.getTextContent()).not.toContain('API style guide');
        });
        expect(storage.getState().profileScope).toEqual(scope);
        const sourceRequests = homes.requests.filter(request => request.path.startsWith('/v1/projects/sources'));
        expect(sourceRequests.some(request => request.path.split('?')[0] === '/v1/projects/sources')).toBe(false);
        const sourceReads = sourceRequests.filter(request => {
            const path = request.path.split('?')[0];
            return path === PROJECT_SOURCES_READ_BATCH_PATH_V1 || path === '/v1/projects/sources/source-1';
        });
        if (signedIn) expect(sourceReads.length).toBeGreaterThan(0);
        else expect(sourceReads).toHaveLength(0);
        expect(sourceReads.every(request => request.serverId === serverId)).toBe(true);
    });

    it.each(['leaving Context', 'switching Projects in place'] as const)('keeps a completed detach in its original Project without offering Undo after %s', async (navigation) => {
        const { readPresentationNotices, retirePresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');
        retirePresentationNotice();
        const serverUrl = 'https://project-detach.test';
        const serverId = await homes.addHome({ name: 'Project detach', serverUrl, accountId: scope.accountId });
        const capturedScope = { serverId, accountId: scope.accountId };
        const settings = { ...settingsDefaults, actionsSettingsV1: { v: 1 as const, actions: {},
            approvalWaivedSurfaces: { 'projects.context.update': ['ui' as const] } } };
        storage.setState({ settings, settingsScope: capturedScope, profileScope: capturedScope });
        homes.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: settings }, version: 8 } });
        publishAppliedActiveServerSnapshot({ serverId, serverUrl, generation: 2 });
        const projectA = { ...workspaceRef, serverId };
        const projectB = { ...projectA, id: 'wr_2', rootPath: '/repo/other', projectKey: 'other' };
        const memory = entry('memory-entry', 'memory-1');
        const otherGuide = entry('other-guide', 'guide-1');
        const organizations = ([[projectA, memory], [projectB, otherGuide]] as const).map(([project, document]) => ({
            key: { kind: 'project-organization' as const, serverId, projectKey: project.projectKey },
            revision: 1,
            value: { promptStack: [document] },
        }));
        const rows = new Map(organizations.map(({ key, revision, value }): [string, ProjectAccountRowV1] =>
            [key.projectKey, { key, revision, content: { t: 'plain', v: { key, value } } }]));
        storage.getState().activateProjectAccountRowsScope(capturedScope);
        storage.getState().applyProjectAccountRowsForScope(capturedScope, {
            scope: capturedScope, status: 'ready', coverage: 'complete', workspaceRefs: [projectA, projectB],
            relationships: [], revisionsByPhysicalKey: {}, organizations,
        });
        homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`, { select: input => {
            const { key } = ProjectAccountRowReadRequestV1Schema.parse(input);
            expect(key.kind).toBe('project-organization');
            return key.kind === 'project-organization' ? { body: { status: 'present', row: rows.get(key.projectKey) } } : undefined;
        } });
        const detachReply = createDeferred<void>(caseSignal);
        homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/mutate`, { select: input => {
            const [mutation] = ProjectAccountRowMutationRequestV1Schema.parse(input).mutations;
            if (!mutation || mutation.key.kind !== 'project-organization') throw new Error('Expected a Project organization mutation');
            const row = { key: mutation.key, revision: 2, content: mutation.content };
            rows.set(row.key.projectKey, row);
            return { body: { status: 'updated', rows: [row], cursor: row.revision },
                ...(row.key.projectKey === projectA.projectKey ? { respondAfter: detachReply.promise } : {}) };
        } });
        const screen = await renderScreen(<ProjectContextBody workspaceRef={projectA} />);
        await screen.pressByTestIdAsync('project-context.memory.detach');
        await settled(() => expect(rows.get(projectA.projectKey)?.revision).toBe(2));
        expect(screen.findByTestId('project-context.memory.detach')).toBeTruthy();

        let otherScreen = screen;
        if (navigation === 'leaving Context') {
            await screen.unmount();
            otherScreen = await renderScreen(<ProjectContextBody workspaceRef={projectB} />);
        } else {
            await screen.update(<ProjectContextBody workspaceRef={projectB} />);
        }
        expect(otherScreen.findByTestId('project-context.personal.other-guide')).toBeTruthy();
        await act(async () => { detachReply.resolve(); });
        await settled(() => expect(storage.getState().projectAccountRows?.organizations.find(
            ({ key }) => key.projectKey === projectA.projectKey,
        )?.value.promptStack).toEqual([]));
        const notices = readPresentationNotices().filter(notice => notice.undo);
        await act(async () => { for (const notice of notices) notice.undo?.run(); });
        await flushHookEffects();
        expect(rows.get(projectB.projectKey)?.revision).toBe(1);
        expect(notices).toEqual([]);
        await otherScreen.update(<ProjectContextBody workspaceRef={projectA} />);
        expect(otherScreen.findByTestId('project-context.memory.detach')).toBeNull();
        expect(otherScreen.findByTestId('project-context.memory.remember')).toBeTruthy();
    });

    describe('attached document audience through the real Source and Artifact Actions', () => {
        async function attachOwnedDocument(options: Readonly<{
            grants?: ArtifactAccessGrantRowV1[];
            publicAudience?: 'none' | 'retained';
            rosterUnavailable?: boolean;
            headerOnly?: boolean;
            asTeammate?: boolean;
            personal?: boolean;
            attached?: ProjectSourceV1['attachments'];
        }>) {
            const serverId = await homes.addHome({ name: 'Project audience', serverUrl: 'https://project-audience.test',
                accountId: scope.accountId, teamsEnabled: true });
            const capturedScope = { serverId, accountId: scope.accountId };
            const settings = { ...settingsDefaults, actionsSettingsV1: { v: 1 as const, actions: {},
                approvalWaivedSurfaces: { 'projects.sources.update': ['ui' as const], 'projects.context.update': ['ui' as const] } } };
            storage.setState({ settings, settingsScope: capturedScope, profileScope: capturedScope });
            homes.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: settings }, version: 8 } });
            publishAppliedActiveServerSnapshot({ serverId, serverUrl: 'https://project-audience.test', generation: 2 });
            const team = teamSummaryFixture();
            const directory = bindHomeDomainActionHttpRequestV1('teams.list', { v: 1, scope: 'member', archived: 'active', limit: 50, cursor: null });
            homes.answer(serverId, `${directory.method} ${directory.path}`, { body: { items: [team], nextCursor: null } });
            let source: ProjectSourceV1 = { id: 'audience-source', revision: 1, name: 'Happier',
                repository: { provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
                    repository: { nameWithOwner: 'happier/repo', visibility: 'private' }, protocol: 'https' },
                audience: [{ principal: { kind: 'team', teamId: team.id }, level: 'view' }], owner: { kind: 'account', accountId: scope.accountId }, createdByAccountId: scope.accountId,
                attachments: options.attached ?? [] };
            homes.answer(serverId, '/v1/projects/sources', { body: { ok: true, sources: [source], coverage: { complete: true, nextCursor: null } } });
            homes.answer(serverId, '/v1/projects/sources/audience-source', { select: (input, request) => {
                if (request.init?.method === 'PATCH') {
                    const patch = ProjectSourcesUpdateInputV1Schema.parse(input).patch;
                    if (patch.attachment?.kind === 'attach') source = { ...source, revision: source.revision + 1,
                        attachments: [...(source.attachments ?? []), patch.attachment.attachment] };
                    const { attachment } = patch;
                    if (attachment?.kind === 'detach' && attachment.purpose === 'context') source = { ...source, revision: source.revision + 1,
                        attachments: (source.attachments ?? []).filter(row => row.purpose !== 'context' || row.entry.id !== attachment.attachmentId) };
                    if (attachment?.kind === 'reorder') {
                        const isRow = (id: string | null) => (row: NonNullable<ProjectSourceV1['attachments']>[number]) => row.purpose === 'context' && row.entry.id === id;
                        const rest = (source.attachments ?? []).filter(row => !isRow(attachment.attachmentId)(row));
                        const at = rest.findIndex(isRow(attachment.beforeId));
                        source = { ...source, revision: source.revision + 1, attachments: [...rest.slice(0, at),
                            ...(source.attachments ?? []).filter(isRow(attachment.attachmentId)), ...rest.slice(at)] };
                    }
                }
                return { body: { ok: true, source, canManage: !options.asTeammate } };
            } });
            const header = { v: 1, kind: 'prompt_doc.v2', title: 'API style guide' };
            const body = JSON.stringify({ v: 1, markdown: 'Use explicit names.', createdAtMs: 1, updatedAtMs: 1 });
            homes.artifacts(serverId).replaceStoredRow({ id: 'audience-doc', ownerAccountId: scope.accountId, access: 'owner',
                encryptionMode: 'plain', publicAudience: options.publicAudience ?? 'none', header: encodePlainArtifactStoredContent(header),
                body: encodePlainArtifactStoredContent({ body }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                headerVersion: 1, bodyVersion: 1, createdAt: 1, updatedAt: 1, seq: 1 });
            const { body: _catalogBody, ...catalogArtifact } = artifact('audience-doc', 'prompt_doc.v2', header.title);
            storage.getState().applyArtifacts([{ ...catalogArtifact,
                header, ...(options.headerOnly ? {} : { body }), publicAudience: options.publicAudience ?? 'none' }]);
            const roster = ArtifactAccessGrantsListResponseV1Schema.parse({ artifactId: 'audience-doc', ownerAccountId: scope.accountId,
                access: 'owner', grants: options.grants ?? [] });
            homes.answer(serverId, '/v1/artifacts/audience-doc/access/grants', options.rosterUnavailable
                ? { status: 403, body: { error: 'artifact_access_forbidden' } } : { body: roster });
            const target = { ...workspaceRef, serverId, source: { sourceId: source.id, revision: 1 } };
            if (options.personal) {
                const key = { kind: 'project-organization' as const, serverId, projectKey: target.projectKey };
                const value = { promptStack: [entry('first', 'audience-doc'), entry('second', 'audience-doc')] };
                let row: ProjectAccountRowV1 = { key, revision: 1, content: { t: 'plain', v: { key, value } } };
                homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`, { select: () => ({ body: { status: 'present', row } }) });
                homes.answer(serverId, `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/mutate`, { select: input => {
                    const mutation = ProjectAccountRowMutationRequestV1Schema.parse(input).mutations[0]!;
                    row = { key, revision: row.revision + 1, content: mutation.content };
                    return { body: { status: 'updated', rows: [row], cursor: row.revision } };
                } });
                storage.getState().activateProjectAccountRowsScope(capturedScope);
                storage.getState().applyProjectAccountRowsForScope(capturedScope, { scope: capturedScope, status: 'ready',
                    coverage: 'complete', workspaceRefs: [{ ...workspaceRef, serverId }], relationships: [], revisionsByPhysicalKey: {},
                    organizations: [{ key, revision: 1, value }] });
                return { screen: await renderScreen(<ProjectContextBody workspaceRef={{ ...workspaceRef, serverId }} />), serverId };
            }
            if (options.asTeammate) {
                storage.getState().activateProjectAccountRowsScope(capturedScope);
                storage.getState().applyProjectAccountRowsForScope(capturedScope, { scope: capturedScope, status: 'ready',
                    coverage: 'complete', workspaceRefs: [target], relationships: [], revisionsByPhysicalKey: {},
                    organizations: [{ key: { kind: 'project-organization', serverId, projectKey: target.projectKey },
                        revision: 1, value: { promptStack: [entry('retained-guide', 'audience-doc')] } }],
                });
                return { screen: await renderScreen(<ProjectContextBody workspaceRef={target} />), serverId };
            }
            const screen = await renderScreen(<ProjectContextBody workspaceRef={target} />);
            await settled(() => {
                expect(screen.findByTestId('project-context.shared.add')).toBeTruthy();
                expect(screen.findAllByTestId('project-context.header').some(node =>
                    node.props.meta?.some((fact: { key: string }) => fact.key === 'team'))).toBe(true);
            });
            await screen.pressByTestIdAsync('project-context.shared.add');
            await act(async () => { screen.findByType(PromptStackDocumentMenu).props.onPick({ kind: 'doc', artifactId: 'audience-doc', serverId }, header.title); });
            await settled(() => expect(screen.findAll(node =>
                String(node.props.testID ?? '').startsWith('project-context.shared.') && node.props.title === header.title).length).toBeGreaterThan(0));
            await act(async () => {});
            return { screen, serverId };
        }

        it('keeps a teammate’s retained Context reachable without offering to add more personal documents', async () => {
            const { screen } = await attachOwnedDocument({ asTeammate: true });
            await settled(() => {
                expect(screen.findByTestId('project-context.shared.empty')).toBeTruthy();
                expect(screen.findAllByTestId('project-context.personal.retained-guide')
                    .some(node => node.props.title === 'API style guide' && typeof node.props.onPress === 'function')).toBe(true);
            });
            expect(screen.findByTestId('project-context.personal.add')).toBeNull();
        });

        it.each([
            ['target Team', { grants: [{ principal: { kind: 'team' as const, teamId: 'team-1' }, accessLevel: 'view' as const,
                createdByAccountId: scope.accountId, createdAt: 1, display: { name: 'Platform' } }] }],
            ['individual', { grants: [{ principal: { kind: 'account' as const, accountId: 'other-person' }, accessLevel: 'view' as const,
                createdByAccountId: scope.accountId, createdAt: 1, display: { name: 'Ada' } }] }],
            ['public', { publicAudience: 'retained' as const }],
            ['unknown roster', { rosterUnavailable: true }],
        ])('does not call an owned Doc only yours when its audience is %s', async (_name, options) => {
            const { screen } = await attachOwnedDocument(options);
            expect(screen.findByTestId('project-context.shareOffer')).toBeNull();
        });

        it('offers sharing for a confirmed private owned Doc whose picker catalog had only its header', async () => {
            const { screen } = await attachOwnedDocument({ headerOnly: true });
            await settled(() => expect(screen.findByTestId('project-context.shareOffer')).toBeTruthy());
        });

        it('takes a readable document out at once and Undo puts it back where it was, while an unreadable one is asked about', async () => {
            const { screen, serverId } = await attachOwnedDocument({ attached: [{ purpose: 'context', entry: entry('gone', 'gone-doc') }] });
            const { Modal } = await import('@/modal');
            const { PromptStackEntryRow } = await import('@/components/settings/prompts/stacks/PromptStackEntryRow');
            const { readPresentationNotices } = await import('@/components/sessions/presentation/presentationNotices');
            const rows = () => screen.findAllByType(PromptStackEntryRow).map(row => row.props);
            const guide = rows()[1]!.entry;
            await screen.pressByTestIdAsync('project-context.shared.add');
            await act(async () => { screen.findByType(PromptStackDocumentMenu).props.onPick({ kind: 'doc', artifactId: 'audience-doc', serverId }, 'API style guide'); });
            await settled(() => expect(rows().map(row => Boolean(row.unavailable))).toEqual([true, false, false]));
            const [gone, , last] = rows().map(row => row.entry);
            vi.mocked(Modal.confirm).mockReset().mockResolvedValue(false);

            await act(async () => { rows()[1]!.onRemove!(); });
            await settled(() => expect(rows().map(row => row.entry)).toEqual([gone, last]));
            expect(Modal.confirm).not.toHaveBeenCalled();
            await settled(() => expect(readPresentationNotices().some(notice => notice.undo)).toBe(true));
            const undo = readPresentationNotices().find(notice => notice.undo)?.undo;
            await act(async () => { undo?.run(); });
            await settled(() => expect(rows().map(row => row.entry)).toEqual([gone, guide, last]));

            await act(async () => { rows()[0]!.onRemove!(); });
            await settled(() => expect(Modal.confirm).toHaveBeenCalledOnce());
            expect(rows()).toHaveLength(3);
        });

        it('puts a document of the viewer’s own layer back where it was with Undo', async () => {
            const { screen } = await attachOwnedDocument({ personal: true });
            const { PromptStackEntryRow } = await import('@/components/settings/prompts/stacks/PromptStackEntryRow');
            const { readPresentationNotices, retirePresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');
            retirePresentationNotice();
            const rows = () => screen.findAllByType(PromptStackEntryRow).map(row => row.props);
            await settled(() => expect(rows().map(row => Boolean(row.onOpen))).toEqual([true, true]));
            await act(async () => { rows()[0]!.onRemove!(); });
            await settled(() => expect(rows().map(row => row.entry.id)).toEqual(['second']));
            await settled(() => expect(readPresentationNotices().some(notice => notice.undo)).toBe(true));
            await act(async () => { readPresentationNotices().find(notice => notice.undo)?.undo?.run(); });
            await settled(() => expect(rows().map(row => row.entry.id)).toEqual(['first', 'second']));
        });

        it.each(['grant wake', 'credential replacement'] as const)('offers sharing for a confirmed private owned Doc until %s', async invalidation => {
            const { screen, serverId } = await attachOwnedDocument({});
            await settled(() => expect(screen.findByTestId('project-context.shareOffer')).toBeTruthy());
            if (invalidation === 'grant wake') {
                // A changed grant has no content revision; the existing Account wake retires the privacy claim.
                await act(async () => { publishHomeAccountChange(serverId, ['audience-doc'], { changeKinds: ['artifact'] }); });
                expect(screen.findByTestId('project-context.shareOffer')).toBeNull();
                return;
            }
            const credentials = await TokenStorage.getCredentialsForServerUrl('https://project-audience.test', { serverId });
            if (!credentials) throw new Error('Expected captured Home credential');
            // A real credential replacement also restores the Account connection and its lifetime.
            await homes.switchAccount(serverId, scope.accountId, { ...credentials, token: `${credentials.token}rotated` });
            // Team presentation must have recovered, so its temporary absence cannot hide a stale offer.
            await settled(() => {
                expect(screen.findAllByTestId('project-context.header').some(node =>
                    node.props.meta?.some((fact: { key: string }) => fact.key === 'team'))).toBe(true);
            });
            expect(screen.findByTestId('project-context.shareOffer')).toBeNull();
        });
    });
});
