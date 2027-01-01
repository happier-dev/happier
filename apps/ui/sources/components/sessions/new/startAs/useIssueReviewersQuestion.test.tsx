import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import 'fake-indexeddb/auto';

import type { SessionInitialTriggerV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { PortableComposerAttachmentV1Schema, type PortableComposerAttachmentV1 } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import { TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1 } from '@happier-dev/triage-protocol/v1';

import { confirmIssueReviewers, readIssueReviewers, readMissingReviewerIssue, withoutIssueReviewers } from '@/components/sessions/new/starters/issueReviewers';
import { createSecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { createMachineFixture, renderScreen } from '@/dev/testkit';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { t } from '@/text';

import { NewSessionStartAsContent } from './NewSessionStartAsContent';

afterEach(standardCleanup);
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
// Popover positioning is a window/DOM boundary; its content renders inline.
vi.mock('@/components/ui/popover', async importOriginal =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));
installDisconnectedServerSocketBoundary();

const source = { pluginId: 'acme.ledger', localId: 'ledger' };
const ticket = (entryId: string) => PortableComposerAttachmentV1Schema.parse({
    v: 1, instanceId: `ticket-${entryId}`, attachment: TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1, key: entryId,
    value: { v: 1, entryRef: { source, kindId: 'ticket', collisionScope: 'acme/ledger', entryId },
        sourceInstance: { source, sourceInstanceId: 'b6226e41-f641-4c38-9af0-f08551555070' } },
    presentation: { label: `Ticket ${entryId}`, typeLabel: 'Ticket' },
});

/** The composer's message and its triggers, as the New Session draft holds them. */
async function startWithIssue() {
    const account = await createSecretSettingsTestHarness();
    onTestFinished(() => account.dispose());
    const accountLifetime = captureActiveServerAccountScopeLifetime()!;
    const { serverId } = accountLifetime.scope;
    const machine = createMachineFixture({ id: 'laptop', active: true, activeAt: Date.now(), metadata: { ...createMachineFixture().metadata!, displayName: 'Laptop' } });
    await act(async () => publishMachineInventoryForTest(accountLifetime.scope, [machine]));
    const draft: { triggers: SessionInitialTriggerV1[]; attach: (next: readonly PortableComposerAttachmentV1[]) => void } = { triggers: [], attach: () => {} };
    const onUseRequest = vi.fn();
    function Composer() {
        const [attachments, setAttachments] = React.useState<readonly PortableComposerAttachmentV1[]>([ticket('204')]);
        const [triggers, setTriggers] = React.useState<SessionInitialTriggerV1[]>([]);
        draft.triggers = triggers;
        draft.attach = setAttachments;
        const issueReviewers = React.useMemo(() => ({
            requiresProject: false,
            read: () => readIssueReviewers(attachments, triggers),
            confirm: (...[subject, participants, project]: [PortableComposerAttachmentV1, Parameters<typeof confirmIssueReviewers>[3], SessionInitialTriggerV1['project']?]) => {
                const next = confirmIssueReviewers(triggers, attachments, subject, participants, project);
                if (next) setTriggers(next);
                return next ? 'confirmed' as const : 'subjectChanged' as const;
            },
            missingIssue: () => readMissingReviewerIssue(attachments, triggers),
            addIssueAgain: () => {
                const issue = readMissingReviewerIssue(attachments, triggers);
                if (issue) setAttachments([...attachments, issue]);
            },
            remove: () => setTriggers(withoutIssueReviewers),
        }), [attachments, triggers]);
        return <NewSessionStartAsContent maxHeight={640} presentation="sheet" requestClose={() => {}} serverId={serverId}
            profilesListProps={{ customProfiles: [], favoriteProfileIds: [], onFavoriteProfileIdsChange: () => {}, selectedProfileId: null, machineId: 'laptop' }}
            roleSelection={{ value: null, onChange: () => {}, accountLifetime }} folder={{ path: '/work/ledger', machineId: 'laptop' }}
            onUseRequest={onUseRequest} issueReviewers={issueReviewers} />;
    }
    const screen = await renderScreen(<Composer />);
    onTestFinished(screen.unmount);
    const row = () => screen.getTextContent(screen.findByTestId('new-session-issue-reviewers')!);
    const chooseWork = async () => {
        await screen.pressByTestIdAsync('new-session-issue-reviewers-choose');
        const option = () => screen.findByTestId('new-session-issue-reviewers-step')?.findAll((node) =>
            node.props.testID === 'start-as-row:preset:builtin:work' && typeof node.props.onPress === 'function')[0];
        await vi.waitFor(() => expect(option()).toBeDefined());
        await act(async () => option()!.props.onPress());
    };
    return { screen, draft, row, chooseWork, onUseRequest };
}

it('adds nobody until the person confirms, also after choosing a way of working', async () => {
    const { screen, draft, row, chooseWork, onUseRequest } = await startWithIssue();
    expect(row()).toContain(t('newSession.issueReviewers.none', { issue: 'Ticket 204' }));
    await screen.pressByTestIdAsync('start-as-row:way:fixBug');
    expect(onUseRequest).toHaveBeenCalledOnce();
    expect(draft.triggers).toEqual([]);

    await chooseWork();
    expect(draft.triggers).toEqual([]);
    await screen.pressByTestIdAsync('executable-participant-picker-back');
    expect(draft.triggers).toEqual([]);
    expect(row()).toContain(t('newSession.issueReviewers.none', { issue: 'Ticket 204' }));

    await chooseWork();
    await screen.pressByTestIdAsync('executable-participant-picker-done');
    expect(draft.triggers).toMatchObject([{ inputs: { subjectAttachment: ticket('204'), participants: [
        { kind: 'agent', choice: { kind: 'preset', presetId: 'builtin:work' },
            placement: { executionTarget: { machineId: 'laptop' }, directory: { kind: 'path', path: '/work/ledger' } } },
    ] } }]);
    await screen.pressByTestIdAsync('new-session-issue-reviewers-remove');
    expect(draft.triggers).toEqual([]);
});

it('says so and adds nobody when the issue changed while the person was choosing', async () => {
    const { screen, draft, row, chooseWork } = await startWithIssue();
    await chooseWork();
    await act(async () => draft.attach([ticket('205')]));
    await screen.pressByTestIdAsync('executable-participant-picker-done');
    expect(row()).toContain(t('newSession.issueReviewers.changed'));
    expect(draft.triggers).toEqual([]);
});

it('keeps both ways back once the issue is gone: add it again, or take the reviewers off', async () => {
    const { screen, draft, row, chooseWork } = await startWithIssue();
    await chooseWork();
    await screen.pressByTestIdAsync('executable-participant-picker-done');
    await act(async () => draft.attach([]));
    expect(row()).toContain(t('newSession.issueReviewers.missing', { issue: 'Ticket 204' }));
    await screen.pressByTestIdAsync('new-session-issue-reviewers-add-issue');
    expect(row()).not.toContain(t('newSession.issueReviewers.missing', { issue: 'Ticket 204' }));
    expect(draft.triggers).toHaveLength(1);
    await act(async () => draft.attach([]));
    await screen.pressByTestIdAsync('new-session-issue-reviewers-remove');
    expect(draft.triggers).toEqual([]);
    expect(screen.findByTestId('new-session-issue-reviewers')).toBeNull();
});
