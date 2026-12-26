import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { buildApprovalPreviewSummary } from '@happier-dev/protocol/actions/actionExecutor';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { PROJECT_SOURCE_MOVE_TO_TEAM_ACTION_ID_V1, SESSION_ACCESS_CONTEXT_SET_ACTION_ID_V1 as contextAction, SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { teamDirectoryQueryKeyV1 } from '@happier-dev/protocol/teams';
import { TEAM_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/teams/actionIdsV1';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { accountDisplayProfileFixture, homeAccountDetailFixture } from '@/dev/testkit/fixtures/homeGovernanceFixtures';
import { createMachineFixture, createMachineMetadataFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { teamSummaryFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { storage } from '@/sync/domains/state/storage';
import { applyTeamsDirectoryPage } from '@/sync/store/teams/teamsSnapshots';
import { preloadTranslations, setPreferredLanguageFromSettings, t } from '@/text';
import { installApprovalCommonModuleMocks } from './approvalsTestHelpers';

installApprovalCommonModuleMocks({ text: () => vi.importActual<typeof import('@/text')>('@/text') });
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { ApprovalReviewFacts } = await import('./ApprovalReviewFacts');
const { ActionConfirmationReviewFacts } = await import('./ActionConfirmationReview');
const { ActionApprovalFieldsCard } = await import('./ActionApprovalFieldsCard');
const { describeApprovalActionFields } = await import('./approvalFieldValues');

const team = { kind: 'team', teamId: '3d703df7-5a51-4be7-91ec-dc877ae861ab', name: 'Design studio' };
const person = { kind: 'account', accountId: 'f20c797b-449f-4aa6-8b89-01fcfcaed022', name: 'Ada Lovelace',
    firstName: null, lastName: null, username: 'ada', avatarUrl: null };
const sessionId = '67cffe92-bd4e-4b28-8512-706b1cc4ab77';
const ownerInput = { v: 1, name: 'Research team', initialOwnerAccountId: person.accountId, requestKey: 'create-research' };
const homeAccount = homeAccountDetailFixture(person.accountId, { profile: accountDisplayProfileFixture(person.name, { username: 'ada' }) });
const unnamedAccount = homeAccountDetailFixture(person.accountId, { profile: { ...accountDisplayProfileFixture('x'), name: null, firstName: null } });

beforeEach(async () => { standardCleanup(); await harness.reset(); });
afterEach(() => {
    setPreferredLanguageFromSettings('en');
    standardCleanup();
});

it('names what will move and groups document steps in the Source move confirmation', async () => {
    const accountId = 'reviewer';
    const serverId = await harness.addHome({ name: 'Review Home', serverUrl: 'https://governance-review.test', accountId, currentAccount: true });
    const scope = { serverId, accountId };
    const machineId = 'bakery-computer';
    storage.getState().activateProfileScope(scope);
    storage.setState({ settingsScope: scope });
    storage.getState().applyMachines([createMachineFixture({ id: machineId,
        metadata: createMachineMetadataFixture({ displayName: 'Bakery workstation' }) })], true,
    { sourceServerId: serverId, sourceAccountId: accountId });
    storage.getState().markMachineListSettled(serverId);
    applyTeamsDirectoryPage({ scope, queryKey: teamDirectoryQueryKeyV1({ v: 1, scope: 'member', archived: 'active' }), observedAt: 1,
        items: [teamSummaryFixture({ id: team.teamId, name: 'Bakery crew' })] });
    const actionId = PROJECT_SOURCE_MOVE_TO_TEAM_ACTION_ID_V1;
    const actionArgs = getActionSpec(actionId).inputSchema.parse({
        serverId, sourceId: 'bakery-app', expectedRevision: 1, teamId: team.teamId, requestKey: 'move-bakery',
    });
    const artifactIds = ['environment-document', 'target-document', 'receipt-document'];
    const screen = await renderScreen(<ActionConfirmationReviewFacts actionId={actionId} actionArgs={actionArgs}
        preview={{ moveToTeam: { teamId: team.teamId, source: { name: 'Bakery app' },
            machines: [{ machineId, roles: ['target'], encrypted: true }], environments: [{ name: 'Production' }], artifactIds,
            withdrawal: { removableMachineIds: [] },
        }, hostReviewedChildren: { children: artifactIds.map(artifactId => ({
            action: 'artifact.access.grants.set', role: `artifact:${artifactId}`,
        })) } }} serverId={serverId} testID="move-review" />);
    try {
        await vi.waitFor(() => {
            const text = screen.getTextContent();
            expect(text).toContain('Bakery app');
            expect(text).toContain('Bakery crew');
            expect(text).toContain('Bakery workstation');
            expect(text).toContain('Production');
            expect(text).toContain('plaintext accounts');
            expect(text).toContain('3 documents');
            expect(text).toContain('through the Team');
            expect(text).not.toContain(t('approvals.includedStepMachineFromRequest'));
        });
    } finally { await screen.unmount(); }
});

it.each([
    { name: 'a Session’s primary Team', actionId: contextAction, input: { sessionId, primaryTeamId: team.teamId },
        visible: () => team.name, hidden: team.teamId },
    { name: 'the cleared primary Team choice', actionId: contextAction, input: { sessionId, primaryTeamId: null },
        visible: () => `${t('actionConfirmations.governance.status.pending', {
            change: t('actionConfirmations.governance.change.sessionTeamClear'),
        })} ${t('actionConfirmations.governance.sessionTeamGrantsStay')}`,
        absent: () => t('session.access.private') },
    { name: 'a cleared Team description', actionId: 'teams.update',
        input: { v: 1, teamId: team.teamId, description: null }, visible: () => `Description ${t('common.none')}` },
    { name: 'a spawned Session’s primary Team', actionId: SESSION_SPAWN_NEW_ACTION_ID_V1,
        input: { executionTarget: { serverId: 'home', machineId: 'workstation' }, directory: { kind: 'managed' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            primaryTeamId: team.teamId }, visible: () => team.name, hidden: team.teamId },
] as const)('shows $name in the real review body', async ({ actionId, input, visible, ...testCase }) => {
    const home = await harness.addHome({ name: 'Review Home', serverUrl: 'https://governance-review.test', accountId: 'reviewer' });
    harness.answer(home, 'POST /v1/session-access/principals/resolve', {
        select: input => ({ body: { v: 1, principals: (input as { subjects: { kind: string }[] }).subjects
            .map(subject => subject.kind === 'team' ? team : person) } }),
    });
    const spec = getActionSpec(actionId);
    const actionArgs = spec.inputSchema.parse(input);
    const preview = actionId === contextAction ? { summary: buildApprovalPreviewSummary(spec, actionArgs) } : null;
    const screen = await renderScreen(<ApprovalReviewFacts actionId={actionId} actionArgs={actionArgs}
        preview={preview} serverId={home} testID="governance-review" />);
    try {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(visible()));
        if (testCase.absent) expect(screen.getTextContent()).not.toContain(testCase.absent());
        if ('hidden' in testCase) expect(screen.getTextContent()).not.toContain(testCase.hidden);
    } finally { await screen.unmount(); }
});

it.each([
    { viewer: 'unrelated Home admin', related: false, admin: true, name: person.name },
    { viewer: 'unrelated Home member', related: false, admin: false, name: null },
    { viewer: 'related Home admin requester', related: true, admin: true, name: person.name },
    { viewer: 'related Home member', related: true, admin: false, name: null },
])('presents the initial Team owner to a $viewer using that viewer’s read authority', async ({ related, admin, name }) => {
    const home = await harness.addHome({ name: 'Managed Home', serverUrl: 'https://governance-review.test', accountId: 'reviewer' });
    harness.answer(home, 'POST /v1/session-access/principals/resolve', { body: { v: 1, principals: related ? [person] : [] } });
    harness.answer(home, 'POST /v1/home/accounts/get', {
        select: input => {
            if (!admin) return { status: 403, body: { error: 'home_governance_forbidden' } };
            return (input as { accountId?: string }).accountId === person.accountId
                ? { body: homeAccount } : { status: 404, body: { error: 'home_account_not_found' } };
        },
    });
    const actionArgs = getActionSpec(TEAM_CREATE_ACTION_ID_V1).inputSchema.parse(ownerInput);
    const screen = await renderScreen(<ApprovalReviewFacts actionId={TEAM_CREATE_ACTION_ID_V1} actionArgs={actionArgs}
        preview={null} serverId={home} testID="governance-review" />);
    try {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(name ?? t('approvals.referenceNameUnavailable')));
        if (name === null) expect(screen.getTextContent()).not.toContain(person.name);
        expect(screen.getTextContent()).not.toContain(person.accountId);
        await screen.pressByTestIdAsync('approvals.technical-details.header');
        expect(screen.getTextContent()).toContain(person.accountId);
    } finally { await screen.unmount(); }
});

it.each([
    { actionId: 'home.accounts.role.set', input: { accountId: person.accountId, homeRole: 'admin' } },
    { actionId: 'teams.members.add', input: { v: 1, teamId: team.teamId,
        accountId: person.accountId, role: 'member', historyAccess: 'from_membership' } },
] as const)('names an unrelated Home Account in a $actionId review', async ({ actionId, input }) => {
    const home = await harness.addHome({ name: 'Managed Home', serverUrl: 'https://governance-review.test', accountId: 'reviewer' });
    harness.answer(home, 'POST /v1/session-access/principals/resolve', { body: { v: 1, principals: [] } });
    harness.answer(home, 'POST /v1/home/accounts/get', { body: homeAccount });
    const screen = await renderScreen(<ApprovalReviewFacts actionId={actionId}
        actionArgs={getActionSpec(actionId).inputSchema.parse(input)} preview={null} serverId={home} testID="governance-review" />);
    try {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(person.name));
        expect(screen.getTextContent()).not.toContain(person.accountId);
    } finally { await screen.unmount(); }
});

it.each([
    { actionId: 'home.accounts.delete', scenario: 'an Account without a name', answer: { body: unnamedAccount }, unread: false },
    { actionId: 'home.accounts.signOutEverywhere', scenario: 'an Account without a name', answer: { body: unnamedAccount }, unread: false },
    { actionId: 'home.accounts.delete', scenario: 'an Account that is gone',
        answer: { status: 404, body: { error: 'home_account_not_found' } }, unread: true },
] as const)('says which person an irreversible $actionId acts on for $scenario', async ({ actionId, answer, unread }) => {
    const home = await harness.addHome({ name: 'Managed Home', serverUrl: 'https://governance-review.test', accountId: 'reviewer' });
    harness.answer(home, 'POST /v1/home/accounts/get', answer);
    const request = { actionId, actionArgs: getActionSpec(actionId).inputSchema.parse({ accountId: person.accountId }), preview: null };
    // The person's own confirmation, the retained approval and the prompt card in a transcript.
    for (const review of [
        <ActionConfirmationReviewFacts key="confirmation" {...request} serverId={home} testID="governance-review" />,
        <ApprovalReviewFacts key="approval" {...request} serverId={home} testID="governance-review" />,
        <ActionApprovalFieldsCard key="card" presentation={describeApprovalActionFields(request)} request={request} serverId={home}
            collapsed />,
    ]) {
        const screen = await renderScreen(review);
        try {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(person.accountId), { timeout: 5_000 });
            const text = screen.getTextContent();
            expect(text.split(person.accountId)).toHaveLength(2);
            if (review.key !== 'card') expect(text.includes(t('approvals.referenceNameUnavailable'))).toBe(unread);
        } finally { await screen.unmount(); }
    }
});

it('names an Account without a name by its whole ID when its role changes', async () => {
    const home = await harness.addHome({ name: 'Managed Home', serverUrl: 'https://governance-review.test', accountId: 'reviewer' });
    harness.answer(home, 'POST /v1/home/accounts/get', { body: unnamedAccount });
    const screen = await renderScreen(<ApprovalReviewFacts actionId="home.accounts.role.set"
        actionArgs={{ accountId: person.accountId, homeRole: 'admin' }} preview={null} serverId={home} testID="governance-review" />);
    try {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(person.accountId), { timeout: 5_000 });
        expect(screen.getTextContent()).not.toContain(t('approvals.referenceNameUnavailable'));
    } finally { await screen.unmount(); }
});

