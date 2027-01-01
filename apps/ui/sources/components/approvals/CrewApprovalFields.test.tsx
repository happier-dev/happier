import * as React from 'react';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { buildCrewArtifactHeaderV1, type CrewArtifactV1 } from '@happier-dev/protocol/sessions';
import { CREW_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/sessions/crews/crewActionIdsV1';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installRealActionExecutorModuleLoader, serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createEmptyActionAutomationIndexHttpResponse } from '@/dev/testkit/fixtures/actionAutomationIndex';
import { getPermissionModeLabel } from '@/sync/domains/permissions/permissionModeOptions';
import { t } from '@/text';
import { ActionApprovalFieldsCard } from './ActionApprovalFieldsCard';
import { describeApprovalActionFields } from './approvalFieldValues';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

afterEach(standardCleanup);

const lead = { rowId: 'lead', as: 'session' as const, label: 'Release lead', job: 'Run the release' };
const preset = (presetName: string) => ({ kind: 'preset' as const, presetId: presetName, presetName });
const custom = (permission: 'plan' | 'yolo') => ({ kind: 'custom' as const, setup: {
    preferredAgentTargetKey: 'agent:claude', defaultPermissionModeByTargetKey: { 'agent:claude': permission }, defaultPersistenceModeByTargetKey: {},
} });
const saved: CrewArtifactV1 = { name: 'Release crew', lead, members: [
    { rowId: 'review', as: 'session', label: 'Reviewer', job: 'Review it', setup: preset('Careful') },
    { rowId: 'notes', as: 'subagent', label: 'Note taker', job: 'Write the notes' },
    { rowId: 'docs', as: 'session', label: 'Docs writer', job: 'Write the docs', setup: custom('plan') },
] };
const asked: CrewArtifactV1 = { name: 'Release crew', lead, members: [
    { ...saved.members[0]!, setup: preset('Fast') },
    { ...saved.members[2]!, setup: custom('yolo') },
    { rowId: 'tests', as: 'session', label: 'Tester', job: 'Run the tests', setup: custom('yolo') },
] };

async function openRequest(status: 'open' | 'executed', advance = false, editedRowIds?: readonly string[]) {
    onTestFinished(await installRealActionExecutorModuleLoader());
    const store = createArtifactStoreBoundary({ ownerAccountId: () => 'account', encryptionMode: 'plain' });
    const crewId = '6f1c1b1e-3f0b-4a52-9d2c-2f5b6f8f1a10';
    const putCrew = (crew: CrewArtifactV1, revision: number) => store.replaceStoredRow({ id: crewId, ownerAccountId: 'account', access: 'owner', publicAudience: 'none', encryptionMode: 'plain',
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, header: encodePlainArtifactStoredContent(buildCrewArtifactHeaderV1(crew)),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(crew) }), headerVersion: revision, bodyVersion: revision, seq: revision, createdAt: 1, updatedAt: revision });
    putCrew(saved, 1);
    const served = await serveActionHomes({
        homes: [{ key: 'home', serverUrl: 'https://crew-approval.test', accountId: 'account', currentAccount: true }],
        route: request => createEmptyActionAutomationIndexHttpResponse(request.path) ?? store.handle(request.path + request.url.search, {
            method: request.method, ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}),
        }) ?? undefined,
    });
    onTestFinished(served.dispose);
    const request = { actionId: 'crews.update', status, preview: undefined,
        actionArgs: { crewId, expectedRevision: { headerVersion: 1, bodyVersion: 1 }, crew: asked,
            ...(editedRowIds ? { sessionId: 'session-of-this-crew', editedRowIds } : {}) } } as const;
    if (advance) putCrew({ ...saved, members: [...saved.members,
        { rowId: 'later-review', as: 'session', label: 'Later reviewer', job: 'Review the next release' },
    ] }, 2);
    return renderScreen(<ActionApprovalFieldsCard presentation={describeApprovalActionFields(request)} request={request}
        serverId={served.homes.home!.id} testID="crew-approval" />);
}

it('says which members a Crew change adds, changes and removes instead of the saved document', async () => {
    const screen = await openRequest('open');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('crews.changeRemoved')), { timeout: 10_000 });
    const text = screen.getTextContent();
    expect(text).toContain(t('crews.changeWas', { now: 'Fast', was: 'Careful' }));
    expect(text).toContain('Docs writer');
    expect(text).toContain(t('crews.changeWas', { now: getPermissionModeLabel('yolo'), was: getPermissionModeLabel('plan') }));
    expect(text).toContain('Tester');
    expect(text).toContain(t('crews.changeNewSession'));
    expect(text).toContain('Note taker');
    // Unchanged members and the document's own fields stay out of the first reading; a Custom agent's permission does not.
    expect(text).not.toContain('Release lead');
    expect(text).not.toContain('Row id');
    expect(text).toMatch(/yolo/i);
});

it('keeps the proposed Crew fields when the saved Crew has since gained a member', async () => {
    const screen = await openRequest('open', true);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Tester'), { timeout: 10_000 });
    expect(screen.getTextContent()).not.toContain('Later reviewer');
    expect(screen.getTextContent()).not.toContain(t('crews.changeRemoved'));
});

it('names the Session edits it saves as the Crew page does, a removed member and one that is gone included', async () => {
    const screen = await openRequest('open', true, ['review', 'notes', 'row-that-is-gone']);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Reviewer, Note taker, ' + t('common.unavailable')), { timeout: 10_000 });
    expect(screen.getTextContent()).not.toContain('row-that-is-gone');
});

it('reads a decided Crew change as the members it wrote', async () => {
    const screen = await openRequest('executed');
    const text = screen.getTextContent();
    expect(text).toContain('Release lead');
    expect(text).toContain('Tester');
    expect(text).not.toContain(t('crews.changeRemoved'));
});

it('shows the proposed name, description and roster when approving a new Crew', async () => {
    const request = { actionId: CREW_CREATE_ACTION_ID_V1, status: 'open', preview: undefined,
        actionArgs: { crew: { ...asked, description: 'Check the release before publishing.' } } } as const;
    const screen = await renderScreen(<ActionApprovalFieldsCard presentation={describeApprovalActionFields(request)}
        request={request} serverId={null} testID="crew-approval" />);
    const text = screen.getTextContent();
    for (const value of ['Release crew', 'Check the release before publishing.', 'Release lead', 'Reviewer', 'Tester']) {
        expect(text).toContain(value);
    }
});
