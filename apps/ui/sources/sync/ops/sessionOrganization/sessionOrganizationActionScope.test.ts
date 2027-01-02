import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CreateOrUpdateSessionOrganizationTagRequestSchema, SessionOrganizationFolderWriteRequestSchema,
    ReorderSessionOrganizationRequestSchema, SetSessionFolderAssignmentRequestSchema, MutateSessionTagAssignmentsRequestSchema} from '@happier-dev/protocol/sessions/organization/mutations';
import {
    type SessionOrganizationFolder} from '@happier-dev/protocol/sessions/organization/folders';
import { type SessionOrganizationTag } from '@happier-dev/protocol/sessions/organization/tags';
import { SessionOrganizationBatchRequestV1Schema, type SessionOrganizationBatchOpV1 } from '@happier-dev/protocol/sessions/organization/batch';
import { SESSION_ORGANIZATION_MAX_SCOPED_SNAPSHOT_IDS } from '@happier-dev/protocol/sessions/organization/constants';
import { makeToolCall, pressTestInstanceAsync, renderScreen } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createSectionSnapshotResponseFixture } from '@/dev/testkit/fixtures/sessionFolderTree';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';

// Network and device credentials are the genuine boundaries; encryption-mode
// admission, the organization owner, and its store projection remain real.
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
// Charge the real executor graph's cold transform to collection, not an operation timeout.
await import('@/sync/ops/actions/defaultActionExecutor');
const { ToolView } = await import('@/components/tools/shell/views/ToolView');
const { AppSessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/appSessionTranscriptSource');
const { settingsDefaults } = await import('@/sync/domains/settings/settings');
beforeEach(async () => { await home.reset(); });

/** The Home's batch route: each named Session is answered by the fake for the batch's op kind. */
function batchAnswer(
    answers: Readonly<Partial<Record<SessionOrganizationBatchOpV1['kind'], (sessionId: string, request: unknown) => unknown>>>,
    respondAfter?: Promise<void>,
) {
    return { select: (input: unknown) => {
        const { sessionIds, op } = SessionOrganizationBatchRequestV1Schema.parse(input);
        const answer = answers[op.kind];
        if (!answer) throw new Error(`Unexpected organization batch ${op.kind}`);
        return { body: { results: sessionIds.map(sessionId => ({ sessionId, ok: true, result: answer(sessionId, op.request) })) },
            ...(respondAfter ? { respondAfter } : {}) };
    } };
}
const BATCH_ROUTE = 'POST /v2/session-organization/batch';
afterEach(() => standardCleanup());

describe('Session organization Action scope', () => {
    it('sends an opaque tag key and encrypted display for an App Agent', async () => {
        const { createLegacyAccountEncryptionCurrentnessFixture } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
        const accountId = 'account-encrypted-tag';
        const secret = new Uint8Array(32).fill(7);
        const credentials = { token: createAccountTokenForTests(accountId), secret: Buffer.from(secret).toString('base64url') };
        const serverId = await home.addHome({ name: 'Encrypted tags', serverUrl: 'https://encrypted-tags.example',
            accountId, accountEncryptionMode: 'e2ee', credentials });
        home.answer(serverId, '/v1/account/encryption/currentness', { body: createLegacyAccountEncryptionCurrentnessFixture({ secret }) });
        home.answer(serverId, 'GET /v2/session-organization', { body: { snapshot: {
            schemaVersion: 1, version: 1, pins: [], folders: [], folderAssignments: [], orderEntries: [], labels: [], tags: [], tagAssignments: [],
        } } });
        const writes: unknown[] = [];
        home.answer(serverId, 'POST /v2/session-organization/tags', { select: input => {
            writes.push(input);
            const request = CreateOrUpdateSessionOrganizationTagRequestSchema.parse(input);
            return { body: { tag: { ...request, archivedAt: null, createdAt: 1, updatedAt: 1 } } };
        } });
        const { scopedHomeActionExecutor } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
        const result = await scopedHomeActionExecutor({ serverId, accountId })('session.tags.create',
            { name: 'Private tag label', tagKey: 'private-app-key', sortKey: 'private-app-order' },
            { serverId, surface: 'agent', authority: 'account_automation' });
        expect(result).toMatchObject({ ok: true, result: { tag: { display: { t: 'plain', v: { label: 'Private tag label' } } } } });
        expect(writes).toHaveLength(1);
        const write = CreateOrUpdateSessionOrganizationTagRequestSchema.parse(writes[0]);
        expect(write).toMatchObject({ tagId: expect.stringMatching(/^tag_/), tagKey: write.tagId, sortKey: null, display: { t: 'encrypted' } });
        expect(JSON.stringify(write)).not.toMatch(/Private tag label|private-app-key|private-app-order/);
    });
    it('mutates resource space membership only on the admitted Home and reports endpoint refusal', async () => {
        const accountId = 'account-resource-spaces';
        const serverId = await home.addHome({ name: 'Resource spaces', serverUrl: 'https://resource-spaces.example', accountId });
        const { ResourceSpaceMembershipMutationV1Schema } = await import('@happier-dev/protocol/collections/spaces/resourceSpaceMembershipV1');
        let assignedSpace: string | null = null;
        home.answer(serverId, 'POST /v2/session-organization/resource-space-memberships', { select: input => {
            const request = ResourceSpaceMembershipMutationV1Schema.parse(input);
            if (request.operation === 'add') assignedSpace = request.spaceId;
            return { body: { changed: true } };
        } });
        const { scopedHomeActionExecutor } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
        const execute = scopedHomeActionExecutor({ serverId, accountId });
        const context = { serverId, surface: 'ui' as const, authority: 'present_user' as const };
        const input = { resourceKind: 'artifact', resourceId: 'review-one', operation: 'add', spaceId: 'release' };
        expect(await execute('collection.space.membership.set', input, context)).toMatchObject({ ok: true, result: { changed: true } });
        expect(assignedSpace).toBe('release');
        assignedSpace = null;
        expect(await scopedHomeActionExecutor({ serverId, accountId: 'another-account' })(
            'collection.space.membership.set', input, context)).toMatchObject({ ok: false, errorCode: 'action_account_scope_changed' });
        expect(assignedSpace).toBeNull();
        home.answer(serverId, 'POST /v2/session-organization/resource-space-memberships', { status: 403, body: { error: 'Forbidden' } });
        expect(await execute('collection.space.membership.set', input, context)).toMatchObject({ ok: false });
        expect(assignedSpace).toBeNull();
    });

    it.each([
        ['session.folders.create', { name: 'Launch', icon: null }, 'POST /v2/session-organization/folders'],
        ['session.folders.delete', { folderId: 'launch' }, 'DELETE /v2/session-organization/folders/launch'],
    ] as const)('says the Home could not be reached when %s gets no answer', async (actionId, input, route) => {
        const accountId = 'account-offline-folders';
        const serverId = await home.addHome({ name: 'Offline folders', serverUrl: 'https://offline-folders.example', accountId });
        home.answer(serverId, 'GET /v2/session-organization', { dispatchThenFail: true });
        home.answer(serverId, route, { dispatchThenFail: true });
        const { scopedHomeActionExecutor } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
        expect(await scopedHomeActionExecutor({ serverId, accountId })(actionId, input,
            { serverId, surface: 'ui', authority: 'present_user' })).toMatchObject({ ok: false, errorCode: 'server_unreachable' });
        expect(home.requests.some(request => request.path.startsWith('/v2/session-organization'))).toBe(true);
    });

    it('keeps Review space members on a refused removal and completes deletion if cleanup fails', async () => {
        const accountId = 'account-delete-review-space';
        const serverId = await home.addHome({ name: 'Review spaces', serverUrl: 'https://delete-review-space.example', accountId });
        const { invokeCollectionSpaceSetting } = await import('@/components/settings/session/collectionSpaceSettings');
        const { createDefaultCollectionSpaceV1, getDefaultCollectionSpaceIdV1, resolveCollectionSpaceSelectionV1, resolveCollectionSpacesV1 } = await import('@happier-dev/protocol/collections/spaces/collectionSpacesV1');
        const { readCollectionSpaceId, readCollectionSpaceSelection, selectCollectionSpace } = await import('@/sync/domains/session/listing/sessionListSpaces');
        const { accountSettingsScopeKeySuffix } = await import('@/sync/domains/settings/scope/accountSettingsScope');
        const { settingsParse, applySettings } = await import('@/sync/domains/settings/settings');
        const { scopedHomeActionExecutor } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
        const execute = scopedHomeActionExecutor({ serverId, accountId });
        const space = { ...createDefaultCollectionSpaceV1('review'), id: 'review-release' };
        let settings = settingsParse({ collectionSpacesV1: { v: 1, spaces: [space] } });
        const scope = { serverId, accountId };
        const scopeKey = accountSettingsScopeKeySuffix(scope);
        const refusal = new Error('Review space definition write refused');
        let refuseRemoval = true;
        selectCollectionSpace(scope, 'review', space.id);
        const selectedSpace = () => resolveCollectionSpaceSelectionV1(readCollectionSpaceSelection(scopeKey, 'review'),
            scopeKey, 'review', resolveCollectionSpacesV1(settings.collectionSpacesV1, 'review'), { authoritative: true });
        const context: import('@/components/settings/catalog/settingDeclarations').SettingOperationContext = {
            accountScope: { serverId, accountId }, isCurrent: () => true,
            actionContext: { serverId, surface: 'agent', authority: 'account_automation' },
            input: { kind: 'collection_space', entityKind: 'review', mutation: { op: 'delete', spaceId: space.id } },
            readSettings: async () => settings,
            mutateSettings: async mutate => {
                const patch = mutate(settings);
                if (refuseRemoval) throw refusal;
                settings = applySettings(settings, patch ?? {});
            },
            services: { executeSettingsOwnerAction: request => execute(request.actionId, request.input, request.context) },
        };
        const members = new Set(['review-one']);
        home.answer(serverId, 'POST /v2/session-organization/resource-space-memberships', { select: () => {
            members.clear();
            return { body: { changed: true } };
        } });
        await expect(invokeCollectionSpaceSetting('review', context)).rejects.toBe(refusal);
        expect(settings.collectionSpacesV1.spaces).toEqual([space]);
        expect(members).toEqual(new Set(['review-one']));
        expect(selectedSpace()).toBe(space.id);

        refuseRemoval = false;
        home.answer(serverId, 'POST /v2/session-organization/resource-space-memberships', {
            status: 403, body: { error: 'Forbidden' },
        });
        expect(await invokeCollectionSpaceSetting('review', context)).toMatchObject({ status: 'completed' });
        expect(members).toEqual(new Set(['review-one']));
        expect(settings.collectionSpacesV1.spaces).toEqual([]);
        expect(selectedSpace()).toBe(getDefaultCollectionSpaceIdV1('review'));
        expect(readCollectionSpaceId(scopeKey, 'review')).toBe(getDefaultCollectionSpaceIdV1('review'));

        settings = settingsParse({ collectionSpacesV1: { v: 1, spaces: [space] } });
        selectCollectionSpace(scope, 'review', space.id);
        home.answer(serverId, 'POST /v2/session-organization/resource-space-memberships', { select: input => {
            expect(input).toEqual({ resourceKind: 'artifact', operation: 'delete_space', spaceId: space.id });
            expect(settings.collectionSpacesV1.spaces).toEqual([]);
            members.clear();
            return { body: { changed: true } };
        } });
        expect(await invokeCollectionSpaceSetting('review', context)).toMatchObject({ status: 'completed' });
        expect(members.size).toBe(0);
    });

    it('does not infer an empty section list or prior assignment from missing-route compatibility data', async () => {
        const accountId = 'account-missing-organization';
        const serverId = await home.addHome({ name: 'Missing organization', serverUrl: 'https://missing-org.example', accountId });
        let assignmentWrites = 0;
        home.answer(serverId, 'GET /v2/session-organization', { status: 404, body: { error: 'Not found' } });
        // Characterize an unavailable read independently of an otherwise reachable mutation leaf.
        home.answer(serverId, BATCH_ROUTE, batchAnswer({ folder: sessionId => {
            assignmentWrites += 1;
            return { sessionId, folderId: 'destination' };
        } }));
        const { scopedHomeActionExecutor } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
        const execute = scopedHomeActionExecutor({ serverId, accountId });
        const context = { serverId, surface: 'ui' as const, authority: 'present_user' as const };
        expect(await execute('session.folders.list', {}, context))
            .toMatchObject({ ok: false, errorCode: 'section_membership_unavailable' });
        expect(await execute('session.folder.set', { sessionIds: ['session-a'], folderId: 'destination' }, context))
            .toMatchObject({ ok: false, errorCode: 'section_membership_unavailable' });
        const { getStorage } = await import('@/sync/domains/state/storageStore');
        const { buildSessionOrganizationSessionKey } = await import('@/sync/domains/session/organization/keys');
        expect(getStorage().getState().sessionOrganizationFolderAssignmentsBySessionKey[
            buildSessionOrganizationSessionKey(serverId, 'session-a')]).toBeUndefined();
        expect(assignmentWrites).toBe(0);
    });

    it('undoes a completed Agent move from the transcript and preserves intervening changes and Account scope', async () => {
        const accountId = 'account-undo';
        const serverId = await home.addHome({ name: 'Undo Home', serverUrl: 'https://undo.example', accountId });
        let folderId: string | null = 'destination';
        let assignmentWrites = 0;
        home.answer(serverId, 'GET /v2/session-organization', { select: () => ({ body: { snapshot: {
            schemaVersion: 1, version: 1, pins: [], tags: [], tagAssignments: [], orderEntries: [], labels: [], folders: [],
            folderAssignments: folderId ? [{ sessionId: 'session-a', folderId: folderId }] : [],
        } } }) });
        home.answer(serverId, BATCH_ROUTE, batchAnswer({ folder: (sessionId, input) => {
            assignmentWrites += 1;
            folderId = SetSessionFolderAssignmentRequestSchema.parse(input).folderId;
            return { sessionId, folderId: folderId };
        } }));
        const { readAcknowledgedActionResult } = await import('@/components/approvals/actionResultFacts');
        const { executeAcknowledgedActionInverse } = await import('@/sync/ops/actions/executeAcknowledgedActionInverse');
        const actionId = 'session.folder.set';
        const result = { results: [{
            sessionId: 'session-a', ok: true, folderId: 'destination', previousFolderId: null,
        }] };
        const fact = readAcknowledgedActionResult({ actionId, result })!;
        const text = JSON.stringify({ ok: true, result });
        const row = (sessionId: string) => React.createElement(ToolView, {
            serverId, sessionId, metadata: null, messages: [],
            tool: makeToolCall({ name: 'mcp__happier__action_execute', state: 'completed',
                input: { actionId, input: { sessionIds: ['session-a'], folderId: 'destination' } },
                result: { content: [{ type: 'text', text }], structuredContent: null, text,
                    _mcp: { serverId: 'happier', toolId: 'action_execute' } } }),
            displaySettings: { ...settingsDefaults, toolViewExpandedDetailLevelDefault: 'summary', toolViewTapAction: 'expand' },
        });
        const screen = await renderScreen(React.createElement(AppSessionTranscriptSourceProvider,
            { sessionId: 'session-a', serverId, children: row('session-a') }));
        try {
            await pressTestInstanceAsync(screen.findByTestId('tool-view-header-primary'));
            expect(screen.findByTestId('session-section-move-result')).not.toBeNull();
            expect(home.requests.filter(row => row.path.startsWith('/v2/session-organization'))).toHaveLength(0);
            await pressTestInstanceAsync(screen.findByTestId('session-section-move-undo'));
            await vi.waitFor(() => {
                expect(folderId).toBeNull();
                expect(screen.findByTestId('session-section-move-undo')).toBeNull();
            });
        } finally {
            await screen.unmount();
        }
        folderId = 'changed-after-result';
        expect(await executeAcknowledgedActionInverse(fact, { serverId, accountId }))
            .toMatchObject({ ok: false, errorCode: 'section_membership_changed' });
        const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { getStorage } = await import('@/sync/domains/state/storageStore');
        const { Modal } = await import('@/modal');
        const { t } = await import('@/text');
        const movedSession = createSessionFixture({ id: 'session-a', serverId });
        const movedTitle = 'Review the launch plan';
        getStorage().getState().applySessions([{ ...movedSession, metadata: {
            ...movedSession.metadata!, name: movedTitle,
        } }]);
        const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
        const otherTranscript = await renderScreen(React.createElement(AppSessionTranscriptSourceProvider,
            { sessionId: 'session-b', serverId, children: row('session-b') }));
        try {
            await pressTestInstanceAsync(otherTranscript.findByTestId('tool-view-header-primary'));
            expect(otherTranscript.getTextContent()).toContain(movedTitle);
            await pressTestInstanceAsync(otherTranscript.findByTestId('session-section-move-undo'));
            await vi.waitFor(() => {
                expect(alert).toHaveBeenCalledWith(t('sessionsList.sectionMoveUndoFailed'), expect.stringContaining(movedTitle));
            });
        } finally {
            await otherTranscript.unmount();
            alert.mockRestore();
        }
        expect(folderId).toBe('changed-after-result');
        expect(await executeAcknowledgedActionInverse(fact, { serverId, accountId: 'foreign-account' }))
            .toMatchObject({ ok: false, errorCode: 'action_account_scope_changed' });
        expect(assignmentWrites).toBe(1);
    });

    it('uses the scoped Action front door for section creation, editing, filing, ordering and removal', async () => {
        const accountId = 'account-sections';
        const serverId = await home.addHome({ name: 'Sections Home', serverUrl: 'https://sections.example', accountId });
        let folders: SessionOrganizationFolder[] = [];
        const folderWrites: string[] = [];
        const assignments = new Map<string, string>();
        home.answer(serverId, 'GET /v2/session-organization', { select: (_input, request) => {
            const query = new URL(request.url).searchParams;
            const folderIds = query.get('folderIds')?.split(',');
            const sessionIds = query.get('assignmentSessionIds')?.split(',');
            return { body: { snapshot: {
                schemaVersion: 1, version: 1, pins: [], tags: [], tagAssignments: [], orderEntries: [], labels: [],
                folders: query.get('includeFolders') === 'false' ? [] : folders.filter(folder => !folderIds || folderIds.includes(folder.folderId)),
                folderAssignments: [...assignments].flatMap(([sessionId, folderId]) =>
                    (query.get('includeAllFolderAssignments') === 'true' || folderIds?.includes(folderId) || sessionIds?.includes(sessionId))
                        ? [{ sessionId, folderId }] : []),
            } } };
        } });
        home.answer(serverId, 'POST /v2/session-organization/folders', { select: input => {
            const { sortKeyRepairs, ...request } = SessionOrganizationFolderWriteRequestSchema.parse(input);
            if (!request.folderId) throw new Error('Section owner must allocate its identity before dispatch');
            folderWrites.push(request.folderId);
            const folder: SessionOrganizationFolder = {
                ...request, folderId: request.folderId, folderKey: request.folderKey ?? request.folderId,
                parentFolderId: request.parentFolderId ?? null, parentFolderKey: request.parentFolderKey ?? null,
                sortKey: request.sortKey ?? null, display: request.display ?? null,
                archivedAt: null, createdAt: 1, updatedAt: 2,
            };
            const repairs = new Map(sortKeyRepairs?.map(repair => [repair.folderId, repair.sortKey] as const));
            const siblings = folders.filter(current => current.folderId !== folder.folderId).map(current => {
                const sortKey = repairs.get(current.folderId);
                return sortKey ? { ...current, sortKey, updatedAt: folder.updatedAt } : current;
            });
            folders = [...siblings, folder];
            return { body: { folder } };
        } });
        home.answer(serverId, BATCH_ROUTE, batchAnswer({ folder: (sessionId, input) => {
            const request = SetSessionFolderAssignmentRequestSchema.parse(input);
            if (request.folderId === null) assignments.delete(sessionId);
            else assignments.set(sessionId, request.folderId);
            return { sessionId, folderId: request.folderId };
        } }));
        const { scopedHomeActionExecutor } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
        const execute = scopedHomeActionExecutor({ serverId, accountId });
        const context = { serverId, surface: 'ui' as const, authority: 'present_user' as const };
        expect(await execute('session.folders.create', { name: 'Launch', icon: 'rocket-outline' }, context))
            .toMatchObject({ ok: true, result: { folder: { displayState: { status: 'available', value: { name: 'Launch', icon: 'rocket-outline' } } } } });
        expect(home.requests.filter(request => request.path.startsWith('/v2/session-organization'))
            .map(request => request.path.split('?')[0])).toEqual(['/v2/session-organization', '/v2/session-organization/folders']);
        const folderId = folders[0]!.folderId;
        const requestCountBeforeCreate = home.requests.length;
        expect(await execute('session.folders.create', { name: 'Second section' }, context))
            .toMatchObject({ ok: true, result: { folder: { displayState: { value: { name: 'Second section' } } } } });
        expect(home.requests.slice(requestCountBeforeCreate)
            .filter(request => request.path.startsWith('/v2/session-organization'))
            .map(request => request.path)).toEqual(['/v2/session-organization/folders']);
        expect(await execute('session.folders.update', { folderId, name: 'Release' }, context))
            .toMatchObject({ ok: true, result: { folder: { displayState: { value: { name: 'Release', icon: 'rocket-outline' } } } } });
        expect(await execute('session.folder.set', { sessionIds: ['session-a'], folderId }, context))
            .toEqual({ ok: true, result: { results: [{ sessionId: 'session-a', ok: true, folderId, previousFolderId: null }] } });
        // Historical QA rows have the same nullable display admitted by 0.2's
        // physical folder DTO; the host must not confuse absent text with lost bytes.
        const retained = ['qa-live2-intake', 'qa-live2-questions', 'qa-live3b-intake', 'qa-live3b-questions']
            .map((folderId): SessionOrganizationFolder => ({ folderId, folderKey: folderId,
                parentFolderId: null, parentFolderKey: null, sortKey: null, display: null,
                archivedAt: null, createdAt: 1, updatedAt: 1 }));
        folders.push(...retained);
        expect(await execute('session.folders.list', {}, context)).toMatchObject({ ok: true, result: {
            folders: expect.arrayContaining(retained.map(folder => expect.objectContaining({ folderId: folder.folderId,
                displayState: { status: 'locked', reason: 'invalid_stored_display' } }))),
        } });
        const writeCountBeforeReorder = folderWrites.length;
        const requestCountBeforeReorder = home.requests.length;
        expect(await execute('session.folders.reorder', { folderId, beforeFolderId: null }, context))
            .toMatchObject({ ok: true, result: { folderId } });
        expect(folderWrites.slice(writeCountBeforeReorder)).toEqual([folderId]);
        expect(home.requests.slice(requestCountBeforeReorder)
            .filter(request => request.path.startsWith('/v2/session-organization'))
            .map(request => request.path)).toEqual(['/v2/session-organization/folders']);
        const requestCountBeforeRename = home.requests.length;
        expect(await execute('session.folders.update', { folderId, name: 'Release' }, context))
            .toMatchObject({ ok: true, result: { folder: { folderId, displayState: { value: { name: 'Release', icon: 'rocket-outline' } } } } });
        expect(home.requests.slice(requestCountBeforeRename)
            .filter(request => request.path.startsWith('/v2/session-organization'))
            .map(request => request.path)).toEqual(['/v2/session-organization/folders']);
        expect(folders.filter(folder => retained.some(row => row.folderId === folder.folderId))
            .map(({ sortKey: _sortKey, updatedAt: _updatedAt, ...folder }) => folder))
            .toEqual(retained.map(({ sortKey: _sortKey, updatedAt: _updatedAt, ...folder }) => folder));
        expect(await execute('session.folder.set', { sessionIds: ['session-a'], folderId: null }, context))
            .toEqual({ ok: true, result: { results: [{ sessionId: 'session-a', ok: true, folderId: null, previousFolderId: folderId }] } });
        const namedSection = folders.find(folder => folder.folderId === folderId)!;
        folders.push({ ...namedSection, folderId: 'legacy-child', folderKey: 'legacy-child-key',
            parentFolderId: folderId, parentFolderKey: namedSection.folderKey,
            sortKey: null, display: { t: 'plain', v: { name: 'Child' } } });
        expect(await execute('session.folders.list', {}, context))
            .toMatchObject({ ok: true, result: { folders: expect.arrayContaining([
                expect.objectContaining({ folderId, displayState: { status: 'available', value: { name: 'Release', icon: 'rocket-outline' } } }),
                expect.objectContaining({ folderId: 'legacy-child', parentId: folderId }),
            ]) } });
        home.answer(serverId, `DELETE /v2/session-organization/folders/${folderId}`, { select: () => {
            folders = folders.filter(folder => folder.folderId !== folderId).map(folder => folder.parentFolderId === folderId
                ? { ...folder, parentFolderId: null, parentFolderKey: null } : folder);
            const affectedAssignmentCount = assignments.size;
            assignments.clear();
            return { body: { deletedFolderIds: [folderId], assignmentTargetFolderId: null, affectedAssignmentCount } };
        } });
        const { getStorage } = await import('@/sync/domains/state/storageStore');
        const publications: boolean[] = [];
        const unsubscribe = getStorage().subscribe((current, previous) => {
            if (current.sessionOrganizationFoldersByFolderKey !== previous.sessionOrganizationFoldersByFolderKey
                || current.sessionOrganizationOptimisticRecords !== previous.sessionOrganizationOptimisticRecords)
                publications.push(true);
        });
        try {
            expect(await execute('session.folders.delete', { folderId }, context))
                .toEqual({ ok: true, result: { folderId, removed: true, affectedAssignmentCount: 0 } });
        } finally {
            unsubscribe();
        }
        const { buildSessionOrganizationServerKey } = await import('@/sync/domains/session/organization/keys');
        expect(getStorage().getState().sessionOrganizationFoldersByFolderKey[buildSessionOrganizationServerKey(serverId, 'legacy-child')])
            .toMatchObject({ parentFolderId: null, parentFolderKey: null });
        expect(publications).toHaveLength(2);
    });
    it('fetches complete folder definitions for reorder when the current Home only has a scoped read', async () => {
        const accountId = 'account-scoped-folders';
        const serverId = await home.addHome({ name: 'Scoped Home', serverUrl: 'https://scoped-folders.example', accountId });
        const { resolveSessionOrganizationMutationScope } = await import('./sessionOrganizationMutationOwner');
        const { fetchAndApplySessionOrganizationSnapshot } = await import('./fetchSessionOrganizationSnapshot');
        const { scopedHomeActionExecutor } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
        const resolved = await resolveSessionOrganizationMutationScope(serverId);
        if (!resolved.ok) throw new Error('Expected test Home scope');
        const partial = createSectionSnapshotResponseFixture({ folderId: 'moving', name: 'Moving' });
        const moving = { ...partial.snapshot.folders[0]!, sortKey: 'a1' };
        const before = { ...createSectionSnapshotResponseFixture({ folderId: 'before', name: 'Before' }).snapshot.folders[0]! };
        home.answer(serverId, 'GET /v2/session-organization', { select: (_input, request) => {
            const folderIds = new URL(request.url).searchParams.get('folderIds');
            return { body: { snapshot: { ...partial.snapshot, folders: folderIds ? [moving] : [moving, before] } } };
        } });
        await fetchAndApplySessionOrganizationSnapshot({ ...resolved.scope, request: { includeFolders: true, folderIds: ['moving'] } });
        home.answer(serverId, 'POST /v2/session-organization/folders', { select: input => {
            const request = SessionOrganizationFolderWriteRequestSchema.parse(input);
            return { body: { folder: { ...moving, sortKey: request.sortKey } } };
        } });
        const start = home.requests.length;
        expect(await scopedHomeActionExecutor({ serverId, accountId })(
            'session.folders.reorder', { folderId: 'moving', beforeFolderId: 'before' },
            { serverId, surface: 'ui', authority: 'present_user' },
        )).toMatchObject({ ok: true, result: { folderId: 'moving', sortKey: 'Zz' } });
        expect(home.requests.slice(start).filter(request => request.path.startsWith('/v2/session-organization'))
            .map(request => request.path.split('?')[0])).toEqual(['/v2/session-organization', '/v2/session-organization/folders']);
    });

    it('admits section membership, tag-label assignment and attention through Actions before writing', async () => {
        const serverId = await home.addHome({ name: 'Info Home', serverUrl: 'https://info-home.example', accountId: 'account-a' });
        home.answer(serverId, '/v2/account/settings', { body: { version: 1, content: { t: 'plain', v: {
            actionsSettingsV1: { v: 1, actions: { 'session.folder.set': { enabled: false }, 'session.tags.create': { enabled: false }, 'session.tags.set': { enabled: false }, 'session.attention.set': { enabled: false } } },
        } } } });
        const { resolveSessionOrganizationMutationScope, writeSessionOrganizationTagLabels, writeSessionOrganizationFolderAssignment } = await import('./sessionOrganizationMutationOwner');
        const resolved = await resolveSessionOrganizationMutationScope(serverId);
        if (!resolved.ok) throw new Error('Expected test Home scope');
        home.answer(serverId, 'GET /v2/session-organization', { body: { snapshot: {
            schemaVersion: 1, version: 1, pins: [], folders: [], folderAssignments: [], tags: [],
            tagAssignments: [], orderEntries: [], labels: [],
        } } });
        const writes: string[] = [];
        home.answer(serverId, BATCH_ROUTE, batchAnswer({
            tags: sessionId => { writes.push('tags'); return { sessionId, tagIds: [] }; },
            folder: sessionId => { writes.push('section'); return { sessionId, folderId: 'folder-a' }; },
            attentionStanding: sessionId => { writes.push('attention'); return { standing: { sessionId, standing: true, updatedAt: 1 } }; },
        }));
        home.answer(serverId, 'POST /v2/session-organization/tags', { select: input => {
            writes.push('create-tag');
            const request = CreateOrUpdateSessionOrganizationTagRequestSchema.parse(input);
            const tagId = request.tagId ?? 'new-tag';
            return { body: { tag: { ...request, tagId, tagKey: request.tagKey ?? tagId,
                sortKey: request.sortKey ?? null, display: request.display ?? null,
                archivedAt: null, createdAt: 1, updatedAt: 1 } } };
        } });
        await expect(writeSessionOrganizationFolderAssignment({ scope: resolved.scope, sessionId: 'source', folderId: 'folder-a' })).rejects.toThrow();
        await expect(writeSessionOrganizationTagLabels({ scope: resolved.scope, sessionIds: ['source'], tags: [] })).rejects.toThrow();
        await expect(writeSessionOrganizationTagLabels({ scope: resolved.scope, sessionIds: ['source'], tags: ['New'] })).rejects.toThrow();
        const { sessionSetAttentionStandingWithServerScope } = await import('./setSessionAttentionStanding');
        expect(await sessionSetAttentionStandingWithServerScope('source', true, { serverId })).toMatchObject({ success: false });
        expect(writes).toEqual([]);
    });
    it('resolves labels through the existing tag owner and reads back Action-assigned ids', async () => {
        const serverId = await home.addHome({ name: 'Tags Home', serverUrl: 'https://tags-home.example', accountId: 'account-tags' });
        let tags: SessionOrganizationTag[] = [{ tagId: 'existing', tagKey: 'existing', sortKey: null,
            display: { t: 'plain', v: { label: 'Existing' } }, archivedAt: null, createdAt: 1, updatedAt: 1 }];
        let assigned: string[] = [];
        home.answer(serverId, 'GET /v2/session-organization', { select: () => ({ body: { snapshot: {
            schemaVersion: 1, version: 1, pins: [], folders: [], folderAssignments: [], tags,
            tagAssignments: [{ sessionId: 'source', tagIds: assigned }], orderEntries: [], labels: [],
        } } }) });
        home.answer(serverId, 'POST /v2/session-organization/tags', { select: input => {
            const request = CreateOrUpdateSessionOrganizationTagRequestSchema.parse(input);
            if (!request.tagId || !request.tagKey) throw new Error('Expected allocated tag identity');
            const tag: SessionOrganizationTag = { ...request, tagId: request.tagId, tagKey: request.tagKey,
                sortKey: request.sortKey ?? null, display: request.display ?? null,
                archivedAt: null, createdAt: 2, updatedAt: 2 };
            tags = [...tags, tag];
            return { body: { tag } };
        } });
        home.answer(serverId, BATCH_ROUTE, batchAnswer({ tags: (sessionId, input) => {
            const mutation = MutateSessionTagAssignmentsRequestSchema.parse(input);
            assigned = 'tagIds' in mutation ? mutation.tagIds : [...new Set([
                ...assigned.filter(id => !mutation.removeTagIds.includes(id)), ...mutation.addTagIds,
            ])];
            return { sessionId, tagIds: assigned };
        } }));
        const { resolveSessionOrganizationMutationScope, writeSessionOrganizationTagLabels } = await import('./sessionOrganizationMutationOwner');
        const resolved = await resolveSessionOrganizationMutationScope(serverId);
        if (!resolved.ok) throw new Error('Expected tags scope');
        await writeSessionOrganizationTagLabels({ scope: resolved.scope, sessionIds: ['source'], tags: ['Existing', 'New'] });
        const { getStorage } = await import('@/sync/domains/state/storageStore');
        const { buildSessionOrganizationSessionKey } = await import('@/sync/domains/session/organization/keys');
        expect(tags).toHaveLength(2);
        const expectedIds = tags.map(tag => tag.tagId);
        expect(getStorage().getState().sessionOrganizationTagAssignmentsBySessionKey[buildSessionOrganizationSessionKey(serverId, 'source')])
            .toEqual({ sessionId: 'source', tagIds: expectedIds });
        await writeSessionOrganizationTagLabels({ scope: resolved.scope, sessionIds: ['source'], tags: ['Existing', 'New'] });
        expect(tags).toHaveLength(2);
        const definitions = home.requests.filter(request => new URL(request.path, request.serverUrl).pathname === '/v2/session-organization');
        expect(definitions).toHaveLength(2);
        expect(new URL(definitions[0]!.path, definitions[0]!.serverUrl).searchParams.get('includeFolders')).toBe('false');
    });
    it('applies visible tag deltas and preserves private tags during an empty replacement', async () => {
        const serverId = await home.addHome({ name: 'Delta Home', serverUrl: 'https://delta-home.example', accountId: 'account-delta' });
        const label = (tagId: string, text: string): SessionOrganizationTag => ({ tagId, tagKey: tagId, sortKey: null,
            display: { t: 'plain', v: { label: text } }, archivedAt: null, createdAt: 1, updatedAt: 1 });
        let tags: SessionOrganizationTag[] = [label('existing', 'Existing'), label('other', 'Other'),
            { ...label('private', 'Private'), display: null }];
        // Another device assigned "Other" after this list read the row.
        let assigned: string[] = ['existing', 'other', 'private'];
        const mutations: unknown[] = [];
        home.answer(serverId, 'GET /v2/session-organization', { select: () => ({ body: { snapshot: {
            schemaVersion: 1, version: 1, pins: [], folders: [], folderAssignments: [], tags,
            tagAssignments: [{ sessionId: 'source', tagIds: assigned }], orderEntries: [], labels: [],
        } } }) });
        home.answer(serverId, 'POST /v2/session-organization/tags', { select: input => {
            const request = CreateOrUpdateSessionOrganizationTagRequestSchema.parse(input);
            if (!request.tagId || !request.tagKey) throw new Error('Expected allocated tag identity');
            const tag: SessionOrganizationTag = { ...request, tagId: request.tagId, tagKey: request.tagKey,
                sortKey: request.sortKey ?? null, display: request.display ?? null, archivedAt: null, createdAt: 2, updatedAt: 2 };
            tags = [...tags, tag];
            return { body: { tag } };
        } });
        home.answer(serverId, BATCH_ROUTE, batchAnswer({ tags: (sessionId, input) => {
            const mutation = MutateSessionTagAssignmentsRequestSchema.parse(input);
            mutations.push(mutation);
            assigned = 'tagIds' in mutation ? mutation.tagIds : [...new Set([
                ...assigned.filter(id => !mutation.removeTagIds.includes(id)), ...mutation.addTagIds,
            ])];
            return { sessionId, tagIds: assigned };
        } }));
        const { resolveSessionOrganizationMutationScope, writeSessionOrganizationTagLabels } = await import('./sessionOrganizationMutationOwner');
        const resolved = await resolveSessionOrganizationMutationScope(serverId);
        if (!resolved.ok) throw new Error('Expected delta scope');

        await writeSessionOrganizationTagLabels({ scope: resolved.scope, sessionIds: ['source'], tags: ['New'], mode: 'add' });
        const created = tags.find(tag => !['existing', 'other', 'private'].includes(tag.tagId))!;
        expect(mutations).toEqual([{ addTagIds: [created.tagId], removeTagIds: [] }]);
        expect(assigned).toEqual(['existing', 'other', 'private', created.tagId]);

        await writeSessionOrganizationTagLabels({ scope: resolved.scope, sessionIds: ['source'], tags: ['Existing', 'Missing'], mode: 'remove' });
        expect(mutations.at(-1)).toEqual({ addTagIds: [], removeTagIds: ['existing'] });
        expect(assigned).toEqual(['other', 'private', created.tagId]);
        // Removing an unknown label never creates a tag.
        expect(tags).toHaveLength(4);

        await writeSessionOrganizationTagLabels({ scope: resolved.scope, sessionIds: ['source'], tags: [], mode: 'set' });
        expect(assigned).toEqual(['private']);
    });

    it('returns the published unavailable result when the captured Account retires before dispatch', async () => {
        const serverId = await home.addHome({ name: 'Retired Home', serverUrl: 'https://retired-home.example', accountId: 'account-a' });
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const account = await captureLazyActionAccountContext(serverId);
        const { createSessionOrganizationMutationScopeForAccount } = await import('./sessionOrganizationMutationOwner');
        const mutationScope = createSessionOrganizationMutationScopeForAccount(account);
        await home.switchAccount(serverId, 'account-b');
        const { createSessionListOrganizationActionAdapter } = await import('@/components/sessions/shell/drag/sessionListOrganizationAction');
        const execute = createSessionListOrganizationActionAdapter(() => null);
        expect(await execute({ mutationScope, input: {
            scope: { serverId, accountId: 'account-a' }, sourceRowId: 'session-a', sourceKind: 'leaf',
            instructionKind: 'move-to-root', targetRowId: null, containerId: null, parentRowId: null, depth: null, edge: null,
        } })).toEqual({ status: 'unavailable' });
        account.dispose();
    });

    it.each(['order', 'folder assignment'] as const)('does not apply an acknowledged %s response into a replacement Account', async (kind) => {
        const serverId = await home.addHome({ name: 'Order Home', serverUrl: 'https://order-home.example', accountId: 'account-a' });
        if (kind === 'folder assignment') home.answer(serverId, 'GET /v2/session-organization', {
            body: createSectionSnapshotResponseFixture({ folderId: 'folder-a', name: 'Leads' }),
        });
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const account = await captureLazyActionAccountContext(serverId);
        const { createDeferred } = await import('@/dev/testkit/hooks/createDeferred');
        const { getStorage } = await import('@/sync/domains/state/storageStore');
        getStorage().getState().applySessionFolderAssignments(serverId, [{ sessionId: 'session-a', folderId: null }]);
        const started = createDeferred<void>();
        const response = createDeferred<void>();
        const folderBatch = batchAnswer({ folder: (sessionId, input) => ({ sessionId,
            folderId: SetSessionFolderAssignmentRequestSchema.parse(input).folderId }) }, response.promise);
        home.answer(serverId, kind === 'order' ? 'PUT /v2/session-organization/order' : BATCH_ROUTE, {
            select: input => {
                started.resolve();
                if (kind === 'order') {
                    const request = ReorderSessionOrganizationRequestSchema.parse(input);
                    return { body: { orderEntries: request.entries.map(entry => ({ ...entry, scopeKind: request.scopeKind, scopeKey: request.scopeKey })) }, respondAfter: response.promise };
                }
                return folderBatch.select(input);
            },
        });
        const { createSessionOrganizationMutationScopeForAccount, writeSessionOrganizationGroupOrder } = await import('./sessionOrganizationMutationOwner');
        const { createSessionOrganizationResourceAction } = await import('./sessionOrganizationAction');
        const itemKey = `${serverId}:session-a`;
        const scope = createSessionOrganizationMutationScopeForAccount(account);
        const writing = kind === 'order' ? writeSessionOrganizationGroupOrder({
            scope,
            next: { project: [itemKey] },
            orderItemAddressByItemKey: { [itemKey]: { itemKind: 'session', serverId, sessionId: 'session-a' } },
        }) : createSessionOrganizationResourceAction(account)({ actionId: 'session.folder.set',
            input: { sessionIds: ['session-a'], folderId: 'folder-a' }, context: {} });
        const result = writing.then(() => 'completed', () => 'retired');
        await Promise.race([started.promise, result.then(value => { throw new Error(`Write settled before dispatch: ${value}`); })]);
        await home.switchAccount(serverId, 'account-b');
        const readProjection = () => kind === 'order'
            ? getStorage().getState().sessionOrganizationOrderEntriesByScopeKey
            : getStorage().getState().sessionOrganizationFolderAssignmentsBySessionKey;
        const replacementProjection = readProjection();
        response.resolve();
        expect(await result).toBe('retired');
        expect(readProjection()).toBe(replacementProjection);
        account.dispose();
    });

    it('does not project a folder result into a retired Account after its exact Home write', async () => {
        const serverId = await home.addHome({ name: 'Home A', serverUrl: 'https://home-a.example', accountId: 'account-a' });
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const account = await captureLazyActionAccountContext(serverId);
        let issued!: () => void;
        const started = new Promise<void>(resolve => { issued = resolve; });
        let release!: () => void;
        const respondAfter = new Promise<void>(resolve => { release = resolve; });
        const folder = { folderId: 'folder-a', folderKey: 'folder-a', parentFolderId: null, parentFolderKey: null,
            sortKey: null, display: { t: 'plain' as const, v: { name: 'Leads' } }, archivedAt: null, createdAt: 1, updatedAt: 1 };
        home.answer(serverId, 'POST /v2/session-organization/folders', {
            select: () => { issued(); return { body: { folder }, respondAfter }; },
        });
        const { upsertSessionFolder } = await import('./upsertSessionFolder');
        const params = { credentials: account.credentials, serverId, serverUrl: 'https://home-a.example',
            requestAtEndpoint: account.request, assertCurrent: account.assertCurrent,
            request: { folderId: folder.folderId, folderKey: folder.folderKey, parentFolderId: null,
                parentFolderKey: null, sortKey: null, display: folder.display } };
        const writing = upsertSessionFolder(params);
        const settled = writing.then(() => 'completed', () => 'retired');
        await started;
        await home.switchAccount(serverId, 'account-b');
        release();
        expect(await settled).toBe('retired');
        const { getStorage } = await import('@/sync/domains/state/storageStore');
        const { buildSessionOrganizationServerKey } = await import('@/sync/domains/session/organization/keys');
        expect(getStorage().getState().sessionOrganizationFoldersByFolderKey[
            buildSessionOrganizationServerKey(serverId, folder.folderId)
        ]).toBeUndefined();
        account.dispose();
    });
    it('reads a cold bulk move in scoped snapshots and returns every prior assignment for Undo', async () => {
        const serverId = await home.addHome({ name: 'Folder Home', serverUrl: 'https://folder-home.example', accountId: 'account-a' });
        const sessionIds = Array.from({ length: SESSION_ORGANIZATION_MAX_SCOPED_SNAPSHOT_IDS + 1 },
            (_, index) => `session-${index}`);
        const firstSessionId = sessionIds[0]!;
        const lastSessionId = sessionIds.at(-1)!;
        const previousFolders = new Map([[firstSessionId, 'previous-first'], [lastSessionId, 'previous-last']]);
        home.answer(serverId, 'GET /v2/session-organization', {
            select: (_input, { url }) => {
                const { searchParams } = new URL(url);
                const scopedIds = searchParams.get('assignmentSessionIds')?.split(',') ?? [];
                const { snapshot } = createSectionSnapshotResponseFixture({
                    folderId: 'destination', name: 'Destination',
                    folderAssignments: scopedIds.flatMap(sessionId => {
                        const folderId = previousFolders.get(sessionId);
                        return folderId ? [{ sessionId, folderId }] : [];
                    }),
                });
                return { body: { snapshot: {
                    ...snapshot, folders: searchParams.get('includeFolders') === 'true' ? snapshot.folders : [],
                } } };
            },
        });
        home.answer(serverId, BATCH_ROUTE, batchAnswer({ folder: (sessionId, input) => ({
            sessionId, folderId: SetSessionFolderAssignmentRequestSchema.parse(input).folderId,
        }) }));
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { createSessionOrganizationResourceAction } = await import('./sessionOrganizationAction');
        const account = await captureLazyActionAccountContext(serverId);
        try {
            const start = home.requests.length;
            expect(await createSessionOrganizationResourceAction(account)({
                actionId: 'session.folder.set', input: { sessionIds, folderId: 'destination' }, context: {},
            })).toEqual({ results: sessionIds.map(sessionId => ({
                sessionId, ok: true, folderId: 'destination', previousFolderId: previousFolders.get(sessionId) ?? null,
            })) });
            const calls = home.requests.slice(start).filter(row => row.path.startsWith('/v2/session-organization'))
                .map(row => new URL(row.path, row.serverUrl));
            expect(calls.map(url => [url.pathname, url.searchParams.get('includeFolders'),
                url.searchParams.get('assignmentSessionIds')?.split(',').length])).toEqual([
                ['/v2/session-organization', 'true', SESSION_ORGANIZATION_MAX_SCOPED_SNAPSHOT_IDS],
                ['/v2/session-organization', 'false', 1],
                ['/v2/session-organization/batch', null, undefined],
            ]);
        } finally {
            account.dispose();
        }
    });

    it('projects the folder acknowledgement and captured prior membership through the scoped writer', async () => {
        const serverId = await home.addHome({ name: 'Folder Home', serverUrl: 'https://folder-home.example', accountId: 'account-a' });
        const previousAssignment = { sessionId: 'session-a', folderId: 'previous' };
        home.answer(serverId, 'GET /v2/session-organization', { body: createSectionSnapshotResponseFixture({
            folderId: 'folder-a', name: 'Leads', folderAssignments: [previousAssignment],
        }) });
        home.answer(serverId, BATCH_ROUTE, batchAnswer({ folder: (sessionId, input) => ({ sessionId,
            folderId: SetSessionFolderAssignmentRequestSchema.parse(input).folderId }) }));
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const account = await captureLazyActionAccountContext(serverId);
        const { fetchAndApplySessionOrganizationSnapshot } = await import('./fetchSessionOrganizationSnapshot');
        await fetchAndApplySessionOrganizationSnapshot({ credentials: account.credentials, serverId,
            requestAtEndpoint: account.request, request: { includeFolders: true, includeAllFolderAssignments: true } });
        const moveStartedAt = home.requests.length;
        const { getStorage } = await import('@/sync/domains/state/storageStore');
        const { createSessionOrganizationResourceAction, isSessionOrganizationResourceAction } = await import('./sessionOrganizationAction');
        expect(isSessionOrganizationResourceAction('session.folder.set')).toBe(true);
        const execute = createSessionOrganizationResourceAction(account);
        expect(await execute({ actionId: 'session.folder.set', input: { sessionIds: ['session-a'], folderId: 'folder-a' }, context: {} }))
            .toEqual({ results: [{ sessionId: 'session-a', ok: true, folderId: 'folder-a', previousFolderId: 'previous' }] });
        const { buildSessionOrganizationSessionKey } = await import('@/sync/domains/session/organization');
        expect(getStorage().getState().sessionOrganizationFolderAssignmentsBySessionKey[buildSessionOrganizationSessionKey(serverId, 'session-a')])
            .toEqual(expect.objectContaining({ sessionId: 'session-a', folderId: 'folder-a' }));
        expect(home.requests.slice(moveStartedAt).filter(row => row.path.startsWith('/v2/session-organization'))
            .map(row => new URL(row.path, row.serverUrl).pathname)).toEqual(['/v2/session-organization/batch']);
        account.dispose();
    });

});
