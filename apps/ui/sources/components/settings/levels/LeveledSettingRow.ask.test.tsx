import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DiscussionCreateRequestV1Schema } from '@happier-dev/protocol/discussions/api';
import { bindHomeDomainActionHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { HELPER_QUIET_REPORT_SETTING_ID, type LeveledSettingValueV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';
import type { TeamMembershipV1 } from '@happier-dev/protocol/teams';
import { resolveLeveledSettingV1 } from '@happier-dev/protocol/teams/managedDefaults';

import { renderScreen, standardCleanup, teamMembershipFixture } from '@/dev/testkit';
import {
    answerDiscussionThreadForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import type { LeveledSettingState } from '@/hooks/settings/useLeveledSetting';

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { LeveledSettingRow } = await import('./LeveledSettingRow');
const { LeveledSettingPlacesContext } = await import('./leveledSettingPlaces');
const { HELPER_QUIET_REPORT_OPTIONS, helperQuietReportWords } = await import('./helperQuietReportWords');
const { resetTeamsDirectoryEngineForTests } = await import('@/sync/engine/teams/teamsDirectoryEngine');
const { resetTeamsSnapshotsForTests } = await import('@/sync/store/teams/teamsSnapshots');
const { resetTeamActionClientForTests } = await import('@/sync/ops/teams/teamActionClient');

type State = LeveledSettingState<LeveledSettingValueV1<typeof HELPER_QUIET_REPORT_SETTING_ID>>;
type Lock = NonNullable<State['lock']>;

const accountId = 'account-maya';
const nora = 'account-nora';
const teamId = 'team-1';
const settingId = HELPER_QUIET_REPORT_SETTING_ID;
const rosterPath = bindHomeDomainActionHttpRequestV1('teams.members.list', { v: 1, teamId, filter: 'owners_admins' }).path;
const roster = (...items: TeamMembershipV1[]) => ({ body: { items, nextCursor: null } });
const admin = teamMembershipFixture({ id: 'membership-nora', accountId: nora, role: 'admin' });

async function resetHome() {
    resetTeamsDirectoryEngineForTests();
    resetTeamsSnapshotsForTests();
    resetTeamActionClientForTests();
    await home.reset();
}
beforeEach(resetHome);
afterEach(async () => { standardCleanup(); await resetHome(); });

let opened = 0;
async function addHome() {
    opened += 1;
    const serverId = await home.addHome({ name: 'Ask Home', serverUrl: `https://ask-row-${opened}.example.test`, accountId, currentAccount: true,
        teamsEnabled: true, conversationsEnabled: true });
    return { serverId, accountId };
}

/** The Quiet helper of a Team that fixed fifteen minutes, where twenty of your own wait. */
async function renderFixed(scope: Readonly<{ serverId: string; accountId: string }>, options: Readonly<{ lock?: Lock; source?: 'team' | 'policy'; openTeam?: () => void }> = {}) {
    const { lock = { organization: 'Little Kiln' }, source = 'team' } = options;
    const value = { afterMinutes: 15 };
    const mine = { afterMinutes: 20 };
    const counts = { status: 'available', source, value, lock, groupConflict: false } as State['counts'];
    return renderScreen(<LeveledSettingPlacesContext.Provider value={{ openTeam: options.openTeam }}>
        <LeveledSettingRow<LeveledSettingValueV1<typeof settingId>> testID="row" title="Quiet helper" subtitle="Helper" options={HELPER_QUIET_REPORT_OPTIONS} words={helperQuietReportWords}
            state={{ status: 'ready', own: { state: 'unset' }, counts, next: resolveLeveledSettingV1({ id: settingId }),
                candidates: [{ source, names: {}, value }, { source: 'member', names: {}, value: mine }], names: { projectName: 'shop', teamName: 'Little Kiln' }, lock,
                team: { scope, teamId, settingId }, canEdit: false, binding: null, saving: false, failure: null,
                choose: async () => {}, reset: async () => {}, retry: async () => {} }} />
    </LeveledSettingPlacesContext.Provider>);
}
type Screen = Awaited<ReturnType<typeof renderFixed>>;
const shown = (screen: Screen, id: string) => waitForHomeGovernance(() => expect(screen.findByTestId(id)).toBeTruthy());
const questions = () => home.requestsFor('/v1/discussions').filter(({ method }) => method === 'POST').map(({ input }) => DiscussionCreateRequestV1Schema.parse(input));

describe('asking whoever can change a value the Team fixed', () => {
    it('looks the person up only once the answer is open, and sends the question as it was read and changed', async () => {
        const scope = await addHome();
        home.answer(scope.serverId, rosterPath, roster(admin));
        const thread = answerDiscussionThreadForTests(home, scope.serverId, { accountId, loseCreate: false, loseFirstRejoin: false });
        const screen = await renderFixed(scope);
        expect(home.requestsFor(rosterPath)).toHaveLength(0);

        await screen.pressByTestIdAsync('row.source');
        await shown(screen, 'row.ask');
        await screen.pressByTestIdAsync('row.ask');
        // Your own choice that waits is in the question.
        expect(screen.findByTestId('row.askBox.text')?.props.value).toContain(helperQuietReportWords.field({ afterMinutes: 20 }));
        await act(async () => { screen.changeTextByTestId('row.askBox.text', 'May I choose twenty minutes?'); });
        await screen.pressByTestIdAsync('row.askBox.send');
        await shown(screen, 'row.asked');
        expect(screen.findByTestId('row.askBox')).toBeNull();
        expect(screen.findByTestId('row.ask')).toBeNull();
        expect(thread.messages).toHaveLength(1);
        expect(JSON.stringify(thread.messages[0]?.content)).toContain('May I choose twenty minutes?');
        expect(questions()[0]?.participants).toEqual([{ kind: 'account', accountId: nora }]);

        // It stays asked while the answer closes and opens.
        await screen.pressByTestIdAsync('row.source');
        await screen.pressByTestIdAsync('row.source');
        expect(screen.findByTestId('row.asked.open')).toBeTruthy();
        await screen.unmount();
    });

    it('keeps the words when the answer got lost, and trying again leaves one question', async () => {
        const scope = await addHome();
        home.answer(scope.serverId, rosterPath, roster(admin));
        const thread = answerDiscussionThreadForTests(home, scope.serverId, { accountId, loseCreate: true, loseFirstRejoin: true });
        const screen = await renderFixed(scope);
        await screen.pressByTestIdAsync('row.source');
        await shown(screen, 'row.ask');
        await screen.pressByTestIdAsync('row.ask');
        await screen.pressByTestIdAsync('row.askBox.send');
        await shown(screen, 'row.askBox.failed');
        // It may have arrived: other words would be a second question.
        expect(screen.findByTestId('row.askBox.text')?.props.editable).toBe(false);

        await screen.pressByTestIdAsync('row.askBox.send');
        await shown(screen, 'row.asked');
        expect(thread.messages).toHaveLength(1);
        expect(new Set(questions().map(({ creationLocalId }) => creationLocalId)).size).toBe(1);
        await screen.unmount();
    });

    it('says why nobody is shown and looks again', async () => {
        const scope = await addHome();
        home.answer(scope.serverId, rosterPath, { status: 503, body: { error: 'service_unavailable' } });
        const screen = await renderFixed(scope);
        await screen.pressByTestIdAsync('row.source');
        await shown(screen, 'row.ask.failed');
        home.answer(scope.serverId, rosterPath, roster(admin));
        await screen.pressByTestIdAsync('row.ask.failed-action');
        await shown(screen, 'row.ask');
        await screen.unmount();
    });

    it('says so when nobody else can change it', async () => {
        const scope = await addHome();
        home.answer(scope.serverId, rosterPath, roster());
        const screen = await renderFixed(scope);
        await screen.pressByTestIdAsync('row.source');
        await shown(screen, 'row.ask.nobody');
        expect(screen.findByTestId('row.ask')).toBeNull();
        await screen.unmount();
    });

    it('leads a person who may change it to the Team instead', async () => {
        const scope = await addHome();
        home.answer(scope.serverId, rosterPath, roster(admin));
        const screen = await renderFixed(scope, { openTeam: () => {} });
        await screen.pressByTestIdAsync('row.source');
        expect(screen.findByTestId('row.openTeam')).toBeTruthy();
        expect(home.requestsFor(rosterPath)).toHaveLength(0);
        await screen.unmount();
    });

    it.each([['its support page', 'https://support.example.test', true], ['nothing', undefined, false]])('offers %s when the company fixed it, and never Ask', async (_case, supportUrl, offered) => {
        const scope = await addHome();
        const screen = await renderFixed(scope, { source: 'policy', lock: { organization: 'Clay House', ...(supportUrl ? { supportUrl } : {}) } });
        await screen.pressByTestIdAsync('row.source');
        expect(screen.findByTestId('row.support') !== null).toBe(offered);
        expect(screen.findByTestId('row.ask')).toBeNull();
        expect(home.requestsFor(rosterPath)).toHaveLength(0);
        await screen.unmount();
    });
});
