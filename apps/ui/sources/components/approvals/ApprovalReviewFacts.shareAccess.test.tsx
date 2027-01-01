import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installApprovalCommonModuleMocks } from './approvalsTestHelpers';

installApprovalCommonModuleMocks({ text: () => vi.importActual<typeof import('@/text')>('@/text') });
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { t } = await import('@/text');
const { storage } = await import('@/sync/domains/state/storage');
const { ApprovalReviewFacts } = await import('./ApprovalReviewFacts');
import type { ApprovalReviewFactsInput } from './ApprovalReviewFacts';

const teamId = 'team-design';
const groupId = 'de0eca2f-c893-4266-bba0-877279be8b25';
const person = { kind: 'account', accountId: 'cmaccount0recipient' };
const people = [
    { principal: person, id: person.accountId, name: 'Ada Lovelace', label: 'shareSheet.person',
        resolved: { ...person, name: 'Ada Lovelace', firstName: null, lastName: null, username: null, avatarUrl: null } },
    { principal: { kind: 'team', teamId }, id: teamId, name: 'Design studio', label: 'shareSheet.team',
        resolved: { kind: 'team', teamId, name: 'Design studio' } },
    { principal: { kind: 'group', teamId, groupId }, id: groupId, name: 'Release reviewers', label: 'shareSheet.group',
        resolved: { kind: 'group', teamId, groupId, teamName: 'Design studio',
            name: { kind: 'available', label: { content: { t: 'plain', v: 'Release reviewers' }, recipientEnvelope: null } } } },
] as const;
const unreadId = '7a1f2c94-0b7e-4f1d-9d55-2f6f3f0f8c11';
const documentId = '3d703df7-5a51-4be7-91ec-dc877ae861ab';

