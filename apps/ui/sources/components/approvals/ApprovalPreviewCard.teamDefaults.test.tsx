import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { renderScreen, standardCleanup, teamSummaryFixture } from '@/dev/testkit';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { DISCUSSION_SECOND_OPINION_START_ACTION_ID_V1 } from '@happier-dev/protocol/discussions/idsV1';
import { DiscussionSecondOpinionStartInputV1Schema } from '@happier-dev/protocol/discussions/secondOpinionActions';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { DEFAULT_PROVIDER_SETTINGS_V1 } from '@happier-dev/protocol/providers/settings/v1';
import { ProviderConnectionsCatalogV1Schema, splitProviderSettingsV1 } from '@happier-dev/protocol/providers';
import { createMachineFixture, createMachineMetadataFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { applyProviderCatalogSnapshot } from '@/sync/store/settings/providerCatalogSnapshot';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Platform boundaries only: the Teams directory runs its real owner behind the Home HTTP boundary.
installSettingsViewCommonModuleMocks({ storage: 'real' });
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { ApprovalPreviewFacts } = await import('./ApprovalPreviewCard');
const { ApprovalReviewFacts } = await import('./ApprovalReviewFacts');
const { resetTeamsSnapshotsForTests } = await import('@/sync/store/teams/teamsSnapshots');
const { resetTeamsDirectoryEngineForTests } = await import('@/sync/engine/teams/teamsDirectoryEngine');

const NOTICE = 'approvals.preview.team-credential-defaults';
const TEAMS_LIST_PATH = '/v1/teams/list';

async function renderStartReview(teams: readonly Readonly<{ id: string; name: string }>[]) {
    const home = await harness.addHome({ name: 'Studio', serverUrl: 'https://studio.example', accountId: 'member-a',
        teamsEnabled: true, active: true });
    await harness.selectHomes([home]);
    harness.answer(home, '/v1/home/governance/eligibility/get', { body: { teamsEnabled: true, createTeam: false,
        createTeamForChosenAccount: false, teamCreationPolicy: 'managed_only', administratorNames: [], showTeams: true } });
    harness.answer(home, TEAMS_LIST_PATH, { body: { items: teams.map(team => teamSummaryFixture(team)), nextCursor: null } });
    const screen = await renderScreen(<ApprovalPreviewFacts serverId={home}
        request={{ actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, actionArgs: {} }}
        preview={{ teamCredentialDefaults: 'unavailable_without_requester_team' }} />);
    await waitForHomeGovernance(() => harness.requestsFor(TEAMS_LIST_PATH).length > 0);
    return screen;
}

describe('a start that cannot use Team credential defaults', () => {
    beforeEach(async () => {
        resetTeamsSnapshotsForTests();
        resetTeamsDirectoryEngineForTests();
        await harness.reset();
        await harness.selectHomes([]);
    });
    afterEach(() => standardCleanup());

    it('shows the chosen reviewer preset, computer, model and payer on either Account approval', async () => {
        const accountId = 'member-a';
        const machineId = 'colleague-machine';
        const providerConnectionId = 'pc_reviewer';
        const catalog = ProviderConnectionsCatalogV1Schema.parse({ ...splitProviderSettingsV1(DEFAULT_PROVIDER_SETTINGS_V1).catalog,
            connections: [{ v: 1, id: providerConnectionId, source: { kind: 'contribution', contributionKey: 'acme.gateway/gateway' },
                role: 'named', displayName: 'Review billing', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 }],
        });
        const agentTargetKey = buildBackendTargetKeyV2({ kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } });
        for (const accountEncryptionMode of ['plain', 'e2ee'] as const) {
            const serverId = await harness.addHome({ name: 'Studio', serverUrl: `https://${accountEncryptionMode}.example`, accountId,
                accountEncryptionMode, teamsEnabled: true, active: true,
                ...(accountEncryptionMode === 'e2ee' ? { credentials: { token: createAccountTokenForTests(accountId),
                    secret: encodeBase64(new Uint8Array(32).fill(17), 'base64url') } } : {}) });
            await harness.selectHomes([serverId]);
            await publishMachineInventoryForTest({ serverId, accountId }, [createMachineFixture({ id: machineId,
                metadata: createMachineMetadataFixture({ host: 'review-host', displayName: 'Colleague laptop' }) })]);
            applyProviderCatalogSnapshot({ serverId, accountId }, { status: 'ready', revision: 1, catalog }, true);
            const source = { kind: 'session', message: { kind: 'session', session: { serverId, sessionId: 'source' }, messageId: 'answer' } } as const;
            const reviewer = { participantSlotId: 'reviewer', selection: { kind: 'agent',
                choice: { kind: 'preset', presetId: 'builtin:code', presetName: 'Code reviewer' },
                placement: { executionTarget: { serverId, machineId }, directory: { kind: 'path', path: '/review' } },
                presetEngineFallback: { agentTargetKey, modelSelection: {
                    v: 1, updatedAt: 0, ref: { agentTargetKey, providerConnectionId, modelId: 'review-model' },
                } },
            } } as const;
            const placement = accountEncryptionMode === 'e2ee' ? { requesterAppStartsReviewers: true as const } : {};
            const actionArgs = DiscussionSecondOpinionStartInputV1Schema.parse({
                intent: 'ask', title: 'Review', question: 'Does this hold?', source, publisherSessionId: 'asking-session',
                retry: { creationLocalId: 'create', quoteLocalId: 'quote', questionLocalId: 'ask' },
                reviewers: [reviewer], confirmedPreview: {
                    ...placement, source, sourceAudienceAccountIds: [accountId], sourceContentReady: true,
                    discussionAudienceAccountIds: [accountId], missingDiscussionSourceAccountIds: [],
                    discussionDisclosure: { ok: true }, canGrantSource: false,
                    publisher: { sessionId: 'asking-session', answerPolicy: 'when_addressed', audienceAccountIds: [accountId], disclosure: { ok: true } },
                    reviewers: [{ ...reviewer, sourceAccess: 'read', runtimeAccountId: 'colleague-account', audienceAccountIds: [accountId],
                        missingSourceAccountIds: [], canGrantSource: false, disclosure: { ok: true } }],
                },
            });
            const request = { actionId: DISCUSSION_SECOND_OPINION_START_ACTION_ID_V1, actionArgs } as const;
            const screen = await renderScreen(<ApprovalReviewFacts serverId={serverId} {...request} preview={placement} testID="review" />);
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Review billing'));
            const facts = screen.getTextContent();
            expect(facts.match(/Code reviewer/g)).toHaveLength(1);
            expect(facts.match(/Colleague laptop/g)).toHaveLength(1);
            expect(facts).toContain('review-model');
            await screen.unmount();
        }
    });

    it('says so to a person in a Team', async () => {
        const screen = await renderStartReview([{ id: 'team-1', name: 'Acme' }]);
        await waitForHomeGovernance(() => screen.findByTestId(NOTICE) !== null);
    });

    it('says nothing about a Team to a person without one', async () => {
        const screen = await renderStartReview([]);
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(screen.findByTestId(NOTICE)).toBeNull();
    });
});
