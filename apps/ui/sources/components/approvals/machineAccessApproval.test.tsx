import * as React from 'react';
import { Text } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineFixture, createMachineMetadataFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installApprovalCommonModuleMocks } from './approvalsTestHelpers';

installApprovalCommonModuleMocks({ text: () => vi.importActual<typeof import('@/text')>('@/text') });
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
// Loaded after the boundaries, so the sentences read their real words and names.
const { t } = await import('@/text');
const { storage } = await import('@/sync/domains/state/storage');
const { ApprovalPreviewSummary } = await import('./ApprovalPreviewCard');
const { resolveApprovalRequestTitle, useApprovalRequestTitle } = await import('./approvalRequestTitle');
const { ApprovalInboxCard } = await import('@/components/inbox/cards/ApprovalInboxCard');

describe('machine sharing requests', () => {
    beforeEach(async () => { standardCleanup(); await harness.reset(); });
    afterEach(() => standardCleanup());

    const teamId = 'team-design';
    const groupId = 'de0eca2f-c893-4266-bba0-877279be8b25';
    const groupName = 'Release reviewers';
    const team = { kind: 'team', teamId, name: 'Design studio' };
    const group = { kind: 'group', teamId, groupId,
        name: { kind: 'available', label: { content: { t: 'plain', v: groupName }, recipientEnvelope: null } }, teamName: team.name };
    const namedMachineId = '287a7444-7a0b-4a53-9f3c-5b1c0e1f7a11';
    // Never added to the viewer's machines: nothing here can name it.
    const unnamedMachineId = '9b1f6c02-3d5e-4c1a-8a77-0c4e2f9d6b33';
    const person = { kind: 'account', accountId: 'cmaccount0recipient' };
    // What requests stored before this change carry: the raw id stands inside their saved sentence.
    const storedShare = (title: string, machineId: string) => `${title}.\n\nThe owner of ${machineId} can inspect keys and selected credential material delivered there.`;
    const recipients = [
        { principal: person, resolved: { ...person, name: 'Ada Lovelace', firstName: null, lastName: null, username: null, avatarUrl: null }, name: 'Ada Lovelace', id: person.accountId },
        { principal: { kind: 'team', teamId }, resolved: team, name: team.name, id: teamId },
        { principal: { kind: 'group', teamId, groupId }, resolved: group, name: groupName, id: groupId },
    ];

    function MachineAccessApproval({ actionId, actionArgs, title, serverId }: Readonly<{ actionId: string; actionArgs: Readonly<{ serverId: string; machineId: string; principal?: unknown; level?: string; accessClass?: string }>; title: string; serverId: string }>) {
        const preview = { actionId, actionArgs, summary: `${title}.` };
        const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'cli' },
            requestedSurface: 'cli', summary: storedShare(title, actionArgs.machineId), actionId, actionArgs, preview, approval: { flow: 'deferred', result: 'required' },
            executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' }, serverId,
                serverIdentityId: 'srv_home', accountId: 'viewer', actionId, requestId: 'request' } });
        const header = buildApprovalRequestArtifactHeaderV1(request);
        const artifact = { id: 'share-approval', title: request.summary, isDecrypted: true as const, header, rawHeader: header, headerVersion: 1,
            body: JSON.stringify(request), bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, serverId };
        const shown = useApprovalRequestTitle({ storedTitle: storedShare(title, actionArgs.machineId), actionId, actionArgs, preview, status: 'open' }, serverId);
        return <>
            <Text testID="title">{shown.title}</Text>
            <Text testID="detail">{shown.detail ?? ''}</Text>
            <ApprovalPreviewSummary preview={preview} request={{ actionId, actionArgs, status: 'open' }} serverId={serverId} />
            <ApprovalInboxCard artifact={artifact} onPress={() => {}} />
        </>;
    }

    it.each(recipients.flatMap(recipient => [{ ...recipient, known: true }, { ...recipient, known: false }]))(
        'says which Machine is shared with which $principal.kind and what they may do (names known: $known)', async ({ principal, resolved, name, id, known }) => {
        const home = await harness.addHome({ name: 'Home', serverUrl: `https://share-${principal.kind}-${known}.test`, accountId: 'viewer' });
        harness.answer(home, 'POST /v1/session-access/principals/resolve', { body: { v: 1, principals: known ? [resolved] : [] } });
        if (known) storage.getState().applyMachines([createMachineFixture({ id: namedMachineId,
            metadata: createMachineMetadataFixture({ displayName: 'Build runner' }) })], true, { sourceServerId: home });
        const sharedMachineId = known ? namedMachineId : unnamedMachineId;
        const target = { serverId: home, machineId: sharedMachineId };
        for (const [actionId, title, actionArgs] of [
            ['machines.access.grant.set', 'Share a machine', { ...target, principal, level: 'admin' }],
            ['machines.access.grant.remove', 'Remove machine access', { ...target, principal }],
            ['machines.access.leave', 'Leave a machine share', target],
            ['machines.access.prepareKeys', 'Prepare secure machine access', target],
        ] as const) {
            const namesPerson = 'principal' in actionArgs;
            const screen = await renderScreen(<MachineAccessApproval actionId={actionId} actionArgs={actionArgs} title={title} serverId={home} />);
            try {
                await flushHookEffects({ cycles: 25 });
                await vi.waitFor(() => {
                    const text = screen.getTextContent();
                    // The Inbox row reads one line: the title names the Machine, then who and what they may do.
                    const row = String(screen.findByTestId('inbox.approval.share-approval')?.props.accessibilityLabel);
                    for (const hidden of [sharedMachineId, id]) expect(row).not.toContain(hidden);
                    if (actionId === 'machines.access.grant.set') expect(row).toContain(t('machines.sharing.manage'));
                    if (known) {
                        expect(row).toContain('Build runner');
                        if (namesPerson) expect(row).toContain(name);
                        expect(text.split('Build runner').length).toBeGreaterThan(2);
                        if (namesPerson) expect(text.split(name).length).toBeGreaterThan(2);
                    } else {
                        expect(text).toContain(t('machines.sharing.approval.unnamed.machine'));
                        if (namesPerson) expect(text).toContain(t(`machines.sharing.approval.unnamed.${principal.kind as 'account' | 'team' | 'group'}`));
                    }
                    expect(text.includes(t('machines.sharing.manage'))).toBe(actionId === 'machines.access.grant.set');
                });
                expect(screen.getTextContent()).not.toContain(sharedMachineId);
                expect(screen.getTextContent()).not.toContain(id);
            } finally { await screen.unmount(); }
        }
    });

    it('names the computer and the person in the reason of a share that failed, as the row above does', async () => {
        const home = await harness.addHome({ name: 'Home', serverUrl: 'https://share-failed.test', accountId: 'viewer' });
        harness.answer(home, 'POST /v1/session-access/principals/resolve', { body: { v: 1, principals: [recipients[0]!.resolved] } });
        storage.getState().applyMachines([createMachineFixture({ id: namedMachineId,
            metadata: createMachineMetadataFixture({ displayName: 'Build runner' }) })], true, { sourceServerId: home });
        const actionId = 'machines.access.grant.set';
        const actionArgs = { serverId: home, machineId: namedMachineId, principal: person, level: 'view' };
        const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'failed', createdAtMs: 1, updatedAtMs: 2, createdBy: { surface: 'cli' },
            requestedSurface: 'cli', summary: storedShare('Share a machine', namedMachineId), actionId, actionArgs,
            preview: { actionId, actionArgs, summary: 'Share a machine.' }, approval: { flow: 'deferred', result: 'required' },
            decision: { kind: 'approve', decidedAtMs: 2 },
            execution: { executedAtMs: 2, ok: false, error: 'recipient_encryption_incompatible', errorCode: 'recipient_encryption_incompatible' },
            executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' }, serverId: home,
                serverIdentityId: 'srv_home', accountId: 'viewer', actionId, requestId: 'request' } });
        const header = buildApprovalRequestArtifactHeaderV1(request);
        const artifact = { id: 'share-failed', title: request.summary, isDecrypted: true as const, header, rawHeader: header, headerVersion: 1,
            body: JSON.stringify(request), bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 2, serverId: home };
        const screen = await renderScreen(<ApprovalInboxCard artifact={artifact} onPress={() => {}} />);
        try {
            await vi.waitFor(() => expect(String(screen.findByTestId('inbox.approval.share-failed')?.props.accessibilityLabel))
                .toContain(t('machines.sharing.incompatible', { machine: 'Build runner', person: 'Ada Lovelace' })));
        } finally { await screen.unmount(); }
    });

    it.each([
        ['full', 'machines.sharing.accessClass.full'],
        ['restricted', 'machines.sharing.accessClass.restricted'],
        [undefined, 'machines.sharing.approval.accountAccessUnsetFact'],
    ] as const)('names the Account access on the Inbox row that asks to share (%s)', async (accessClass, word) => {
        const home = await harness.addHome({ name: 'Home', serverUrl: `https://share-class-${accessClass}.test`, accountId: 'viewer' });
        harness.answer(home, 'POST /v1/session-access/principals/resolve', { body: { v: 1, principals: [recipients[0]!.resolved] } });
        const screen = await renderScreen(<MachineAccessApproval actionId="machines.access.grant.set" title="Share a machine" serverId={home}
            actionArgs={{ serverId: home, machineId: unnamedMachineId, principal: person, level: 'view', ...(accessClass ? { accessClass } : {}) }} />);
        try {
            await vi.waitFor(() => expect(String(screen.findByTestId('inbox.approval.share-approval')?.props.accessibilityLabel))
                .toContain(joinHappierFacts('Ada Lovelace', t('machines.sharing.use'), t(word))));
        } finally { await screen.unmount(); }
    });

    it.each([
        ['member', 'machines.sharing.memberUsersLead', 'machines.sharing.memberUsersDetail'],
        ['sharedAgent', 'machines.sharing.trustedOsLead', 'machines.sharing.trustedOsDetail'],
        ['unknown', 'machines.sharing.recipientTrustLead', 'machineDetailPage.security.admin.isolationUnknown'],
    ] as const)('words whom to trust from how other people\'s work runs there (%s)', async (runAs, lead, detail) => {
        const home = await harness.addHome({ name: 'Home', serverUrl: `https://share-trust-${runAs}.test`, accountId: 'viewer' });
        harness.answer(home, 'POST /v1/session-access/principals/resolve', { body: { v: 1, principals: [recipients[0]!.resolved] } });
        // Another device may never have read that Machine: its card then claims no shared user.
        if (runAs !== 'unknown') {
            const base = createMachineFixture({ id: namedMachineId, metadata: createMachineMetadataFixture({ displayName: 'Build runner', platform: 'linux',
                agentIsolation: { enabled: true, ...(runAs === 'member' ? { memberProvisioning: 'linuxUsersV1' as const } : {}) } }) });
            storage.getState().applyMachines([{ ...base, daemonState: { ...base.daemonState!,
                agentIsolation: { kind: 'effective', platform: 'linux', agentUser: 'happier-agent' } } }], true, { sourceServerId: home });
        }
        const machine = runAs === 'unknown' ? t('machines.sharing.approval.unnamed.machine') : 'Build runner';
        const target = { serverId: home, machineId: runAs === 'unknown' ? unnamedMachineId : namedMachineId };
        for (const [actionId, title, actionArgs] of [
            ['machines.access.grant.set', 'Share a machine', { ...target, principal: person, level: 'view' }],
            ['machines.access.prepareKeys', 'Prepare secure machine access', target],
        ] as const) {
            const screen = await renderScreen(<ApprovalPreviewSummary preview={{ actionId, actionArgs, summary: `${title}.` }}
                request={{ actionId, actionArgs, status: 'open' }} serverId={home} />);
            try {
                await vi.waitFor(() => {
                    const text = screen.getTextContent();
                    expect(text.split(t(lead, { machine }))).toHaveLength(2);
                    expect(text.split(t(detail, { machine }))).toHaveLength(runAs === 'unknown' ? 1 : 2);
                    expect(text.includes(t('machines.sharing.trustedOsDetail', { machine }))).toBe(runAs === 'sharedAgent');
                });
            } finally { await screen.unmount(); }
        }
    });

    it('never shows the stored Machine id while only the header of a share request is loaded', () => {
        expect(resolveApprovalRequestTitle({ storedTitle: storedShare('Share a machine', unnamedMachineId), actionId: 'machines.access.grant.set' }))
            .toMatchObject({ title: t('actionPresentation.title', { actionId: 'machines.access.grant.set', source: 'Share a machine', subject: null }), detail: null });
    });
});
