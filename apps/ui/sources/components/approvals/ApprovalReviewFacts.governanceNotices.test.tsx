import * as React from 'react';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { buildApprovalPreviewSummary } from '@happier-dev/protocol/actions/actionExecutor';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { HOME_ACCOUNTS_DELETE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/accountLifecycleActionIdsV1';
import { AccountErasureReviewV1Schema } from '@happier-dev/protocol/auth/accountErasureReview';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineFixture, createMachineMetadataFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { readRegisteredStorageState, registerStorageStateReader } from '@/sync/domains/state/storageStateReaderBridge';
import { collectRenderedTestIds } from '@/dev/testkit/render/collectRenderedTestIds';
import { preloadTranslations, setPreferredLanguageFromSettings, t } from '@/text';
import { installApprovalCommonModuleMocks } from './approvalsTestHelpers';

installApprovalCommonModuleMocks({ text: () => vi.importActual<typeof import('@/text')>('@/text') });
const { ApprovalReviewFacts } = await import('./ApprovalReviewFacts');
const { presentActionApproval } = await import('./actionApprovalPresentation');

beforeEach(async () => {
    await preloadTranslations('fr');
    setPreferredLanguageFromSettings('fr');
});
afterEach(() => { standardCleanup(); setPreferredLanguageFromSettings('en'); });

it.each([undefined, 'host'] as const)('names the selected shared credential for signed Start with summary placement %s', async (summaryPlacement) => {
    const actionId = SESSION_SPAWN_NEW_ACTION_ID_V1;
    const spec = getActionSpec(actionId);
    const teamCredentialSources = [{ teamId: 'research', resourceId: 'resource-work', teamName: 'Research', accountName: 'Work account' }];
    const actionArgs = spec.inputSchema.parse({
        executionTarget: { serverId: 'home', machineId: 'workstation' }, directory: { kind: 'managed' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        teamCredentialBindings: [{ v: 1, slot: { kind: 'provider_model' }, teamId: 'research',
            resourceId: 'resource-work', expectedResourceRevision: 4, deliveryMode: 'brokered' }],
    });
    const preview = { summary: buildApprovalPreviewSummary(spec, actionArgs, { teamCredentialSources }), teamCredentialSources };
    const screen = await renderScreen(<ApprovalReviewFacts actionId={actionId} actionArgs={actionArgs}
        preview={preview} summaryPlacement={summaryPlacement} serverId={null} testID="governance-review" />);
    try {
        const text = screen.getTextContent();
        expect(text.split('Utilise le compte partagé Work account de Research.')).toHaveLength(2);
        expect(text).not.toContain('Uses Research');
    } finally { await screen.unmount(); }
});

it('shows the named shared environments and affected member counts in a Home Account erasure review', async () => {
    const actionId = HOME_ACCOUNTS_DELETE_ACTION_ID_V1;
    const spec = getActionSpec(actionId);
    const actionArgs = spec.inputSchema.parse({ accountId: 'home-account' });
    const accountErasure = AccountErasureReviewV1Schema.parse({ sharedEnvironments: [
        { environmentId: 'environment-staging', name: 'Shared staging', memberCount: 3 },
        { environmentId: 'environment-release', name: 'Release rehearsals', memberCount: 1 },
    ] });
    const preview = { summary: buildApprovalPreviewSummary(spec, actionArgs), accountErasure };
    const screen = await renderScreen(<ApprovalReviewFacts actionId={actionId} actionArgs={actionArgs}
        preview={preview} serverId={null} testID="governance-review" />);
    try {
        const text = screen.getTextContent();
        for (const environment of accountErasure.sharedEnvironments) {
            expect(text).toContain(t('homeGovernance.erasureSharedEnvironment', environment));
            expect(text).not.toContain(environment.environmentId);
        }
    } finally { await screen.unmount(); }
});

it('discloses the lost paid period before confirming Team archive', () => {
    const actionId = 'teams.archive';
    const actionArgs = getActionSpec(actionId).inputSchema.parse({ v: 1, teamId: 'team-1' });
    const presentation = presentActionApproval({ kind: 'confirmation', actionId, actionArgs });
    expect(presentation.summary).toContain('tout abonnement actif de l’équipe');
    expect(presentation.summary).toContain('Le reste de la période payée est perdu');
});

it('says what a Team loses and what stays when a shared credential is deleted', () => {
    const spec = getActionSpec('teams.credentials.delete');
    const actionArgs = spec.inputSchema.parse({ resourceId: 'resource-1', expectedRevision: 3 });
    for (const asked of [{}, { kind: 'confirmation' as const }]) {
        expect(presentActionApproval({ ...asked, actionId: 'teams.credentials.delete', actionArgs,
            preview: { summary: buildApprovalPreviewSummary(spec, actionArgs) } }).summary).toBe(t('teams.credentials.delete.body'));
    }
});

it('keeps delete-account consequence alongside named shared environments on account.delete confirmation', () => {
    const spec = getActionSpec('account.delete');
    const actionArgs = spec.inputSchema.parse({ serverId: 'home-1', accountId: 'account-1' });
    const accountErasure = AccountErasureReviewV1Schema.parse({ sharedEnvironments: [
        { environmentId: 'env-prod', name: 'Production', memberCount: 1 },
    ] });
    const presentation = presentActionApproval({
        kind: 'confirmation',
        actionId: 'account.delete',
        actionArgs,
        preview: { summary: buildApprovalPreviewSummary(spec, actionArgs), accountErasure },
    });
    expect(presentation.summary).toContain(t('settingsAccount.deleteAccountConsequence'));
    expect(presentation.summary).toContain('avant de supprimer ton compte');
    expect(presentation.summary).toContain('abonnement');
    expect(presentation.summary).toContain(t('homeGovernance.erasureSharedEnvironment', accountErasure.sharedEnvironments[0]!));
});

it('names the affected project and members in the delete-account dialog and shortens long lists', () => {
    const actionId = 'account.delete';
    const actionArgs = getActionSpec(actionId).inputSchema.parse({ serverId: 'home-1', accountId: 'account-1' });
    const sharedEnvironments = Array.from({ length: 8 }, (_, index) => ({
        environmentId: `env-${index}`, name: `Environment ${index}`, memberCount: 8,
    }));
    const environments = sharedEnvironments.map(({ environmentId }) => ({
        environmentId, projectName: 'Roadmap Project', memberNames: ['Ada Reader', 'Lin Reader', 'Mae Reader', 'Sam Reader', 'Hidden Member'],
    }));
    const present = (sharedEnvironments: unknown, accountErasureSharedEnvironmentDetails: unknown) =>
        presentActionApproval({ kind: 'confirmation', actionId, actionArgs,
            preview: { accountErasure: { sharedEnvironments }, accountErasureSharedEnvironmentDetails } }).summary;
    const summary = present(sharedEnvironments, { environments, unavailable: false });
    expect(summary).toContain('Roadmap Project');
    expect(summary).toContain('Environment 0');
    expect(summary).toContain('Ada Reader');
    expect(summary).not.toContain('Hidden Member');
    expect(summary).not.toContain('Environment 7');
    expect(summary).toContain('4');
    expect(present([], { environments: [], unavailable: true }))
        .toContain(t('homeGovernance.erasureSharedDetailsUnavailable'));
});

it('says before account.delete which deployed apps stay and how to remove them', () => {
    const spec = getActionSpec('account.delete');
    const actionArgs = spec.inputSchema.parse({ serverId: 'home-1', accountId: 'account-1' });
    const accountErasure = AccountErasureReviewV1Schema.parse({ sharedEnvironments: [], remainingDeployments: [
        { environmentId: 'env-shop', targetLinkId: 'link-1', targetKind: 'ownServer', name: 'Shop · Production', place: 'computer', machineIds: ['machine-1'] },
        { environmentId: 'env-news', targetLinkId: 'link-2', targetKind: 'ownServer', name: 'News · Production', place: 'computer', machineIds: ['machine-unknown'] },
        { environmentId: 'env-blog', targetLinkId: 'link-3', targetKind: 'cloudflare-workers', name: 'Blog · Production', place: 'platform' },
    ] });
    const machine = createMachineFixture({ id: 'machine-1', metadata: createMachineMetadataFixture({ host: 'atelier', displayName: 'Atelier' }) });
    const state = readRegisteredStorageState();
    registerStorageStateReader(() => ({ ...state, machineListByServerId: { 'home-1': [machine] } }) as never);
    onTestFinished(() => registerStorageStateReader(() => state as never));
    const { summary } = presentActionApproval({ kind: 'confirmation', actionId: 'account.delete', actionArgs,
        preview: { summary: buildApprovalPreviewSummary(spec, actionArgs), accountErasure } });
    expect(summary).toContain('Shop · Production peut continuer à tourner sur Atelier.');
    expect(summary).toContain('News · Production peut continuer à tourner sur l’ordinateur où tu l’as déployée.');
    expect(summary).toContain('Blog · Production peut rester sur Cloudflare Workers');
    expect(summary).not.toContain('machine-unknown');
    expect(summary).toContain('Docker');
    expect(summary).not.toContain('env-blog');
});

it('tells an administrator that another person’s deployed apps may stay, without a list or Docker advice', () => {
    const spec = getActionSpec(HOME_ACCOUNTS_DELETE_ACTION_ID_V1);
    const actionArgs = spec.inputSchema.parse({ accountId: 'someone-else' });
    const { summary } = presentActionApproval({ kind: 'confirmation', actionId: HOME_ACCOUNTS_DELETE_ACTION_ID_V1, actionArgs,
        preview: { summary: buildApprovalPreviewSummary(spec, actionArgs) } });
    expect(summary).toContain(t('homeGovernance.erasureOtherPersonDeployments'));
    expect(summary).not.toContain('Docker');
});

it('says the store billing warning once, beside its cancellation destinations, in the erasure review', async () => {
    setPreferredLanguageFromSettings('en');
    const actionId = 'account.delete';
    const spec = getActionSpec(actionId);
    const actionArgs = spec.inputSchema.parse({ serverId: 'home-1', accountId: 'account-1' });
    const accountErasure = AccountErasureReviewV1Schema.parse({ sharedEnvironments: [], storeCancellations: [
        { store: 'app_store', url: 'https://apps.apple.com/account/subscriptions' },
        { store: 'play_store', url: 'https://play.google.com/store/account/subscriptions' },
    ] });
    const preview = { summary: buildApprovalPreviewSummary(spec, actionArgs), accountErasure };
    // The confirmation places its summary above these facts, so the summary leaves the warning to them.
    const { summary } = presentActionApproval({ kind: 'confirmation', actionId, actionArgs, preview });
    expect(summary).toContain(t('settingsAccount.deleteAccountConsequence'));
    const screen = await renderScreen(<ApprovalReviewFacts actionId={actionId} actionArgs={actionArgs}
        preview={preview} serverId={null} testID="governance-review" />);
    try {
        const warning = t('settingsAccount.storeCancellationBillingContinues');
        expect(`${summary} ${screen.getTextContent()}`.split(warning)).toHaveLength(2);
        expect(screen.getTextContent().split(warning)).toHaveLength(2);
        expect(screen.getTextContent()).toContain('App Store');
        expect(screen.getTextContent()).toContain('Google Play');
        expect(screen.getTextContent()).toContain('Cancel');
        expect(collectRenderedTestIds(screen.tree.toJSON())).toEqual(expect.arrayContaining([
            'governance-review.store-cancellation-warning',
            'governance-review.store-cancellation.app_store', 'governance-review.store-cancellation.play_store',
        ]));
    } finally { await screen.unmount(); }
});
