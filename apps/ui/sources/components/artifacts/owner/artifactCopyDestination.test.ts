import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { teamDirectoryQueryKeyV1 } from '@happier-dev/protocol/teams';

import { teamCapabilitiesFixture, teamSummaryFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { createHomeGovernanceHarness } from '@/dev/testkit/harness/homeGovernanceHarness';
import { Modal } from '@/modal';
import { getServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { applyTeamsDirectoryFailure, applyTeamsDirectoryPage, beginTeamsDirectoryLoad, resetTeamsSnapshotsForTests } from '@/sync/store/teams/teamsSnapshots';

import { selectArtifactDestination } from './ArtifactCopyDestinationSheet';
import { readArtifactTeamOwnerChoices } from './useArtifactOwnerChoices';

vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

const home = createHomeGovernanceHarness();
const queryKey = teamDirectoryQueryKeyV1({ v: 1, scope: 'member', archived: 'active' });
const member = teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) });
const manager = teamSummaryFixture({ capabilities: teamCapabilitiesFixture({ manageSettings: true }) });

async function setUpDestination(teamsEnabled = true) {
    const homeId = await home.addHome({ name: 'Design Home', serverUrl: 'https://design-home.example', teamsEnabled,
        accountId: 'designer', currentAccount: true });
    const serverId = resolveServerProfileScopeIdForIdentifier(homeId);
    await getServerFeaturesSnapshot({ serverId });
    const lifetime: ServerAccountScopeLifetime = {
        scope: { serverId, accountId: 'designer' }, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }),
    };
    return { lifetime, show: vi.spyOn(Modal, 'show').mockReturnValue('destination') };
}

beforeEach(() => home.reset());

afterEach(async () => {
    vi.restoreAllMocks();
    resetTeamsSnapshotsForTests();
    await home.reset();
});

describe('Artifact copy destination', () => {
    it.each(['empty', 'ineligible Team', 'Teams disabled'] as const)('chooses Yours directly when the resolved directory is %s', async state => {
        const { lifetime, show } = await setUpDestination(state !== 'Teams disabled');
        if (state !== 'Teams disabled') {
            applyTeamsDirectoryPage({ scope: { ...lifetime.scope, accountId: 'other-designer' }, queryKey, items: [manager], observedAt: 1 });
            applyTeamsDirectoryPage({ scope: lifetime.scope, queryKey, items: state === 'empty' ? [] : [member], observedAt: 1 });
        }

        const selected = selectArtifactDestination({ lifetime, purpose: 'copy', isCurrent: () => true });

        expect(show).not.toHaveBeenCalled();
        await expect(selected).resolves.toMatchObject({ kind: 'artifactOwner', owner: null, label: expect.any(String) });
    });

    it.each(['eligible Team', 'more pages', 'loading', 'unavailable', 'stale', 'refreshing'] as const)('keeps the picker when the directory is %s', async state => {
        const { lifetime, show } = await setUpDestination();
        const scope = lifetime.scope;
        if (state === 'loading') beginTeamsDirectoryLoad(scope, queryKey);
        else if (state === 'unavailable') {
            applyTeamsDirectoryFailure({ scope, queryKey, error: { kind: 'unreachable', retryable: true } });
        } else {
            applyTeamsDirectoryPage({ scope, queryKey, observedAt: 1,
                items: state === 'eligible Team' ? [manager] : [], nextCursor: state === 'more pages' ? 'next' : null,
                current: state !== 'stale' });
            if (state === 'refreshing') beginTeamsDirectoryLoad(scope, queryKey);
        }

        const selected = selectArtifactDestination({ lifetime, purpose: 'copy', isCurrent: () => true });

        expect(show).toHaveBeenCalledOnce();
        show.mock.calls[0]![0].onRequestClose?.();
        await expect(selected).resolves.toEqual({ kind: 'cancelled' });
    });

    it('names the Teams a copy can go to only when the whole directory is known', async () => {
        const { lifetime: { scope } } = await setUpDestination();
        expect(readArtifactTeamOwnerChoices(scope)).toBeNull();
        applyTeamsDirectoryPage({ scope, queryKey, items: [member, { ...manager, id: 'managed', name: 'Acme' }], observedAt: 1 });
        expect(readArtifactTeamOwnerChoices(scope)).toEqual([expect.objectContaining({ id: 'managed', title: 'Acme' })]);
    });

    it('keeps explicit owner selection for creation', async () => {
        const { lifetime, show } = await setUpDestination(false);

        const selected = selectArtifactDestination({ lifetime, purpose: 'create', isCurrent: () => true });

        expect(show).toHaveBeenCalledOnce();
        show.mock.calls[0]![0].onRequestClose?.();
        await expect(selected).resolves.toEqual({ kind: 'cancelled' });
    });
});