it('labels the person of a deletion in the App language', async () => {
    await preloadTranslations('de');
    setPreferredLanguageFromSettings('de');
    const home = await harness.addHome({ name: 'Managed Home', serverUrl: 'https://governance-review.test', accountId: 'reviewer' });
    harness.answer(home, 'POST /v1/home/accounts/get', { body: homeAccount });
    const screen = await renderScreen(<ActionConfirmationReviewFacts actionId="home.accounts.delete"
        actionArgs={{ accountId: person.accountId }} preview={null} serverId={home} testID="governance-review" />);
    try {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(`Konto ${person.name}`), { timeout: 5_000 });
    } finally { await screen.unmount(); }
});

it('keeps the unreadable primary Team identity in Technical details', async () => {
    const home = await harness.addHome({ name: 'Review Home', serverUrl: 'https://governance-review.test', accountId: 'reviewer' });
    harness.answer(home, 'POST /v1/session-access/principals/resolve', { body: { v: 1, principals: [] } });
    const screen = await renderScreen(<ApprovalReviewFacts actionId={contextAction}
        actionArgs={{ sessionId, primaryTeamId: team.teamId }} preview={null} serverId={home} testID="governance-review" />);
    try {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(`${t('session.access.context')} —`));
        expect(screen.getTextContent()).toContain(t('approvals.referenceNameUnavailable'));
        expect(screen.getTextContent()).not.toContain(team.teamId);
        await screen.pressByTestIdAsync('approvals.technical-details.header');
        expect(screen.getTextContent()).toContain(team.teamId);
    } finally { await screen.unmount(); }
});

