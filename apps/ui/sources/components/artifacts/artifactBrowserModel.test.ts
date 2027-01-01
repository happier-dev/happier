import { describe, expect, it } from 'vitest';

import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { deriveArtifactExcerptV1 } from '@happier-dev/protocol/artifacts/artifactExcerptV1';
import { MEMORY_ARCHIVE_TOPIC_SUMMARY_V1, MEMORY_ARCHIVE_TOPIC_TITLE_V1 } from '@happier-dev/protocol/prompts/library/memoryDocV1';
import { getWidgetSizeFootprintV1 } from '@happier-dev/protocol/widgets/widgetPresentationV1';
import { readInboxItemFocus } from '@/components/inbox/inboxItemFocus';
import { readBotTemplateRecipientRoute } from '@/components/sessions/bots/templates/botTemplateRecipientDestination';
import { APPROVAL_PROFILE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { approvalArtifactSubjectIndexedKindV1 } from '@happier-dev/protocol/approvals/approvalArtifactKindV1';
import { readArtifactBrowserMembership } from '@/sync/domains/artifacts/artifactInventory';

import {
    classifyArtifactBrowserKind,
    classifyArtifactViewKind,
    countArtifactBrowserKinds,
    countArtifactBrowserSavedSince,
    projectArtifactBrowserRows,
    projectArtifactBrowserTree,
    readArtifactPreview,
    readArtifactProvenance,
    resolveArtifactEditRedirect,
    resolveArtifactOpenRoute,
    artifactLivesInArtifacts,
} from './artifactBrowserModel';

function artifact(id: string, header: Record<string, unknown> | null, extra: Partial<DecryptedArtifact> = {}): DecryptedArtifact {
    const title = typeof header?.title === 'string' ? header.title : null;
    return {
        id, title, header: header === null ? null : { title, ...header }, headerVersion: 1, seq: 1,
        createdAt: 1_000, updatedAt: 1_000, isDecrypted: true, ...extra,
    } as DecryptedArtifact;
}

describe('artifactBrowserModel', () => {
    it.each([
        ['prompt_doc.v2', '/settings/prompts/docs'],
        ['prompt_bundle.v2', '/settings/prompts/skills'],
    ])('forwards the opened Home to the native editor for %s', (kind, route) => {
        const row = artifact('same-id', { kind }, { sourceServerId: 'selected-home' });
        expect(resolveArtifactEditRedirect(row)).toBe(`${route}/same-id?serverId=selected-home`);
        expect(resolveArtifactOpenRoute(row)).toBe(`${route}/same-id?serverId=selected-home`);
    });
    it('sorts measured stored bytes largest first and keeps older unknown sizes last', () => {
        const rows = [
            { ...artifact('unknown', { title: 'First' }) },
            { ...artifact('empty', { title: 'Empty' }), storedSizeBytes: 0 },
            { ...artifact('large', { title: 'Large' }), storedSizeBytes: 512 },
            { ...artifact('small', { title: 'Small' }), storedSizeBytes: 16 },
        ];
        expect(projectArtifactBrowserRows(rows, { query: '', kind: 'all', sort: 'size_desc' }).map(row => row.key))
            .toEqual(['large', 'small', 'empty', 'unknown']);
    });
    it('names a kept Word, PowerPoint or Excel file an Office document, and groups it with the files', () => {
        const kept = (id: string, title: string, mime: string) => artifact(id, { title, mime }, {
            body: { t: 'blob', v: 1, name: title, sizeBytes: 42, sha256: 'a'.repeat(64), blobId: id, mime } as DecryptedArtifact['body'] });
        const files = [
            kept('docx', 'Letter', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
            kept('pptx', 'b.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'),
            kept('xlsx', 'Prices.xlsx', 'application/octet-stream'),
        ];
        expect(files.map(classifyArtifactViewKind)).toEqual(['office', 'office', 'office']);
        expect(files.map(classifyArtifactBrowserKind)).toEqual(['file', 'file', 'file']);
        expect(classifyArtifactViewKind(kept('zip', 'photos.zip', 'application/zip'))).toBe('file');
    });
    it('names a Review as a Review, not a document (the Share sheet and the header say its kind)', () => {
        const review = artifact('review-1', { kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId: 'review-1', title: 'Code review' });
        expect(classifyArtifactViewKind(review)).toBe('review');
    });
    it('opens a Review on the Reviews destination, so the bar and the tab keep Reviews and its glyph (J5 P2)', async () => {
        const { matchWorkspaceDestinationRoute } = await import('@/components/appShell/workspace/workspaceRoutes');
        const review = artifact('review/1', { kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId: 'review/1', title: 'Code review' });
        const route = resolveArtifactOpenRoute(review);
        // The Reviews destination claims `/reviews/[...rest]`; the page is a registered workspace route there.
        expect(route).toBe('/reviews/review%2F1');
        expect(matchWorkspaceDestinationRoute(route)?.routeKey).toBe('reviews/[id]');
        // A link naming another Home opens there too, with its Home.
        expect(resolveArtifactOpenRoute(review, 'other-home')).toBe('/reviews/review%2F1?serverId=other-home');
    });
    it('opens a Crew on its own page, on the Home that holds it', () => {
        const crew = artifact('crew/1', { kind: 'crew.v1', title: 'Release crew' });
        expect(resolveArtifactOpenRoute(crew)).toBe('/settings/crews/crew%2F1');
        expect(resolveArtifactOpenRoute(crew, 'other-home')).toBe('/settings/crews/crew%2F1?serverId=other-home');
        expect(artifactLivesInArtifacts(crew)).toBe(false);
    });
    it('names a Design Work and a design system by their kinds, not as documents', () => {
        expect(['design_work.v1', 'design_system.v1'].map(kind => classifyArtifactViewKind(artifact(kind, { kind, title: 'Pricing page refresh' }))))
            .toEqual(['design', 'designSystem']);
    });
    it('names a web page as a page, one file or a folder with its pictures', () => {
        expect(['text/html', 'application/vnd.happier.html-bundle+json'].map(mime => classifyArtifactViewKind(
            artifact(mime, { kind: 'html', mime, title: 'Summer sale' })))).toEqual(['page', 'page']);
    });
    it('opens a shared approval profile in its settings owner and keeps it out of generic documents', () => {
        const row = artifact('profile/id', { kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1, name: 'Deploy', title: 'Deploy' }, { access: 'view' });
        expect(resolveArtifactOpenRoute(row)).toBe('/settings/actions/profiles/profile%2Fid');
        expect(classifyArtifactBrowserKind(row)).toBeNull();
        expect(readArtifactPreview(row)).toEqual({ kind: 'none' });
    });
    it('opens a shared released Bot template at its transport-qualified recipient page', () => {
        const row = artifact('template/id', { v: 1, kind: 'bot_template.v1', state: 'released', title: 'Garden', description: '', version: '1.0.0', changelog: '' },
            { access: 'view', sourceServerId: 'recipient-home' });
        const route = new URL(resolveArtifactOpenRoute(row), 'https://app.test');
        expect(route.pathname).toBe('/bot-template');
        expect(readBotTemplateRecipientRoute(Object.fromEntries(route.searchParams))).toEqual({
            source: { kind: 'artifact', serverId: 'recipient-home', artifactId: row.id }, serverId: 'recipient-home' });
        expect(classifyArtifactBrowserKind(row)).toBeNull();
        expect(resolveArtifactOpenRoute(artifact('draft', { v: 1, kind: 'bot_template.v1', state: 'draft', title: 'Garden', description: '' },
            { sourceServerId: 'recipient-home' }))).toBe('/bot-template?draft=draft&serverId=recipient-home');
    });
    it('leaves out a locked approval request stored with its subject, and keeps an own document of that name', () => {
        const kind = approvalArtifactSubjectIndexedKindV1('subject');
        const locked: DecryptedArtifact = { id: 'approval', title: null, header: null, rawHeader: null, headerVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
            isDecrypted: false, storageMode: 'e2ee', kindHint: kind, availability: { kind: 'locked', reason: 'key_not_held' } };
        expect(classifyArtifactBrowserKind(locked)).toBeNull();
        expect(readArtifactBrowserMembership(locked)).toBe(false);
        const own = artifact('own', { kind, title: 'Own' });
        expect(classifyArtifactBrowserKind(own)).not.toBeNull();
        expect(readArtifactBrowserMembership(own)).toBe(true);
    });

    it('excludes proven private opaque hints while retaining unresolved and readable unknown documents', () => {
        const locked = (id: string, kindHint?: string): DecryptedArtifact => ({ id, title: null, header: null, rawHeader: null,
            isDecrypted: false, storageMode: 'plain', headerVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
            ...(kindHint === undefined ? {} : { kindHint }), availability: { kind: 'locked', reason: 'invalid_stored_content' } });
        const rows = [locked('private', 'approval_request.v1'), locked('unknown'), locked('future-opaque', 'future.document.v9'),
            artifact('future-readable', { kind: 'future.document.v9' }), artifact('untyped', {})];
        expect(projectArtifactBrowserRows(rows, { query: '', kind: 'all', sort: 'title_asc' }).map(row => row.key))
            .toEqual(['unknown', 'future-opaque', 'future-readable', 'untyped']);
        expect(countArtifactBrowserKinds(rows).get('document')).toBe(4);
    });
    it.each(['approval_request.v1', 'target_action_approval.v1'])(
        'opens %s in the existing Home-qualified Inbox presenter and never previews replay custody', kind => {
        const header = { kind, title: 'Review request', serverId: 'local-profile', serverIdentityId: 'home:identity',
            excerpt: 'retained request envelope' };
        // This device does not have the asking Home; the authenticated read stamps the Home the row came from.
        const row = artifact('approval/id', header, { body: 'retained request envelope', sourceServerId: 'reading-home' });
        for (const candidate of [row, { ...row, body: undefined },
            { ...row, header: { title: 'Review request' }, rawHeader: header }]) {
            const route = new URL(resolveArtifactOpenRoute(candidate), 'https://app.test');
            expect(route.pathname).toBe('/inbox');
            expect(readInboxItemFocus(route.searchParams.get('item') ?? undefined))
                .toEqual({ kind: 'approval', serverId: 'reading-home', id: 'approval/id' });
            expect(classifyArtifactBrowserKind(candidate)).toBeNull();
            expect(readArtifactPreview(candidate)).toEqual({ kind: 'none' });
        }
        const legacy = new URL(resolveArtifactOpenRoute(artifact('legacy', { kind })), 'https://app.test');
        expect(readInboxItemFocus(legacy.searchParams.get('item') ?? undefined))
            .toEqual({ kind: 'approval', serverId: '', id: 'legacy' });
    });
    it('uses personal organization for every listed kind and ignores recipient header placement', () => {
        const folders = { v: 1 as const, folders: [{ id: 'mine', name: 'My library', parentId: null }],
            artifactHeadersById: { shared: { folderId: 'mine', tags: ['personal'] } } };
        const shared = artifact('shared', { kind: 'workflow-definition.v1', title: 'Shared workflow',
            folderId: 'someone-elses', tags: ['owner-only'] }, { access: 'view' });
        const received = artifact('received', { title: 'Received document', folderId: 'mine', tags: ['owner-only'] }, { access: 'edit' });
        const own = artifact('own', { kind: 'memory_doc.v1', title: 'Memory', folderId: 'mine', tags: ['legacy'] }, { access: 'owner' });
        const rows = projectArtifactBrowserRows([shared, received, own], { query: '', kind: 'all', sort: 'title_asc' }, { folders });
        expect(rows.map(row => [row.key, row.folderId, row.tags])).toEqual([
            ['own', 'mine', ['legacy']], ['received', null, []], ['shared', 'mine', ['personal']],
        ]);
        expect(projectArtifactBrowserRows([shared, received], { query: 'owner-only', kind: 'all', sort: 'title_asc' }, { folders })).toEqual([]);
        expect(projectArtifactBrowserRows([shared], { query: 'My library', kind: 'workflow', sort: 'title_asc' }, { folders }).map(row => row.key)).toEqual(['shared']);
        expect(shared.header?.folderId).toBe('someone-elses');
    });

    it('projects nested folders once and filters artifact leaves without losing their ancestors', () => {
        const folders = { v: 1 as const, folders: [
            { id: 'root', name: 'Engineering', parentId: null },
            { id: 'child', name: 'Reviews', parentId: 'root' },
            { id: 'empty', name: 'Empty', parentId: null },
        ], artifactHeadersById: { p: { folderId: 'child' }, w: { folderId: 'child' }, orphan: { folderId: 'deleted' } } };
        const artifacts = [artifact('p', { kind: 'prompt_doc.v2', title: 'Review' }),
            artifact('w', { kind: 'workflow-definition.v1', title: 'Workflow' }), artifact('orphan', { title: 'Loose' })];
        const tree = projectArtifactBrowserTree(artifacts, { query: '', kind: 'all', sort: 'title_asc' }, { folders });
        expect(tree.map(node => [node.key, node.parentKey, node.kind])).toEqual([
            ['folder:empty', null, 'branch'], ['folder:root', null, 'branch'], ['folder:child', 'folder:root', 'branch'],
            ['artifact:p', 'folder:child', 'leaf'], ['artifact:w', 'folder:child', 'leaf'], ['artifact:orphan', null, 'leaf'],
        ]);
        const filtered = projectArtifactBrowserTree(artifacts, { query: '', kind: 'prompt', sort: 'title_asc' }, { folders });
        expect(filtered.map(node => node.key)).toEqual(['folder:empty', 'folder:root', 'folder:child', 'artifact:p']);
        const onlyOtherKinds = projectArtifactBrowserTree(artifacts, { query: '', kind: 'board', sort: 'title_asc' }, { folders });
        expect(onlyOtherKinds.map(node => node.key)).toEqual(['folder:empty']);
        const organization = { folders, collapsedFolderIds: new Set(['root', 'child']) };
        const searched = projectArtifactBrowserTree(artifacts, { query: 'review', kind: 'prompt', sort: 'title_asc' }, organization);
        expect(searched.map(node => node.key)).toEqual(['folder:root', 'folder:child', 'artifact:p']);
        const collapsed = projectArtifactBrowserTree(artifacts, { query: '', kind: 'all', sort: 'title_asc' },
            organization);
        expect(collapsed.map(node => node.key)).toEqual(['folder:empty', 'folder:root', 'artifact:orphan']);
    });

    it('classifies each artifact once when building a filtered tree', () => {
        let headerReads = 0;
        const artifacts = Array.from({ length: 100 }, (_, index) => {
            const value = artifact(`artifact-${index}`, { kind: 'prompt_doc.v2', title: `Prompt ${index}` });
            const header = value.header;
            Object.defineProperty(value, 'header', { configurable: true, enumerable: true, get: () => {
                headerReads += 1;
                return header;
            } });
            return value;
        });
        projectArtifactBrowserTree(artifacts, { query: '', kind: 'prompt', sort: 'title_asc' }, {
            folders: { v: 1, folders: [{ id: 'empty', name: 'Empty', parentId: null }] },
        });
        // One measured projection reads two headers per prompt (kind and organization).
        // A second inventory projection doubles this work to four per prompt.
        expect(headerReads).toBeLessThanOrEqual(artifacts.length * 2);
    });

    it('keeps malformed retained folder topology visible without inventing a persistence repair', () => {
        const folders = { v: 1 as const, folders: [{ id: 'orphan', name: 'Orphan', parentId: 'missing' },
            { id: 'a', name: 'A', parentId: 'b' }, { id: 'b', name: 'B', parentId: 'a' }] };
        const tree = projectArtifactBrowserTree([], { query: '', kind: 'all', sort: 'title_asc' }, { folders });
        expect(tree.map(node => [node.key, node.parentKey])).toEqual([
            ['folder:a', null], ['folder:b', null], ['folder:orphan', null],
        ]);
        expect(folders.folders[0]?.parentId).toBe('missing');
    });

    it('keeps invalid legacy organization visible with a diagnostic beside valid neighbors', () => {
        const rows = projectArtifactBrowserRows([artifact('bad', { title: 'Bad', folderId: 3 }, { access: 'owner' }),
            artifact('good', { title: 'Good' })], { query: '', kind: 'all', sort: 'title_asc' }, { folders: { v: 1, folders: [] } });
        expect(rows.map(row => [row.key, row.folderId, row.organizationError])).toEqual([
            ['bad', null, 'invalid-stored-content'], ['good', null, undefined],
        ]);
    });

    it('does not infer private organization authority from an Artifact without access metadata', () => {
        const header = { title: 'Cached', folderId: 'owner-folder', tags: ['owner-tag'] };
        const rows = projectArtifactBrowserRows([artifact('unknown', header), artifact('owned', header, { access: 'owner' })],
            { query: '', kind: 'all', sort: 'title_asc' }, { folders: { v: 1, folders: [] } });
        expect(rows.map(row => [row.key, row.folderId, row.tags])).toEqual([
            ['unknown', null, []], ['owned', 'owner-folder', ['owner-tag']],
        ]);
    });

    it('does not expose legacy owned organization before the personal catalog is admitted', () => {
        const owned = artifact('owned', { title: 'Owned', folderId: 'legacy', tags: ['legacy-tag'] }, { access: 'owner' });
        const filter = { query: '', kind: 'all' as const, sort: 'title_asc' as const };
        expect(projectArtifactBrowserRows([owned], filter, { folders: null }).map(row => [row.folderId, row.tags]))
            .toEqual([[null, []]]);
        expect(projectArtifactBrowserRows([owned], { ...filter, query: 'legacy-tag' }, { folders: null })).toEqual([]);
        expect(projectArtifactBrowserRows([owned], filter).map(row => [row.folderId, row.tags])).toEqual([[null, []]]);
        expect(projectArtifactBrowserRows([owned], filter, { folders: { v: 1, folders: [] } }).map(row => [row.folderId, row.tags]))
            .toEqual([['legacy', ['legacy-tag']]]);
    });

    it('excludes both layout kinds through the shared kind policy while retaining documents', () => {
        const rows = [artifact('widget', { kind: 'widget-area-layout.v1' }), artifact('home', { kind: 'home-hub-layout.v1' }),
            artifact('approval', { kind: 'target_action_approval.v1' }), artifact('doc', { kind: 'text' }), artifact('old', {})];
        expect(projectArtifactBrowserRows(rows, { query: '', kind: 'all', sort: 'title_asc' }).map(row => row.key)).toEqual(['doc', 'old']);
    });
    it('previews the saved Board layout without live queries and prefers loaded owner data', () => {
        const { columns, columnSpan, rowSpan } = getWidgetSizeFootprintV1('workBoard', 'wide')!;
        const previewLayout = { mode: 'by_status', source: { sections: ['needs_you'], hasFilter: true, pickedCount: 2 },
            widgets: [{ title: 'Notes', size: 'wide', footprint: { columns, columnSpan, rowSpan }, position: { x: 24, y: 48 } }] };
        const header = { kind: 'work-board.v1', v: 1, title: 'Board', previewLayout };
        expect(readArtifactPreview(artifact('board', header))).toEqual({ kind: 'board', layout: previewLayout });
        expect(readArtifactPreview(artifact('board', { ...header, previewLayout: { ...previewLayout, widgets: [{ width: 3 }] } }))).toEqual({ kind: 'none' });
        expect(readArtifactPreview(artifact('board', header, { body: '{}' }))).toEqual({ kind: 'none' });
        expect(readArtifactPreview(artifact('board', header, { body: null }))).toEqual({ kind: 'none' });
        expect(readArtifactPreview(artifact('board', header, { body: { blobId: '00000000-0000-4000-8000-000000000001',
            mime: 'image/png', sizeBytes: 1, sha256: '0'.repeat(64) } }))).toEqual({ kind: 'none' });
        expect(readArtifactPreview(artifact('board', header, { body: JSON.stringify({ id: 'board', name: 'Board',
            mode: 'canvas', source: { picked: [] }, snap: true, positionsByItemRef: {}, pinnedInSessions: false }) })))
            .toEqual({ kind: 'board', layout: { mode: 'canvas', source: { sections: [], hasFilter: false, pickedCount: 0 }, widgets: [] } });
        expect(readArtifactPreview(artifact('old', { kind: 'work-board.v1', v: 1, title: 'Old' }))).toEqual({ kind: 'none' });
    });
    it('shows a saved Widget by its kind mark, never its stored definition as text', () => {
        const definition = JSON.stringify({ v: 1, id: 'daily-focus', sizeDeclaration: { default: 'wide' } });
        expect(classifyArtifactBrowserKind(artifact('widget', { kind: 'widget-definition.v1', title: 'Daily focus' }))).toBe('widget');
        for (const candidate of [
            artifact('widget', { kind: 'widget-definition.v1', title: 'Daily focus', excerpt: definition }),
            artifact('widget-loaded', { kind: 'widget-definition.v1', title: 'Daily focus' }, { body: definition }),
        ]) expect(readArtifactPreview(candidate)).toEqual({ kind: 'none' });
    });
    it('previews Workflow step labels from its saved header without fetching a body', () => {
        expect(readArtifactPreview(artifact('workflow', { kind: 'workflow-definition.v1', title: 'Morning triage',
            previewSteps: ['Read new issues', 'Label and dedupe', 'Ask before posting'] })))
            .toEqual({ kind: 'workflow', steps: [{ title: 'Read new issues' }, { title: 'Label and dedupe' }, { title: 'Ask before posting' }] });
        // A display-normalized kind must not give unknown stored metadata domain meaning.
        expect(readArtifactPreview(artifact('unknown', { kind: 'workflow-definition.v1', previewSteps: ['Wrong'] },
            { rawHeader: { kind: 'workflow-definition.v1 ', previewSteps: ['Wrong'] } }))).toEqual({ kind: 'none' });
        expect(readArtifactPreview(artifact('old-workflow', { kind: 'workflow-definition.v1', title: 'Old workflow' })))
            .toEqual({ kind: 'none' });
        const header = { kind: 'workflow-definition.v1', previewSteps: ['Displaced'] };
        const body = JSON.stringify({ kind: 'workflow-definition.v1', definition: { version: 1,
            defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            blocks: [{ kind: 'step', id: 'current', document: { text: 'Loaded step\nDetails', references: [], attachments: [] },
                input: [], result: { kind: 'text' } }] } });
        expect(readArtifactPreview(artifact('loaded', header, { body })))
            .toEqual({ kind: 'workflow', steps: [{ title: 'Loaded step' }] });
        const saved = JSON.parse(body);
        saved.future = true;
        saved.definition.future = true;
        saved.definition.blocks[0].future = true;
        expect(readArtifactPreview(artifact('additive', header, { body: JSON.stringify(saved) })))
            .toEqual({ kind: 'workflow', steps: [{ title: 'Loaded step' }] });
        saved.definition.blocks[0].document.text = 42;
        expect(readArtifactPreview(artifact('malformed', header, { body: JSON.stringify(saved) }))).toEqual({ kind: 'none' });
        expect(readArtifactPreview(artifact('invalid', header, { body: '{}' }))).toEqual({ kind: 'none' });
    });
    it('keeps HTML documents and bundles static in the grid, using only the exact stored kind', () => {
        const document = artifact('html', { kind: 'html', title: 'Interactive report', excerpt: '<script>fetch("/api")</script>' }, {
            body: '<h1>Report</h1><script>window.executed = true</script>',
        });
        const bundle = artifact('bundle', { kind: 'html', title: 'Bundled report' }, {
            body: { blobId: '00000000-0000-4000-8000-000000000001', mime: 'text/html', sizeBytes: 42, sha256: 'a'.repeat(64) },
        });
        expect(readArtifactPreview(document)).toEqual({ kind: 'html', name: 'Interactive report' });
        expect(readArtifactPreview(bundle)).toEqual({ kind: 'html', name: 'Bundled report' });
        expect(classifyArtifactBrowserKind(document)).toBe('document');
        expect(resolveArtifactOpenRoute(document)).toBe('/artifacts/html');
        const displayOnly = { ...document, rawHeader: { kind: 'html ', title: 'Interactive report' } };
        expect(readArtifactPreview(displayOnly).kind).toBe('markdown');
        expect(readArtifactPreview(artifact('file', { title: 'page.html', mime: 'text/html' }, { body: bundle.body })))
            .toEqual({ kind: 'file', name: 'page.html', mime: 'text/html', sizeBytes: 42 });
    });
    it('treats a binary reference as a typed file, never a stale text excerpt', () => {
        const reference = { blobId: '00000000-0000-4000-8000-000000000001', mime: 'application/pdf', sizeBytes: 42, sha256: 'a'.repeat(64) };
        expect(readArtifactPreview(artifact('pdf', { title: 'Report.pdf', excerpt: 'stale text' }, { body: reference })))
            .toEqual({ kind: 'file', name: 'Report.pdf', mime: 'application/pdf', sizeBytes: 42 });
    });
    it('classifies binary references with the existing file viewer kinds', () => {
        const pdf = artifact('pdf-kind', { title: 'Report.pdf', mime: 'application/pdf' }, { body: {
            blobId: '00000000-0000-4000-8000-000000000001', mime: 'application/pdf', sizeBytes: 42, sha256: 'a'.repeat(64),
        } });
        const image = artifact('image-kind', { title: 'Hero.png', mime: 'image/png' }, { body: {
            blobId: '00000000-0000-4000-8000-000000000002', mime: 'image/png', sizeBytes: 42, sha256: 'b'.repeat(64),
        } });
        const file = artifact('file-kind', { title: 'Archive.zip', mime: 'application/zip' }, { body: {
            blobId: '00000000-0000-4000-8000-000000000003', mime: 'application/zip', sizeBytes: 42, sha256: 'c'.repeat(64),
        } });
        expect([pdf, image, file].map(classifyArtifactBrowserKind)).toEqual(['pdf', 'image', 'file']);
        expect([...countArtifactBrowserKinds([pdf, image, file])]).toEqual([['pdf', 1], ['image', 1], ['file', 1]]);
        expect(classifyArtifactBrowserKind({ ...pdf, body: undefined })).toBe('pdf');
        expect(classifyArtifactBrowserKind(artifact('json', { mime: 'application/json', excerpt: '{\"hello\":true}' }))).toBe('document');
        expect(projectArtifactBrowserRows([pdf, image, file], { query: '', kind: 'pdf', sort: 'title_asc' }).map(row => row.key))
            .toEqual(['pdf-kind']);
    });
    it('lists ordinary kinds, opens each in its own owner, and leaves approvals and drafts out', () => {
        const note = artifact('n1', { title: 'Root cause' });
        const prompt = artifact('p1', { kind: 'prompt_doc.v2', title: 'Code review' });
        const board = artifact('b1', { kind: 'work-board.v1', title: 'Q4 launch' });
        const workflow = artifact('w1', { kind: 'workflow-definition.v1', title: 'Morning triage' });
        const profile = artifact('lp1', { kind: 'launch-profile.v1', title: 'Fast', profileId: 'profile-7' });
        const memory = artifact('m1', { kind: 'memory_doc.v1', title: 'Bot memory' });
        const approval = artifact('ap1', { kind: 'approval_request.v1', title: 'Approve deploy' });
        const draft = artifact('d1', { title: 'Draft' }, { draft: true });

        expect([note, prompt, board, workflow, profile, memory, approval, draft].map(classifyArtifactBrowserKind))
            .toEqual(['document', 'prompt', 'board', 'workflow', 'launchProfile', 'memory', null, null]);
        expect(resolveArtifactOpenRoute(note)).toBe('/artifacts/n1');
        expect(resolveArtifactOpenRoute(prompt)).toBe('/settings/prompts/docs/p1');
        expect(resolveArtifactOpenRoute(board)).toBe('/boards/b1');
        expect(resolveArtifactOpenRoute(workflow)).toBe('/workflows/w1');
        expect(resolveArtifactOpenRoute(profile)).toBe('/settings/profiles/profile-7');
        expect(resolveArtifactOpenRoute(memory)).toBe('/settings/prompts/memory/m1');
        // A kind this host does not know is still an ordinary document, opened in the Artifacts view.
        expect(resolveArtifactOpenRoute(artifact('x1', { kind: 'published.v1', title: 'Report' }))).toBe('/artifacts/x1');
    });

    it('filters by kind and title and orders by the chosen sort', () => {
        const rows = [
            artifact('a', { title: 'Beta notes' }, { updatedAt: 30, createdAt: 1 }),
            artifact('b', { title: 'alpha plan' }, { updatedAt: 10, createdAt: 3 }),
            artifact('c', { kind: 'work-board.v1', title: 'Gamma board' }, { updatedAt: 20, createdAt: 2 }),
            artifact('d', { kind: 'approval_request.v1', title: 'Alpha approval' }, { updatedAt: 99, createdAt: 9 }),
        ];
        const keys = (filter: Parameters<typeof projectArtifactBrowserRows>[1]) => projectArtifactBrowserRows(rows, filter).map((row) => row.key);
        expect(keys({ query: '', kind: 'all', sort: 'updated_desc' })).toEqual(['a', 'c', 'b']);
        expect(keys({ query: '', kind: 'all', sort: 'created_desc' })).toEqual(['b', 'c', 'a']);
        expect(keys({ query: '', kind: 'all', sort: 'title_asc' })).toEqual(['b', 'a', 'c']);
        expect(keys({ query: 'ALPHA', kind: 'all', sort: 'updated_desc' })).toEqual(['b']);
        expect(keys({ query: '', kind: 'board', sort: 'updated_desc' })).toEqual(['c']);
        expect([...countArtifactBrowserKinds(rows)]).toEqual([['document', 2], ['board', 1]]);
    });

    it('lists by default only what lives in Artifacts; every other kind stays one filter or search away (owner 11-16)', () => {
        const rows = [
            artifact('doc', { title: 'Plan' }),
            artifact('pdf', { title: 'Spec.pdf', mime: 'application/pdf' }),
            artifact('received', { title: 'Their notes' }, { access: 'view' }),
            artifact('workflow', { kind: 'workflow-definition.v1', title: 'Morning triage' }),
            artifact('shared-workflow', { kind: 'workflow-definition.v1', title: 'Shared triage' }, { access: 'view' }),
            artifact('prompt', { kind: 'prompt_doc.v2', title: 'Code review' }),
            artifact('shared-prompt', { kind: 'prompt_doc.v2', title: 'Shared review' }, { access: 'view' }),
            artifact('board', { kind: 'work-board.v1', title: 'Q4 launch' }),
            artifact('role', { kind: 'role.v1', title: 'Reviewer' }),
            artifact('profile', { kind: 'launch-profile.v1', title: 'Fast', profileId: 'profile-7' }),
            // A launch profile without its profile opens in the Artifacts view, so Artifacts is where it lives.
            artifact('orphan-profile', { kind: 'launch-profile.v1', title: 'Orphan' }),
            // Nothing lists memories (each opens as its own page), so Artifacts stays where they are found.
            artifact('memory', { kind: 'memory_doc.v1', title: 'Bot memory' }),
            artifact('shared-memory', { kind: 'memory_doc.v1', title: 'Team memory' }, { access: 'view' }),
            artifact('locked', null, { isDecrypted: false } as Partial<DecryptedArtifact>),
        ];
        const keys = (filter: Partial<Parameters<typeof projectArtifactBrowserRows>[1]>) => projectArtifactBrowserRows(rows,
            { query: '', kind: 'home', sort: 'title_asc', ...filter }).map(row => row.key).sort();
        expect(keys({})).toEqual(['doc', 'locked', 'memory', 'orphan-profile', 'pdf', 'received', 'shared-memory']);
        // The kind filter still reaches each one, and All shows the whole library.
        expect(keys({ kind: 'workflow' })).toEqual(['shared-workflow', 'workflow']);
        expect(keys({ kind: 'prompt' })).toEqual(['prompt', 'shared-prompt']);
        expect(keys({ kind: 'all' })).toHaveLength(rows.length);
        // Search finds everything, whatever lives elsewhere.
        expect(keys({ query: 'triage' })).toEqual(['shared-workflow', 'workflow']);
        expect(keys({ query: 'review' })).toEqual(['prompt', 'role', 'shared-prompt']);
        // A folder holding only kinds that live elsewhere is left out of the default tree; an empty one stays a place to file into.
        const folders = { v: 1 as const, folders: [{ id: 'f-flows', name: 'Flows', parentId: null }, { id: 'f-empty', name: 'Empty', parentId: null }],
            artifactHeadersById: { workflow: { folderId: 'f-flows' } } };
        const tree = projectArtifactBrowserTree(rows, { query: '', kind: 'home', sort: 'title_asc' }, { folders });
        expect(tree.filter(node => node.kind === 'branch').map(node => node.key)).toEqual(['folder:f-empty']);
    });

    it('counts only listed artifacts as saved since a moment, so today never exceeds the total', () => {
        const rows = [
            artifact('old', { title: 'Old notes' }, { createdAt: 5 }),
            artifact('new', { title: 'New notes' }, { createdAt: 50 }),
            artifact('hidden', { kind: 'approval_request.v1', title: 'Approval' }, { createdAt: 60 }),
            artifact('draft', { title: 'Draft' }, { createdAt: 70, draft: true }),
        ];
        expect(countArtifactBrowserSavedSince(rows, 10)).toBe(1);
    });

    it('uses raw storage kind rather than normalized display kind for the canonical open target', () => {
        const row = artifact('unknown', { kind: 'workflow-definition.v1', title: 'Unknown document' }, {
            rawHeader: { kind: 'workflow-definition.v1 ', title: 'Unknown document' },
        });
        expect(classifyArtifactBrowserKind(row)).toBe('document');
        expect(resolveArtifactOpenRoute(row)).toBe('/artifacts/unknown');
        // Display-only legacy rows retain their existing presentation until a full read refreshes them.
        expect(resolveArtifactOpenRoute(artifact('workflow', { kind: 'workflow-definition.v1', title: 'Workflow' })))
            .toBe('/workflows/workflow');
    });

    it('reads source only from opened private revision metadata, never from public headers', () => {
        const source = { sessionId: 's1', machineId: 'm1', path: 'src/relay.ts', runId: 'r1', sha: 'a'.repeat(64) };
        expect(readArtifactProvenance(artifact('a', { title: 'x' }, { provenance: { savedBy: { kind: 'person', accountId: 'owner' }, source } }))).toEqual(source);
        expect(readArtifactProvenance(artifact('public', { title: 'x', source }))).toBeNull();
        expect(readArtifactProvenance(artifact('b', { title: 'x', source: { sessionId: 's1', path: 'p' } }))).toBeNull();
        expect(readArtifactProvenance(artifact('c', { title: 'x' }))).toBeNull();
    });

    it('previews the loaded body, as code when its source is code, else the header excerpt, else nothing', () => {
        const code = artifact('a', { title: 'Published output' }, { body: 'export const x = 1;', provenance: {
            savedBy: { kind: 'person', accountId: 'owner' }, source: { sessionId: 's', machineId: 'm', path: 'src/relayHandshake.ts', sha: 'a'.repeat(64) },
        } });
        expect(readArtifactPreview(code)).toEqual({ kind: 'code', text: 'export const x = 1;', language: 'TypeScript' });
        expect(readArtifactPreview(artifact('b', { title: 'Notes' }, { body: '# Notes\nFirst lines' }))).toEqual({ kind: 'markdown', text: 'First lines' });
        expect(readArtifactPreview(artifact('c', { title: 'Notes', excerpt: 'First lines' }))).toEqual({ kind: 'markdown', text: 'First lines' });
        expect(readArtifactPreview(artifact('d', { title: 'hero.png', mime: 'image/png' }))).toEqual({ kind: 'image', name: 'hero.png' });
        expect(readArtifactPreview(artifact('e', { title: 'Empty' }))).toEqual({ kind: 'none' });
        // A bounded preview must not expose half of a UTF-16 surrogate pair.
        const atBoundary = `${'a'.repeat(599)}😀tail`;
        expect(readArtifactPreview(artifact('f', { title: 'Unicode' }, { body: atBoundary })))
            .toEqual({ kind: 'markdown', text: 'a'.repeat(599) });
        expect(readArtifactPreview(artifact('g', { title: 'Unicode', excerpt: atBoundary })))
            .toEqual({ kind: 'markdown', text: 'a'.repeat(599) });
    });

    it('never repeats the card title as the preview heading: a document opening on its own title previews what follows (owner 11-11 Artifacts 03)', () => {
        expect(readArtifactPreview(artifact('guide', { title: 'Happier guide' }, { body: '\n#  happier Guide \nYou are Happier.\n## Work with the person' })))
            .toEqual({ kind: 'markdown', text: 'You are Happier.\n## Work with the person' });
        const prompt = deriveArtifactExcerptV1(JSON.stringify({ v: 1, markdown: '# Happier guide\nYou are Happier.', createdAtMs: 1, updatedAtMs: 2 }));
        expect(readArtifactPreview(artifact('prompt', { kind: 'prompt_doc.v2', title: 'Happier guide', excerpt: prompt })))
            .toEqual({ kind: 'markdown', text: 'You are Happier.' });
        // Another heading, or the title said in prose, is the document's own content and stays.
        expect(readArtifactPreview(artifact('other', { title: 'Notes' }, { body: '# Release notes\nNotes for 0.3' })))
            .toEqual({ kind: 'markdown', text: '# Release notes\nNotes for 0.3' });
        expect(readArtifactPreview(artifact('only-title', { title: 'Notes' }, { body: '# Notes' }))).toEqual({ kind: 'none' });
    });

    it('never prints a stored record as prose: an unknown kind previews nothing, a document of JSON previews as code', () => {
        for (const text of ['{"sourceIntent":{"kind":"stored","contentRevision":1', '{ "name": "env" }', '[{"a":1}]', '["a"]']) {
            expect(readArtifactPreview(artifact('future', { kind: 'future.document.v9', excerpt: text }))).toEqual({ kind: 'none' });
            expect(readArtifactPreview(artifact('excerpt', { title: 'Environment', excerpt: text }))).toEqual({ kind: 'code', text, language: 'JSON' });
            expect(readArtifactPreview(artifact('body', { title: 'Environment' }, { body: text }))).toEqual({ kind: 'code', text, language: 'JSON' });
        }
        // Nothing to read in an empty record, and a future kind's prose is still prose.
        for (const text of ['{}', '[]', ' { } ']) expect(readArtifactPreview(artifact('empty', { title: 'Environment' }, { body: text }))).toEqual({ kind: 'none' });
        expect(readArtifactPreview(artifact('future-prose', { kind: 'future.document.v9', excerpt: 'First lines' }))).toEqual({ kind: 'markdown', text: 'First lines' });
        expect(readArtifactPreview(artifact('file', { title: 'package.json' }, { body: '{"name":"app"}' })))
            .toEqual({ kind: 'code', text: '{"name":"app"}', language: 'JSON' });
        for (const text of ['{placeholder} goes in the header', '[Link](https://example.test) to the plan'])
            expect(readArtifactPreview(artifact('prose', { title: 'Notes' }, { body: text }))).toEqual({ kind: 'markdown', text });
    });

    it('previews a saved .csv as a table, also from an excerpt that was cut inside a quote', () => {
        const table = { kind: 'table', headers: ['Product', 'Price'], rows: [['Mug, tall', '€24.00']], alignments: ['default', 'right'] };
        expect(readArtifactPreview(artifact('prices', { title: 'Prices', mime: 'text/csv' }, { body: 'Product,Price\n"Mug, tall",€24.00\n' }))).toEqual(table);
        expect(readArtifactPreview(artifact('prices', { title: 'prices.csv', excerpt: 'Product;Price\n"Mug, tall";€24.00\n"Bow' })))
            .toMatchObject({ kind: 'table', headers: table.headers, rows: [...table.rows, ['Bow']] });
    });

    it('recovers authored text from an excerpt the header clip cut inside its stored envelope', () => {
        const markdown = `# Review\nCheck "the" contract.\n${'word '.repeat(300)}`;
        const prompt = deriveArtifactExcerptV1(JSON.stringify({ v: 1, markdown, createdAtMs: 1, updatedAtMs: 2 }));
        const preview = readArtifactPreview(artifact('prompt', { kind: 'prompt_doc.v2', excerpt: prompt }));
        expect(preview.kind).toBe('markdown');
        expect(preview.kind === 'markdown' && preview.text.startsWith('# Review\nCheck "the" contract.\nword')).toBe(true);
        const instructions = `Find regressions.\n${'word '.repeat(300)}`;
        const role = deriveArtifactExcerptV1(JSON.stringify({ name: 'Reviewer', instructions, runsAs: { kind: 'session' } }));
        const rolePreview = readArtifactPreview(artifact('role', { kind: 'role.v1', excerpt: role }));
        expect(rolePreview.kind === 'markdown' && rolePreview.text.startsWith('Find regressions.\nword')).toBe(true);
        const roleWithInstructionList = deriveArtifactExcerptV1(JSON.stringify({ name: 'Reviewer',
            instructions: [{ kind: 'inline', id: 'review-brief', text: instructions, scope: 'session' }], runsAs: { kind: 'session' } }));
        const currentRolePreview = readArtifactPreview(artifact('role-list', { kind: 'role.v1', excerpt: roleWithInstructionList }));
        expect(currentRolePreview.kind === 'markdown' && currentRolePreview.text.startsWith('Find regressions.\nword')).toBe(true);
        // A clip can land inside an escape: the partial escape is dropped, never printed or thrown on.
        for (const tail of ['\\', '\\u00', '\\n'.slice(0, 1)])
            expect(readArtifactPreview(artifact('escape', { kind: 'prompt_doc.v2', excerpt: `{"v":1,"markdown":"Plan${tail}` })))
                .toEqual({ kind: 'markdown', text: 'Plan' });
        const facts = deriveArtifactExcerptV1(JSON.stringify({ v: 1, index: [{ id: 'a', text: 'Prefers pnpm' }, { id: 'b', text: `Uses ${'x'.repeat(700)}` }] }));
        const memory = readArtifactPreview(artifact('memory', { kind: 'memory_doc.v1', excerpt: facts }));
        expect(memory.kind === 'markdown' && memory.text.startsWith('- Prefers pnpm\n- Uses x')).toBe(true);
    });

    it('omits archived Memory facts even when the excerpt ends inside one', () => {
        const fact = (id: string, text: string) => ({ id, text, createdAtMs: 1, sourceSessionRef: null });
        const topics = [{ title: MEMORY_ARCHIVE_TOPIC_TITLE_V1, summary: MEMORY_ARCHIVE_TOPIC_SUMMARY_V1,
            facts: [fact('old', `Forgotten ${'x'.repeat(700)}`)] }];
        const text = 'Keeps "]" and "index": [ inside a fact';
        const withActiveFact = deriveArtifactExcerptV1(JSON.stringify({ v: 1, index: [fact('kept', text)], topics }));
        expect(readArtifactPreview(artifact('active-memory', { kind: 'memory_doc.v1', excerpt: withActiveFact })))
            .toEqual({ kind: 'markdown', text: `- ${text}` });
        for (const body of [
            { v: 1, index: [], topics },
            { v: 1, topics, index: [fact('new', 'Not in the excerpt')] },
        ]) {
            const excerpt = deriveArtifactExcerptV1(JSON.stringify(body));
            expect(readArtifactPreview(artifact('memory', { kind: 'memory_doc.v1', excerpt }))).toEqual({ kind: 'none' });
        }
    });

    it('previews a Widget or launch profile by what it says it is for, and by its mark when it says nothing', () => {
        const widget = JSON.stringify({ v: 1, id: 'focus', name: 'Daily focus', description: 'What to do first today.', body: { kind: 'html' } });
        expect(readArtifactPreview(artifact('w', { kind: 'widget-definition.v1', excerpt: widget }))).toEqual({ kind: 'markdown', text: 'What to do first today.' });
        expect(readArtifactPreview(artifact('w2', { kind: 'widget-definition.v1' }, { body: widget }))).toEqual({ kind: 'markdown', text: 'What to do first today.' });
        const profile = JSON.stringify({ kind: 'launch-profile.v1', profile: { id: 'fast', name: 'Fast', description: 'Quick edits on the cheap model.' }, secretBindings: {} });
        expect(readArtifactPreview(artifact('p', { kind: 'launch-profile.v1', excerpt: profile }))).toEqual({ kind: 'markdown', text: 'Quick edits on the cheap model.' });
        expect(readArtifactPreview(artifact('p2', { kind: 'launch-profile.v1', excerpt: '{"kind":"launch-profile.v1","profile":{"id":"fast"' }))).toEqual({ kind: 'none' });
    });

    it('previews authored Prompt and Role text rather than their stored JSON envelopes', () => {
        const prompt = JSON.stringify({ v: 1, markdown: '# Review\nCheck the changed contract.', createdAtMs: 1, updatedAtMs: 2 });
        const role = JSON.stringify({ name: 'Reviewer', instructions: 'Find reachable regressions.', runsAs: { kind: 'session' },
            workspaceWrites: 'deny', secondOpinion: 'off', enabled: true });
        const instructions = [{ kind: 'inline', id: 'regressions', text: 'Find reachable regressions.', scope: 'session' },
            { kind: 'reference', id: 'guide', ref: { kind: 'doc', artifactId: 'shared-guide' }, enabled: true, scope: 'user_prompt' },
            { kind: 'inline', id: 'evidence', text: 'Include supporting evidence.', scope: 'session' }];
        const currentRole = JSON.stringify({ name: 'Reviewer', instructions, runsAs: { kind: 'session' },
            workspaceWrites: 'deny', secondOpinion: 'off', enabled: true });
        for (const [kind, body, text] of [['prompt_doc.v2', prompt, '# Review\nCheck the changed contract.'],
            ['role.v1', role, 'Find reachable regressions.'],
            ['role.v1', currentRole, 'Find reachable regressions.\nInclude supporting evidence.']] as const) {
            const header = { kind, excerpt: 'stale envelope' };
            expect(readArtifactPreview(artifact(kind, header, { body }))).toEqual({ kind: 'markdown', text });
            expect(readArtifactPreview(artifact(kind, { kind, excerpt: body }))).toEqual({ kind: 'markdown', text });
            expect(readArtifactPreview(artifact(kind, header, { body: '{}' }))).toEqual({ kind: 'none' });
            expect(readArtifactPreview(artifact(kind, { kind, excerpt: body.slice(0, 5) }))).toEqual({ kind: 'none' });
            expect(readArtifactPreview(artifact(kind, { kind, excerpt: body }, { body: null }))).toEqual({ kind: 'none' });
            expect(readArtifactPreview(artifact(kind, header, { body: JSON.stringify({ ...JSON.parse(body), future: true }) })))
                .toEqual({ kind: 'markdown', text });
        }
        expect(readArtifactPreview(artifact('empty', { kind: 'prompt_doc.v2' }, {
            body: JSON.stringify({ v: 1, markdown: '', createdAtMs: 1, updatedAtMs: 2 }),
        }))).toEqual({ kind: 'none' });
        // An ordinary document holding the same bytes stays that document: it is never reinterpreted as a Prompt.
        expect(readArtifactPreview(artifact('document', { title: 'Stored example' }, { body: prompt })))
            .toEqual({ kind: 'code', text: prompt, language: 'JSON' });
    });

    it('previews what a memory remembers and a skill says, never their stored envelopes', () => {
        const fact = (id: string, text: string) => ({ id, text, createdAtMs: 1, sourceSessionRef: null });
        const memory = JSON.stringify({ v: 1, index: [fact('f1', 'Releases ship from release/0.3.'), fact('f2', 'Ana reviews sync.')],
            topics: [{ title: 'archive', summary: 'Expired, replaced and forgotten facts.', facts: [fact('f0', 'Old rule.')] }] });
        expect(readArtifactPreview(artifact('memory', { kind: 'memory_doc.v1', title: 'Account memory' }, { body: memory })))
            .toEqual({ kind: 'markdown', text: '- Releases ship from release/0.3.\n- Ana reviews sync.' });
        expect(readArtifactPreview(artifact('memory', { kind: 'memory_doc.v1', title: 'Account memory' }, {
            body: JSON.stringify({ v: 1, index: [], topics: [] }) }))).toEqual({ kind: 'none' });
        const skill = '# API style guide\nPrefer plain nouns.';
        const bundle = JSON.stringify({ v: 1, createdAtMs: 1, updatedAtMs: 2, entries: [
            { path: 'scripts/check.sh', contentBase64: btoa('echo ok'), contentKind: 'utf8' },
            { path: 'SKILL.md', contentBase64: btoa(skill), contentKind: 'utf8' },
        ] });
        // The card's title already names the skill: its preview starts after a heading that repeats it.
        expect(readArtifactPreview(artifact('skill', { kind: 'prompt_bundle.v2', title: 'API style guide', bundleSchemaId: 'skills' }, { body: bundle })))
            .toEqual({ kind: 'markdown', text: 'Prefer plain nouns.' });
        expect(readArtifactPreview(artifact('skill', { kind: 'prompt_bundle.v2', title: 'API style guide', excerpt: bundle.slice(0, 40) })))
            .toEqual({ kind: 'none' });
    });

    it('never previews a launch profile\'s stored envelope as document text', () => {
        const stored = JSON.stringify({ kind: 'launch-profile.v1', v: 2, profile: { id: 'p1', name: 'Fast reviewer' } });
        expect(readArtifactPreview(artifact('lp', { kind: 'launch-profile.v1', title: 'Fast reviewer', profileId: 'p1', excerpt: stored.slice(0, 60) })))
            .toEqual({ kind: 'none' });
        expect(readArtifactPreview(artifact('lp', { kind: 'launch-profile.v1', title: 'Fast reviewer', profileId: 'p1' }, { body: stored })))
            .toEqual({ kind: 'none' });
    });
});
