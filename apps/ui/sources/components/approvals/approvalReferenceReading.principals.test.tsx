import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installApprovalCommonModuleMocks } from './approvalsTestHelpers';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { flushHookEffects, renderHook } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { teamMembershipFixture, teamSummaryFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { describeApprovalActionFields } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import * as React from 'react';
import { expandDisclosureAsync, renderScreen } from '@/dev/testkit/render/renderScreen';
import { ActionConfirmationReviewFacts } from './ActionConfirmationReview';
import { ApprovalReviewFacts } from './ApprovalReviewFacts';
import { ActionApprovalFieldsCard } from './ActionApprovalFieldsCard';
import { t } from '@/text';
import { APPROVAL_PROFILE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { TEAM_POLICY_SET_ACTION_ID_V1 } from '@happier-dev/protocol/teams/actionIdsV1';
import { READ_ONLY_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';

installApprovalCommonModuleMocks({ text: () => vi.importActual<typeof import('@/text')>('@/text') });
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { useApprovalReferenceLookup, useApprovalReferenceReading, readApprovalReferenceForConfirmation } = await import('./approvalReferenceReading');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { applyTeamProjection } = await import('@/sync/store/teams/teamsSnapshots');

describe('approval principal names', () => {
    beforeEach(async () => { standardCleanup(); await harness.reset(); });
    afterEach(() => standardCleanup());

    const teamId = 'team-design';
    const groupId = 'de0eca2f-c893-4266-bba0-877279be8b25';
    const profileId = '45f0584c-d64a-4916-9382-00aeb6f9d7fb';
    const profileName = 'Deployment review';
    const groupName = 'Release reviewers';
    const team = { kind: 'team', teamId, name: 'Design studio' };
    const group = { kind: 'group', teamId, groupId,
        name: { kind: 'available', label: { content: { t: 'plain', v: groupName }, recipientEnvelope: null } },
        teamName: team.name };

    function savedProfile(title: string, accountId: string) {
        const header = { kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1, name: title, title };
        return createPlainArtifactHttpFixture({
            id: profileId, title, isDecrypted: true, header, rawHeader: header,
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
            body: JSON.stringify({ kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1, profile: { name: title } }),
        }, accountId);
    }

    it.each([
        { target: 'detached_run', kind: 'step', name: 'Inspect the change' },
        { target: 'detached_run', kind: 'code', name: 'Summarize the result' },
        { target: 'session', kind: 'step', name: 'Discuss the result' },
    ] as const)('names the approval profile on an inline Workflow start for $target/$kind', async ({ target, kind, name }) => {
        const accountId = 'viewer';
        const home = await harness.addHome({ name: 'Approval Home', serverUrl: 'https://workflow-start-profile.test', accountId });
        const looserProfileName = 'Routine work';
        harness.artifacts(home).replaceStoredRow(savedProfile(looserProfileName, accountId));
        const execution = { approvalProfileId: profileId };
        const block = kind === 'step'
            ? { kind, id: 'work', name, execution, document: { text: 'Review the result.', references: [], attachments: [] } }
            : { kind, id: 'work', name, execution, code: 'return { outcome: "continue", data: 42 };', timeoutMs: 1000, input: [] };
        const actionArgs = {
            runId: '344a1e73-9fd5-46a9-8287-daee97bad1d2',
            source: { kind: 'inline', definition: { version: 1, blocks: [block] } },
            executionTarget: { kind: target },
        };
        const screen = await renderScreen(<ApprovalReviewFacts actionId="workflow.run.start" actionArgs={actionArgs}
            preview={null} status="open" serverId={home} testID="workflow-start-review" />);
        try {
            await vi.waitFor(() => {
                const text = screen.getTextContent();
                expect(text).toContain(name);
                expect(text).toContain(looserProfileName);
            });
        } finally { await screen.unmount(); }
    });

    it('names the approval Profile selected for a Session launch and discloses its id separately', async () => {
        const accountId = 'viewer';
        const home = await harness.addHome({ name: 'Approval Home', serverUrl: 'https://startup-profile.test', accountId });
        harness.artifacts(home).replaceStoredRow(savedProfile(profileName, accountId));
        await harness.addHome({ name: 'Focused Home', serverUrl: 'https://other-startup-profile.test', accountId: 'other' });
        const actionArgs = { executionTarget: { serverId: home, machineId: 'machine' },
            directory: { kind: 'path', path: '/repo' }, approvalProfileId: profileId,
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } };
        const screen = await renderScreen(<ApprovalReviewFacts actionId="session.spawn_new" actionArgs={actionArgs}
            preview={null} status="open" serverId={home} testID="session-startup-review" />);
        try {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(profileName));
            expect(screen.getTextContent()).not.toContain(profileId);
            await expandDisclosureAsync(screen.findAllByTestId('approvals.technical-details'));
            expect(screen.getTextContent()).toContain(profileId);
        } finally { await screen.unmount(); }
    });

    it.each([
        { case: 'a saved profile', approvalProfileId: profileId, reads: profileName },
        { case: 'detach', approvalProfileId: null, reads: 'approvalProfilePage.startAccount' },
        // A built-in profile is not an Artifact: it reads by its own name, never as an unreadable one.
        { case: 'a built-in profile', approvalProfileId: READ_ONLY_APPROVAL_PROFILE_ID,
            reads: t('settingsApiTokens.detail.readOnlyActions') },
    ])('reads $case in a Session approval profile change by what it selects', async ({ approvalProfileId, reads }) => {
        const accountId = 'viewer';
        const home = await harness.addHome({ name: 'Approval Home', serverUrl: 'https://session-profile.test', accountId });
        harness.artifacts(home).replaceStoredRow(savedProfile(profileName, accountId));
        await harness.addHome({ name: 'Focused Home', serverUrl: 'https://other-session-profile.test', accountId: 'other' });
        const expected = approvalProfileId === null ? t(reads as 'approvalProfilePage.startAccount') : reads;
        const screen = await renderScreen(<ApprovalReviewFacts actionId="session.approval_profile.set"
            actionArgs={{ sessionId: 'session-1', serverId: home, expectedMetadataRevision: 3, approvalProfileId }}
            preview={null} status="open" serverId={home} testID="session-profile-review" />);
        try {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(expected));
            const text = screen.getTextContent();
            expect(text).not.toContain(profileId);
            expect(text).not.toContain(t('teams.settings.memberDefaults.approvalProfileNone'));
        } finally { await screen.unmount(); }
    });

    it.each([
        { case: 'a built-in profile', id: READ_ONLY_APPROVAL_PROFILE_ID,
            reads: { text: t('settingsApiTokens.detail.readOnlyActions'), named: true } },
        // Only the exact built-in ids carry a built-in name; any other builtin: id stays unreadable, and says so.
        { case: 'an unknown builtin: id', id: 'builtin:read_only_v2',
            reads: { text: t('approvalProfilePage.unreadableProfile'), named: false, explained: true } },
    ])('reads $case the same in the approval card and its confirmation', async ({ id, reads }) => {
        const home = await harness.addHome({ name: 'Approval Home', serverUrl: 'https://builtin-profile.test', accountId: 'viewer' });
        await harness.addHome({ name: 'Focused Home', serverUrl: 'https://other-builtin-profile.test', accountId: 'other' });
        const reference = { kind: 'approvalProfile' as const, id };
        const hook = await renderHook(() => useApprovalReferenceReading(reference, id, home), { flushOptions: { cycles: 25 } });
        await flushHookEffects({ cycles: 25 });
        expect(hook.getCurrent()).toMatchObject(reads);
        const account = await captureLazyActionAccountContext(home);
        try { expect(await readApprovalReferenceForConfirmation(reference, account)).toMatchObject(reads); }
        finally { account.dispose(); }
        await hook.unmount();
    });

    it('looks nothing up when a request clears the profile, so Approve never waits for it', async () => {
        const home = await harness.addHome({ name: 'Approval Home', serverUrl: 'https://cleared-profile.test', accountId: 'viewer' });
        const waits: boolean[] = [];
        const reference = { kind: 'approvalProfile' as const, id: null, unset: 'accountSettings' as const };
        const hook = await renderHook(() => { waits.push(useApprovalReferenceLookup(reference, home).resolving); }, { flushOptions: { cycles: 25 } });
        expect(waits).not.toContain(true);
        await hook.unmount();
    });

    it('says plainly that this device can\'t show a profile, folded, open and in the confirmation', async () => {
        const home = await harness.addHome({ name: 'Approval Home', serverUrl: 'https://unreadable-profile.test', accountId: 'viewer' });
        await harness.addHome({ name: 'Focused Home', serverUrl: 'https://other-unreadable-profile.test', accountId: 'other' });
        const id = 'profile-removed-or-unshared';
        const sentence = t('approvalProfilePage.unreadableProfile');
        const presentation = describeApprovalActionFields({ actionId: 'session.approval_profile.set',
            actionArgs: { sessionId: 'session-1', serverId: home, expectedMetadataRevision: 3, approvalProfileId: id } });
        for (const collapsed of [true, false]) {
            const screen = await renderScreen(<ActionApprovalFieldsCard collapsed={collapsed} serverId={home} presentation={presentation} />);
            try { await vi.waitFor(() => expect(screen.getTextContent()).toContain(sentence)); }
            finally { await screen.unmount(); }
        }
        const reference = { kind: 'approvalProfile' as const, id };
        const account = await captureLazyActionAccountContext(home);
        try {
            const reading = await readApprovalReferenceForConfirmation(reference, account);
            expect(reading).toMatchObject({ text: sentence, named: false, explained: true });
            // Approve stays on: the reading never withholds the approval.
            expect(reading).not.toHaveProperty('withholdsApproval', true);
        } finally { account.dispose(); }
    });

    it.each([
        { operation: 'Team default', change: { managedDefaults: { team: { approvalProfileId: profileId }, groups: {} } }, names: [profileName] },
        { operation: 'Group override', change: { managedGroupDefaults: { teamGroupId: groupId, defaults: { approvalProfileId: profileId } } },
            names: [groupName, profileName] },
        { operation: 'Group clear', change: { managedGroupDefaults: { teamGroupId: groupId, defaults: null } }, names: [groupName] },
        { operation: 'Team defaults with a Group override',
            change: { managedDefaults: { team: {}, groups: { [groupId]: { approvalProfileId: profileId } } } },
            names: [groupName, profileName] },
    ])('names the operands in a $operation approval from its Home', async ({ change, names }) => {
        const accountId = 'viewer';
        const home = await harness.addHome({ name: 'Approval Home', serverUrl: 'https://team-policy-review.test', accountId });
        harness.answer(home, 'POST /v1/session-access/principals/resolve', {
            select: input => ({ body: { v: 1, principals: (input as { subjects: { kind: string }[] }).subjects
                .map(subject => subject.kind === 'group' ? group : team) } }),
        });
        harness.artifacts(home).replaceStoredRow(savedProfile(profileName, 'profile-author'));
        harness.artifacts(home).seedAccountGrant(profileId, accountId, 'view');
        await harness.addHome({ name: 'Focused Home', serverUrl: 'https://other-policy-review.test', accountId: 'other' });
        const screen = await renderScreen(<ApprovalReviewFacts actionId={TEAM_POLICY_SET_ACTION_ID_V1}
            actionArgs={{ v: 1, teamId, ...change }} preview={null} status="open" serverId={home} testID="team-policy-review" />);
        try {
            await vi.waitFor(() => {
                const text = screen.getTextContent();
                expect(text).toContain(team.name);
                for (const name of names) expect(text).toContain(name);
                expect(text).not.toContain(profileId);
                expect(text).not.toContain(groupId);
            });
            const reads = harness.requestsFor('/v1/artifacts/read');
            expect(reads.map(read => ({ serverId: read.serverId, input: read.input }))).toEqual(
                names.includes(profileName) ? [{ serverId: home, input: { artifactIds: [profileId], projection: 'headers' } }] : []);
        } finally { await screen.unmount(); }
    });

    it.each([
        { operation: 'Group override', change: { managedGroupDefaults: { teamGroupId: groupId, defaults: { approvalProfileId: null } } }, reads: 'approvals.projectFields.profileEachAccount' as const },
        { operation: 'Team default', change: { managedDefaults: { team: { approvalProfileId: null }, groups: {} } }, reads: 'approvals.projectFields.profileEachAccount' as const },
        { operation: 'Group override without a profile field', change: { managedGroupDefaults: { teamGroupId: groupId, defaults: {} } }, reads: 'approvals.projectFields.profileNotSet' as const },
        { operation: 'Team defaults clear', change: { managedDefaults: null }, reads: 'approvals.projectFields.profileNotSet' as const },
    ])('reads what applies without a profile in a $operation approval, never a bare None (SEC-REVIEW F1, F2)', async ({ change, reads }) => {
        const home = await harness.addHome({ name: 'Approval Home', serverUrl: 'https://builtin-policy-review.test', accountId: 'viewer' });
        harness.answer(home, 'POST /v1/session-access/principals/resolve', {
            select: input => ({ body: { v: 1, principals: (input as { subjects: { kind: string }[] }).subjects
                .map(subject => subject.kind === 'group' ? group : team) } }),
        });
        const screen = await renderScreen(<ApprovalReviewFacts actionId={TEAM_POLICY_SET_ACTION_ID_V1}
            actionArgs={{ v: 1, teamId, ...change }} preview={null} status="open" serverId={home} testID="team-policy-choice" />);
        try {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(team.name));
            const label = t('teams.settings.memberDefaults.approvalProfile');
            expect(screen.getTextContent()).toContain(`${label} ${t(reads)}`);
            expect(harness.requestsFor('/v1/artifacts/read')).toHaveLength(0);
        } finally { await screen.unmount(); }
    });

    it('uses an em dash for a Group, and says so for a profile, the approver cannot read', async () => {
        const home = await harness.addHome({ name: 'Approval Home', serverUrl: 'https://private-policy-review.test', accountId: 'viewer' });
        harness.answer(home, 'POST /v1/session-access/principals/resolve', {
            select: input => ({ body: { v: 1, principals: (input as { subjects: { kind: string }[] }).subjects
                .flatMap(subject => subject.kind === 'team' ? [team] : []) } }),
        });
        harness.artifacts(home).replaceStoredRow(savedProfile('Unshared profile', 'profile-author'));
        const focusedHome = await harness.addHome({ name: 'Focused Home', serverUrl: 'https://other-policy-review.test', accountId: 'other' });
        harness.artifacts(focusedHome).replaceStoredRow(savedProfile('Other Home profile', 'other'));
        const screen = await renderScreen(<ApprovalReviewFacts actionId={TEAM_POLICY_SET_ACTION_ID_V1}
            actionArgs={{ v: 1, teamId, managedGroupDefaults: { teamGroupId: groupId, defaults: { approvalProfileId: profileId } } }}
            preview={null} status="open" serverId={home} testID="unavailable-policy-review" />);
        try {
            await vi.waitFor(() => {
                const text = screen.getTextContent();
                expect(text).toContain(team.name);
                // The Group stays a dash; the unreadable profile says so, and neither id shows (J12).
                expect(text.split('—')).toHaveLength(2);
                expect(text).toContain(t('approvalProfilePage.unreadableProfile'));
                for (const hidden of [groupId, profileId, 'Unshared profile', 'Other Home profile']) expect(text).not.toContain(hidden);
            });
        } finally { await screen.unmount(); }
    });

    it('renders the grant recipient name in confirmation and approval Details instead of principal JSON', async () => {
        const home = await harness.addHome({ name: 'Home', serverUrl: 'https://grant-details.test',
            accountId: 'viewer', serverIdentityId: 'srv_grant' });
        // A Machine manager may edit an existing grant without a friendship with its recipient.
        // The sharing read already acknowledged the name; directory discovery can legitimately return no match.
        harness.answer(home, 'POST /v1/session-access/principals/resolve', { body: { v: 1, principals: [] } });
        const principal = { kind: 'account', accountId: 'recipient' };
        {
            const screen = await renderScreen(<ActionConfirmationReviewFacts actionId="machines.access.grant.set"
                actionArgs={{ serverId: home, machineId: 'machine', principal, level: 'admin' }} preview={null}
                principalNames={new Map([['account:recipient', 'ml5b-manager']])} serverId={home} testID="confirmation" />);
            await flushHookEffects({ cycles: 25 });
            expect(screen.getTextContent()).toContain('ml5b-manager');
            expect(screen.getTextContent()).not.toContain(JSON.stringify(principal));
            await screen.unmount();
        }
    });

    it('names a Team membership through the exact authorized member read for display and confirmation', async () => {
        const home = await harness.addHome({ name: 'Approval Home', serverUrl: 'https://approval-member.test',
            accountId: 'viewer', serverIdentityId: 'srv_member' });
        const member = teamMembershipFixture({ id: 'membership-ada', teamId: 'team-design' });
        harness.answer(home, '/v1/teams/members/get', { body: member });
        await harness.addHome({ name: 'Focused Home', serverUrl: 'https://other-member.test', accountId: 'other' });
        const row = describeApprovalActionFields({ actionId: 'teams.members.remove',
            actionArgs: { v: 1, teamId: member.teamId, membershipId: member.id } }).rows.find(row => row.path === 'membershipId');
        const reference = row?.kind === 'value' ? row.reference : undefined;
        const hook = await renderHook(() => useApprovalReferenceReading(reference, member.id, home), { flushOptions: { cycles: 25 } });
        await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ text: 'Ada', named: true }), { timeout: 5_000 });
        const reads = harness.requestsFor('/v1/teams/members/get').length;
        expect(reads).toBe(1);
        await hook.rerender();
        await flushHookEffects({ cycles: 25 });
        expect(harness.requestsFor('/v1/teams/members/get')).toHaveLength(reads);
        const account = await captureLazyActionAccountContext(home);
        try { expect(await readApprovalReferenceForConfirmation(reference, account)).toMatchObject({ text: 'Ada', named: true }); }
        finally { account.dispose(); }
        expect(harness.requestsFor('/v1/teams/members/get').every(request => request.serverId === home
            && JSON.stringify(request.input) === JSON.stringify({ v: 1, teamId: member.teamId, membershipId: member.id }))).toBe(true);
        await hook.unmount();
    });

    it('names a Team member without a name by the whole Account ID', async () => {
        const home = await harness.addHome({ name: 'Approval Home', serverUrl: 'https://unnamed-member.test',
            accountId: 'viewer', serverIdentityId: 'srv_unnamed_member' });
        const accountId = 'f20c797b-449f-4aa6-8b89-01fcfcaed022';
        const fixture = teamMembershipFixture({ id: 'membership-unnamed', teamId: 'team-design', accountId });
        harness.answer(home, '/v1/teams/members/get', { body: { ...fixture,
            account: { ...fixture.account, name: null, firstName: null, lastName: null, username: null } } });
        const account = await captureLazyActionAccountContext(home);
        try {
            expect(await readApprovalReferenceForConfirmation({ kind: 'teamMembership', id: fixture.id, teamId: fixture.teamId }, account))
                .toMatchObject({ text: accountId, named: true });
        } finally { account.dispose(); }
    });

    it.each([403, 404])('keeps an unreadable membership literal when its Home refuses the name (%s)', async status => {
        const home = await harness.addHome({ name: 'Approval Home', serverUrl: 'https://unreadable-member.test',
            accountId: 'viewer', serverIdentityId: 'srv_unreadable_member' });
        harness.answer(home, '/v1/teams/members/get', { status, body: { error: status === 403 ? 'forbidden' : 'not_found' } });
        const row = describeApprovalActionFields({ actionId: 'teams.members.remove',
            actionArgs: { v: 1, teamId: 'team-design', membershipId: 'membership-private' } }).rows.find(row => row.path === 'membershipId');
        const reference = row?.kind === 'value' ? row.reference : undefined;
        const hook = await renderHook(() => useApprovalReferenceReading(reference, 'membership-private', home), { flushOptions: { cycles: 25 } });
        await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ text: 'membership-private', named: false }), { timeout: 5_000 });
        expect(hook.getCurrent().resolving).not.toBe(true);
        const account = await captureLazyActionAccountContext(home);
        try { expect(await readApprovalReferenceForConfirmation(reference, account)).toMatchObject({ text: 'membership-private', named: false }); }
        finally { account.dispose(); }
        await hook.unmount();
    });

    it.each([
        { reference: { kind: 'account' as const, id: 'recipient' }, subject: { kind: 'account', accountId: 'recipient' },
            summary: { kind: 'account', accountId: 'recipient', name: 'Ada Lovelace', firstName: null, lastName: null,
                username: 'ada', avatarUrl: null }, name: 'Ada Lovelace' },
        { reference: { kind: 'team' as const, id: 'team' }, subject: { kind: 'team', teamId: 'team' },
            summary: { kind: 'team', teamId: 'team', name: 'Design studio' }, name: 'Design studio' },
        { reference: { kind: 'teamModel' as const, id: 'shared-model', teamId: 'team', resourceId: 'resource-model',
            agentTargetKey: 'agent:happier.agent.codex/codex' }, subject: { kind: 'team', teamId: 'team' },
            summary: { kind: 'team', teamId: 'team', name: 'Design studio' }, name: 'shared-model · Design studio' },
        { reference: { kind: 'group' as const, id: 'group', teamId: 'team' }, subject: { kind: 'group', teamId: 'team', groupId: 'group' },
            summary: { kind: 'group', teamId: 'team', groupId: 'group',
                name: { kind: 'available', label: { content: { t: 'plain', v: 'Reviewers' }, recipientEnvelope: null } },
                teamName: 'Design studio' },
            name: 'Reviewers, Design studio' },
    ])('names $reference.kind in the approval Home for display and confirmation', async ({ reference, subject, summary, name }) => {
        const home = await harness.addHome({ name: 'Approval Home', serverUrl: 'https://approval-principal.test',
            accountId: 'viewer', serverIdentityId: 'srv_principal' });
        harness.answer(home, 'POST /v1/session-access/principals/resolve', { body: { v: 1, principals: [summary] } });
        await harness.addHome({ name: 'Focused Home', serverUrl: 'https://focused-principal.test', accountId: 'other',
            serverIdentityId: 'srv_other_principal' });
        const hook = await renderHook(() => useApprovalReferenceReading(reference, reference.id, home), { flushOptions: { cycles: 25 } });
        await flushHookEffects({ cycles: 25 });
        expect(hook.getCurrent()).toMatchObject({ text: name, named: true });
        const initialReads = harness.requestsFor('/v1/session-access/principals/resolve').length;
        expect(initialReads).toBe(1);
        await hook.rerender();
        await flushHookEffects({ cycles: 25 });
        expect(harness.requestsFor('/v1/session-access/principals/resolve')).toHaveLength(initialReads);
        const account = await captureLazyActionAccountContext(home);
        try { expect(await readApprovalReferenceForConfirmation(reference, account)).toMatchObject({ text: name, named: true }); }
        finally { account.dispose(); }
        const requests = harness.requestsFor('/v1/session-access/principals/resolve');
        expect(requests.length).toBeGreaterThan(0);
        expect(requests.every(request => request.serverId === home && JSON.stringify(request.input) === JSON.stringify({ v: 1, subjects: [subject] }))).toBe(true);
        await hook.unmount();
    });

    it('shows the existing loading presentation until an exact principal name settles, including after remount', async () => {
        const home = await harness.addHome({ name: 'Approval Home', serverUrl: 'https://pending-principal.test',
            accountId: 'viewer', serverIdentityId: 'srv_pending_principal' });
        let release!: () => void;
        const response = new Promise<void>(resolve => { release = resolve; });
        harness.answer(home, 'POST /v1/session-access/principals/resolve', { respondAfter: response,
            body: { v: 1, principals: [{ kind: 'account', accountId: 'recipient', name: 'Ada Lovelace',
                firstName: null, lastName: null, username: 'ada', avatarUrl: null }] } });
        const reference = { kind: 'account' as const, id: 'recipient' };
        const mount = () => renderHook(() => useApprovalReferenceReading(reference, reference.id, home),
            { flushOptions: { cycles: 25 } });
        const first = await mount();
        expect(first.getCurrent()).toMatchObject({ resolving: true });
        expect(first.getCurrent().text).not.toBe(reference.id);
        await first.unmount();
        const remounted = await mount();
        expect(remounted.getCurrent()).toMatchObject({ resolving: true });
        expect(remounted.getCurrent().text).not.toBe(reference.id);
        release();
        await flushHookEffects({ cycles: 25 });
        expect(remounted.getCurrent()).toMatchObject({ text: 'Ada Lovelace', named: true });
        expect(remounted.getCurrent().resolving).not.toBe(true);
        await remounted.unmount();
    });

    it('names a Team its open page already reads when the Home resolves no sharing name for it', async () => {
        const home = await harness.addHome({ name: 'Approval Home', serverUrl: 'https://administered-team.test',
            accountId: 'viewer', serverIdentityId: 'srv_administered_team' });
        // The Home's owner administers a Team without being its member, so it is no sharing recipient of theirs.
        harness.answer(home, 'POST /v1/session-access/principals/resolve', { body: { v: 1, principals: [] } });
        // Team pages and approvals both key the Home by its identity, not by its address.
        const scope = { serverId: 'srv_administered_team', accountId: 'viewer' };
        applyTeamProjection({ scope, address: { serverId: scope.serverId, teamId },
            team: teamSummaryFixture({ id: teamId, name: 'Design studio' }), observedAt: 1 });
        const reference = { kind: 'team' as const, id: teamId };
        const hook = await renderHook(() => useApprovalReferenceReading(reference, reference.id, home), { flushOptions: { cycles: 25 } });
        await flushHookEffects({ cycles: 25 });
        expect(hook.getCurrent()).toMatchObject({ text: 'Design studio', named: true });
        await hook.unmount();
    });

    it('does no principal discovery for another reference and keeps an undiscoverable Account literal', async () => {
        const home = await harness.addHome({ name: 'Approval Home', serverUrl: 'https://unavailable-principal.test',
            accountId: 'viewer', serverIdentityId: 'srv_unavailable_principal' });
        harness.answer(home, 'POST /v1/session-access/principals/resolve', { body: { v: 1, principals: [] } });
        const unrelated = await renderHook(() => useApprovalReferenceReading({ kind: 'home', id: home }, home, home));
        expect(harness.requestsFor('/v1/session-access/principals/resolve')).toHaveLength(0);
        await unrelated.unmount();
        const hook = await renderHook(() => useApprovalReferenceReading({ kind: 'account', id: 'missing' }, 'missing', home),
            { flushOptions: { cycles: 25 } });
        await flushHookEffects({ cycles: 25 });
        expect(hook.getCurrent()).toMatchObject({ text: 'missing', named: false });
        expect(hook.getCurrent().resolving).not.toBe(true);
        await hook.unmount();
    });
});