const retainedTeamGrant = { teamId: team.teamId, name: team.name, accessLevel: 'edit' };

it.each([
    { scenario: 'set with a direct Team grant', primaryTeamId: team.teamId, grants: [retainedTeamGrant], readable: true,
        summary: 'Now in Design studio' },
    { scenario: 'clear with a kept grant', primaryTeamId: null, grants: [retainedTeamGrant], readable: true,
        summary: 'Team cleared' },
    { scenario: 'clear with no direct Team grants', primaryTeamId: null, grants: [], readable: true,
        summary: 'Team cleared' },
    { scenario: 'set to an unreadable Team with no direct Team grants', primaryTeamId: team.teamId, grants: [], readable: false,
        summary: 'Now in Unavailable' },
    { scenario: 'set without the grant projection', primaryTeamId: team.teamId, grants: undefined, readable: true,
        summary: 'Completed the request to set the primary Team.', omitAccess: true },
    { scenario: 'clear with a malformed grant projection', primaryTeamId: null, grants: [{ ...retainedTeamGrant, accessLevel: 'invalid' }],
        readable: true, summary: 'Completed the request to clear the primary Team.', omitAccess: true },
    { scenario: 'an executed record with arguments and without results', primaryTeamId: null, grants: undefined, readable: true,
        summary: 'Completed the request to clear the primary Team.', receiptOnly: true, omitAccess: true },
    { scenario: 'set to a named Team in French', primaryTeamId: team.teamId, grants: [], readable: true,
        summary: 'Désormais dans Design studio', language: 'fr' },
    { scenario: 'clear with a kept grant in French', primaryTeamId: null, grants: [retainedTeamGrant], readable: true,
        summary: 'Équipe principale désélectionnée', language: 'fr' },
] as const)('shows the settled Team summary with the committed access for $scenario', async testCase => {
    const { primaryTeamId, grants, readable, summary } = testCase;
    if ('language' in testCase) {
        await preloadTranslations(testCase.language);
        setPreferredLanguageFromSettings(testCase.language);
    }
    const home = await harness.addHome({ name: 'Review Home', serverUrl: 'https://governance-review.test', accountId: 'reviewer' });
    harness.answer(home, 'POST /v1/session-access/principals/resolve', { body: { v: 1, principals: readable ? [team] : [] } });
    const request = { actionArgs: { sessionId, primaryTeamId }, status: 'executed' as const,
        execution: 'receiptOnly' in testCase ? undefined : { ok: true as const, executedAtMs: 1,
            result: { changed: true, primaryTeamId, ...(grants === undefined ? {} : { teamGrants: grants }) } } };
    const screen = await renderScreen(<ApprovalReviewFacts {...request} actionId={contextAction} preview={null} serverId={home} testID="governance-review" />);
    try {
        const access = grants?.length ? `${team.name} — ${t('session.access.edit')}` : t('session.access.noDirectTeamGrants');
        const expected = 'omitAccess' in testCase ? summary : `${summary}\n${access}`;
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(expected));
        if ('omitAccess' in testCase) expect(screen.getTextContent()).not.toContain(access);
        expect(screen.getTextContent()).not.toContain(t('session.access.private'));
        expect(screen.getTextContent()).not.toContain(team.teamId);
    } finally { await screen.unmount(); }
});