describe('sharing requests', () => {
    beforeEach(async () => { standardCleanup(); await harness.reset(); });
    afterEach(() => standardCleanup());

    async function read(actionId: ApprovalReviewFactsInput['actionId'], actionArgs: Readonly<Record<string, unknown>>, resolved: readonly unknown[] = [people[0].resolved], kind?: string | null,
        folders: readonly unknown[] = []) {
        const home = await harness.addHome({ name: 'Home', serverUrl: 'https://share.test', accountId: 'viewer' });
        harness.answer(home, 'POST /v1/session-access/principals/resolve', { body: { v: 1, principals: resolved } });
        harness.answer(home, 'GET /v1/artifact-folders', { body: { folders } });
        storage.setState({ settingsScope: { serverId: home, accountId: 'viewer' } });
        if (kind !== undefined) storage.getState().applyArtifacts([{ id: documentId, title: 'Price list', isDecrypted: true, ownerAccountId: 'viewer', access: 'owner',
            header: { title: 'Price list', kind }, headerVersion: 1, body: '', bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } as never]);
        const args = actionId.startsWith('tasks.') ? { scope: { serverId: home, accountId: 'viewer' }, ...actionArgs } : actionArgs;
        const screen = await renderScreen(<ApprovalReviewFacts actionId={actionId} preview={null} status="open" serverId={home}
            testID="share-review" actionArgs={args} />);
        await flushHookEffects({ cycles: 25 });
        return screen.getTextContent();
    }

    it.each(people)('names the $principal.kind a Discussion is shared with, as such, and what they may do', async ({ principal, resolved, id, name, label }) => {
        const text = await read('discussion.access.grants.set', { discussionId: 'discussion-1', principal, accessLevel: 'edit' }, [resolved]);
        expect(text).toContain(`${t(label)} ${name}`);
        expect(text).toContain(t('session.collaboration.discussion.participants.canPost'));
        expect(text).not.toContain('Account, Team or Group');
        expect(text).not.toMatch(/\bedit\b/);
        expect(text).not.toContain(id);
    });

    it('keeps a person it cannot name without showing an id', async () => {
        const text = await read('discussion.access.grants.set', { discussionId: 'discussion-1', principal: person, accessLevel: 'admin' }, []);
        expect(text).toContain(t('session.collaboration.discussion.invite.canManage'));
        expect(text).toContain(`${t('shareSheet.person')} —`);
        expect(text).not.toContain(person.accountId);
    });

    const task = { taskId: 'task-1', ownerAccountId: 'viewer', principal: person };
    it.each([
        ['tasks.internal.share', { ...task, accessLevel: 'edit' }, () => [t('shareSheet.tasks.levels.canEdit'), t('shareSheet.tasks.help.edit')]],
        ['session.access.grant.set', { sessionId: 'session-1', subject: person, accessLevel: 'admin', canApprovePermissions: false }, () => [t('session.access.admin')]],
        ['artifact.folders.shared.grants.set', { folderId: 'folder-1', principal: person, accessLevel: 'comment' }, () => [t('shareSheet.levels.canView'), t('shareSheet.folders.help.view')]],
        ['plugins.collections.shared.grants.set', { collectionRef: { pluginId: 'acme.shop', collectionId: 'orders' }, rowId: 'row-1', principal: person, accessLevel: 'edit', expectedRevision: 1 }, () => [t('shareSheet.folders.levels.canEdit')]],
        ['tasks.internal.unshare', task, () => []],
        ['session.access.grant.remove', { sessionId: 'session-1', subject: person }, () => []],
        ['artifact.access.grants.remove', { artifactId: documentId, principal: person }, () => []],
        ['discussion.access.grants.remove', { discussionId: 'discussion-1', principal: person }, () => []],
        ['machines.access.grant.remove', { serverId: 'home', machineId: 'machine-1', principal: person }, () => []],
    ] as const)('reads like its Share window: %s', async (actionId, args, levels) => {
        const text = await read(actionId, args);
        expect(text).toContain(`${t('shareSheet.person')} Ada Lovelace`);
        for (const words of levels()) expect(text).toContain(words);
        // Only a folder has things in it.
        if (actionId.startsWith('plugins.')) expect(text).not.toContain(t('shareSheet.folders.help.edit'));
        expect(text).not.toMatch(/Principal|Subject|Person, Team or group|Account, Team or Group|\badmin\b|\bcomment\b(?!s)/);
    });

    it('names whose Task it is only when it is somebody else’s', async () => {
        const args = { ...task, accessLevel: 'edit' };
        const own = await read('tasks.internal.share', args);
        expect(own).not.toMatch(/Scope|Owner|viewer|Server id/);
        const theirs = await read('tasks.internal.share', { ...args, ownerAccountId: person.accountId });
        expect(theirs).toContain(`${t('shareSheet.owner')} Ada Lovelace`);
        expect(theirs).not.toMatch(/Scope|Owner account|viewer|Server id/);
        expect(theirs).not.toContain(person.accountId);
    });

    it.each([
        ['artifact.folders.shared.grants.set', { principal: person, accessLevel: 'view' }],
        ['artifact.folders.shared.grants.remove', { principal: person }],
        ['artifact.folders.shared.placement.set', { artifactId: documentId }],
    ] as const)('names the shared folder, never its id: %s', async (actionId, args) => {
        const folders = [{ id: 'cmfolder0000000000000kitc', name: 'Kitchen plans', parentId: null, projectKey: null, ownerAccountId: 'viewer', access: 'owner' }];
        const named = await read(actionId, { ...args, folderId: folders[0].id }, undefined, undefined, folders);
        expect(named).toContain('Folder Kitchen plans');
        expect(named).not.toContain(folders[0].id);
        const unnamed = await read(actionId, { ...args, folderId: unreadId }, undefined, undefined, folders);
        expect(unnamed).toContain(t('approvals.referenceNameUnavailable'));
        expect(unnamed).not.toContain(unreadId);
    });

    it.each([
        ['takes a document out of its folder', 'artifact.folders.shared.placement.set', { artifactId: documentId, folderId: null }, 'Price list', 'Clears Folder'],
        ['moves a folder to the top level', 'artifact.folders.shared.reparent', { folderId: 'cmfolder0000000000000kitc', parentId: null }, 'Kitchen plans', 'Inside Top level'],
    ] as const)('says when a request %s', async (_name, actionId, args, subject, place) => {
        const text = await read(actionId, args, undefined, null,
            [{ id: 'cmfolder0000000000000kitc', name: 'Kitchen plans', parentId: null, projectKey: null, ownerAccountId: 'viewer', access: 'owner' }]);
        expect(text).toContain(subject);
        expect(text).toContain(place);
        expect(text).not.toContain('cmfolder');
    });

    it.each([
        ['a Review', REVIEW_ARTIFACT_KIND_V1, () => t('shareSheet.documents.levels.canComment')],
        ['a Workflow', 'workflow-definition.v1', () => t('shareSheet.documents.levels.canUse')],
        ['a design', DESIGN_WORK_ARTIFACT_KIND_V1, () => t('shareSheet.documents.help.viewAndComment')],
        ['a written document', null, () => t('shareSheet.documents.help.viewAndComment')],
    ] as const)('says everything a reader of %s may do', async (_name, kind, words) => {
        const text = await read('artifact.access.grants.set', { artifactId: documentId, principal: person, accessLevel: 'view' }, undefined, kind);
        expect(text).toContain('Price list');
        expect(text).toContain(words());
        // The words for a document it cannot read name more than one thing; a read one names its own.
        expect(text).not.toContain(`${t('shareSheet.documents.levels.canUse')} · ${t('shareSheet.documents.levels.canComment')}`);
    });

    it('never says only "Can view" for a document it cannot read here', async () => {
        const text = await read('artifact.access.grants.set', { artifactId: unreadId, principal: person, accessLevel: 'view' });
        expect(text).toContain(t('shareSheet.documents.levels.canUse'));
        expect(text).toContain(t('shareSheet.documents.levels.canComment'));
        expect(text).not.toContain(unreadId);
    });
});
