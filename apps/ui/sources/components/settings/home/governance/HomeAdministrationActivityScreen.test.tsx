import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NO_HOME_CAPABILITIES_V1 } from '@happier-dev/protocol/home/governance';

/**
 * Imported from their own testkit modules rather than the `@/dev/testkit` barrel, for the reason
 * `HomeAdministrationTeamsScreen.test.tsx` gives: the barrel binds the real transports before the
 * Home boundaries are installed.
 */
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import {
    accountDisplayProfileFixture,
    homeAdministrationEventFixture,
    homeGovernanceProjectionFixture,
} from '@/dev/testkit/fixtures/homeGovernanceFixtures';
import {
    createHomeGovernanceHarness,
    installHomeGovernanceBoundaries,
    waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { collectRenderedTestIds } from '@/dev/testkit/render/collectRenderedTestIds';
import { renderScreen } from '@/dev/testkit/render/renderScreen';

import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

installSettingsViewCommonModuleMocks({
    storage: 'real',
    router: async () => ({
        useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
        useNavigation: () => ({ setOptions: vi.fn() }),
        useLocalSearchParams: () => ({}),
    }),
});

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { resetServerFeaturesClientForTests } = await import("@/sync/api/capabilities/serverFeaturesClient");
// Import the real screen at collection, after the boundaries: a cold import inside a test body can outlast it.
const { HomeAdministrationActivityScreen } = await import('./HomeAdministrationActivityScreen');

const GOVERNANCE_PATH = '/v1/home/governance/get';
const AUDIT_PATH = '/v1/home/audit/list';

type RenderedNode = Readonly<{ children: ReadonlyArray<RenderedNode | string> }>;

/** Every string rendered under the node carrying `testID`: what the person actually reads. */
function textUnder(node: RenderedNode | null): string {
    if (!node) return '';
    return node.children.map((child) => (typeof child === 'string' ? child : textUnder(child))).join('|');
}

async function addHome(): Promise<string> {
    const home = await harness.addHome({ name: 'Home A', serverUrl: 'https://home-a.example' });
    harness.answer(home, GOVERNANCE_PATH, { body: homeGovernanceProjectionFixture() });
    return home;
}

async function renderActivity(serverId: string) {
    const { resetHomeGovernanceEngineForTests } = await import('@/sync/engine/home/governance/homeGovernanceEngine');
    resetHomeGovernanceEngineForTests();
    return renderScreen(<HomeAdministrationActivityScreen serverId={serverId} />);
}

beforeEach(async () => {
    const { resetHomeGovernanceSnapshotsForTests } = await import('@/sync/store/home/governance/homeGovernanceSnapshots');
    resetHomeGovernanceSnapshotsForTests();
    resetServerFeaturesClientForTests();
    await harness.reset();
});

afterEach(() => {
    standardCleanup();
});

describe('HomeAdministrationActivityScreen', () => {
    it('loads member Activity without retaining the former admin’s events after role withdrawal', async () => {
        const home = await harness.addHome({ name: 'Home A', serverUrl: 'https://home-a.example', accountId: 'account-ada' });
        harness.answer(home, GOVERNANCE_PATH, { body: homeGovernanceProjectionFixture() });
        const adminEvent = homeAdministrationEventFixture({ id: 'evt-admin', action: 'home.owner.claim', summary: {} });
        harness.answer(home, AUDIT_PATH, { body: { items: [adminEvent], nextCursor: null } });
        const screen = await renderActivity(home);
        await waitForHomeGovernance(() => {
            expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('home-activity-row:evt-admin');
        });

        harness.answer(home, GOVERNANCE_PATH, { body: homeGovernanceProjectionFixture({
            viewer: { accountId: 'account-ada', homeRole: 'member', status: 'active' },
            capabilities: NO_HOME_CAPABILITIES_V1,
        }) });
        let release!: () => void;
        const respondAfter = new Promise<void>((resolve) => { release = resolve; });
        harness.answer(home, AUDIT_PATH, { body: { items: [homeAdministrationEventFixture({
            id: 'evt-machine', action: 'machine.infrastructure_action',
            actor: { kind: 'managed_controller', accountId: null, profile: null },
            target: { kind: 'machine', id: 'my-managed-machine', profile: null },
            summary: { operation: 'start' },
        })], nextCursor: null }, respondAfter });

        const { refreshHomeGovernanceSnapshot } = await import('@/sync/engine/home/governance/homeGovernanceEngine');
        await act(async () => { await refreshHomeGovernanceSnapshot({ serverId: home, accountId: 'account-ada' }); });
        try {
            await waitForHomeGovernance(() => {
                expect(harness.requestsFor(AUDIT_PATH).map((request) => request.input)).toEqual([{}, {}]);
            });
            expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('home-activity-row:evt-admin');
        } finally {
            await act(async () => { release(); });
        }
        await waitForHomeGovernance(() => {
            expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('home-activity-row:evt-machine');
        });
    });

    it('says who did what, and shows a secret change only as set or not set', async () => {
        const home = await addHome();
        harness.answer(home, AUDIT_PATH, {
            body: {
                items: [
                    homeAdministrationEventFixture({
                        id: 'evt-password',
                        action: 'home.settings.set',
                        target: { kind: 'setting', id: 'HAPPIER_AUTH_EMAIL_SMTP_PASSWORD', profile: null },
                        summary: { secret: true, key: 'HAPPIER_AUTH_EMAIL_SMTP_PASSWORD', from: 'unset', to: 'set' },
                    }),
                    homeAdministrationEventFixture({
                        id: 'evt-name',
                        action: 'home.settings.set',
                        target: { kind: 'setting', id: 'HAPPIER_HOME_DISPLAY_NAME', profile: null },
                        summary: { secret: false, key: 'HAPPIER_HOME_DISPLAY_NAME', from: 'Acme', to: 'Northwind Studio' },
                    }),
                    homeAdministrationEventFixture({
                        id: 'evt-role',
                        action: 'account.role.set',
                        target: { kind: 'account', id: 'account-ben', profile: accountDisplayProfileFixture('Ben') },
                        summary: { from: 'member', to: 'admin' },
                    }),
                    homeAdministrationEventFixture({
                        id: 'evt-claim',
                        action: 'home.owner.claim',
                        actor: { kind: 'deployment_command', accountId: null, profile: null },
                        target: { kind: 'account', id: 'account-ada', profile: accountDisplayProfileFixture('Ada') },
                        summary: {},
                    }),
                    homeAdministrationEventFixture({
                        id: 'evt-left',
                        action: 'teams.members.remove',
                        target: { kind: 'account', id: 'account-ada', profile: accountDisplayProfileFixture('Ada') },
                        summary: { teamId: 'team-internal', membershipId: 'membership-internal', teamName: 'Acme' },
                    }),
                    homeAdministrationEventFixture({
                        id: 'evt-removed',
                        action: 'teams.members.remove',
                        target: { kind: 'account', id: 'account-ben', profile: accountDisplayProfileFixture('Ben') },
                        summary: { teamId: 'team-internal', membershipId: 'membership-internal', teamName: 'Acme' },
                    }),
                ],
                nextCursor: null,
            },
        });

        const screen = await renderActivity(home);
        await waitForHomeGovernance(() => {
            expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('home-activity-row:evt-claim');
        });

        const password = textUnder(screen.findByTestId('home-activity-row:evt-password'));
        // One statement per fact: the sentence names the setting, the quiet line its area, then the values.
        expect(password).toContain('Ada homeGovernance.activity.changedSetting(setting=homeGovernance.email.password)');
        expect(password).toContain('homeGovernance.activity.areaEmail');
        expect(password).toContain('homeGovernance.activity.secretUnset → homeGovernance.activity.secretSet');
        expect(password).not.toContain('homeGovernance.email.password  ');
        // The Home's name is edited on Overview, so that is the area it names.
        expect(textUnder(screen.findByTestId('home-activity-row:evt-name'))).toContain('homeGovernance.overview');
        expect(textUnder(screen.findByTestId('home-activity-row:evt-name'))).not.toContain('homeGovernance.activity.areaServerSettings');
        expect(textUnder(screen.findByTestId('home-activity-row:evt-role')))
            .toContain('Ada homeGovernance.activity.changedRole(target=Ben)');
        expect(textUnder(screen.findByTestId('home-activity-row:evt-left')))
            .toContain('teams.leave.auditLeft(team=Acme)');
        expect(textUnder(screen.findByTestId('home-activity-row:evt-removed')))
            .toContain('teams.leave.auditRemoved(team=Acme,target=Ben)');
        expect(textUnder(screen.findByTestId('home-activity-row:evt-left'))).not.toContain('membership-internal');
        expect(textUnder(screen.findByTestId('home-activity-row:evt-claim')))
            .toContain('homeGovernance.activity.deploymentCommand homeGovernance.activity.madeOwner(target=Ada)');
        // Everything shown is on the page: no further page was offered.
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('home-activity-show-older');
    });

    it('reads a sign-in policy change as the fields it changed, with the Home’s own names', async () => {
        const home = await harness.addHome({ name: 'Home A', serverUrl: 'https://home-a.example' });
        harness.answer(home, GOVERNANCE_PATH, {
            body: homeGovernanceProjectionFixture({
                authenticationOptions: {
                    methods: [{ id: 'key_challenge', displayName: 'Device key', actions: [] }],
                    permittedAccountModes: ['e2ee'],
                    recommendedProvisioningMode: 'e2ee',
                    signInService: { deploymentMode: null, canDisable: false },
                },
            }),
        });
        harness.answer(home, AUDIT_PATH, {
            body: {
                items: [
                    homeAdministrationEventFixture({
                        id: 'evt-widen',
                        action: 'home.policy.set',
                        summary: {
                            revision: 4,
                            widening: true,
                            changes: [{
                                field: 'authenticationPolicy',
                                from: { v: 1, admission: 'invitation_only', signInService: null },
                                to: { v: 1, admission: 'self_service', signInService: null },
                            }],
                        },
                    }),
                    homeAdministrationEventFixture({
                        id: 'evt-first',
                        action: 'home.policy.set',
                        summary: {
                            revision: 3,
                            changes: [{
                                field: 'authenticationPolicy',
                                from: null,
                                to: { v: 1, enabledMethodIds: ['key_challenge'], storagePolicy: 'required_e2ee', signInService: null },
                            }],
                        },
                    }),
                ],
                nextCursor: null,
            },
        });

        const screen = await renderActivity(home);
        await waitForHomeGovernance(() => {
            expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('home-activity-row:evt-first');
        });

        const widen = textUnder(screen.findByTestId('home-activity-row:evt-widen'));
        expect(widen).toContain('homeGovernance.signInPolicy.newAccounts  homeGovernance.admissionInvitationOnly → homeGovernance.admissionSelfService');
        // Only what changed: the document's untouched fields are not listed.
        expect(widen).not.toContain('homeGovernance.signInMethods');
        expect(widen).not.toContain('homeGovernance.activity.valueChanged');
        const first = textUnder(screen.findByTestId('home-activity-row:evt-first'));
        // Fields the document now decides read against what the deployment decided before.
        expect(first).toContain('homeGovernance.signInMethods  homeGovernance.signInPolicy.recommendedInherited → Device key');
        expect(first).toContain('homeGovernance.signInPolicy.storagePolicy  homeGovernance.signInPolicy.recommendedInherited → homeGovernance.signInPolicy.storageRequired');
        expect(first).not.toContain('homeGovernance.signInPolicy.newAccounts');
        // "changed policies" already names the area: no second line saying it again.
        expect(first).not.toContain('homeGovernance.activity.areaPolicies');
    });

    it('shows only Community Index decisions and lets the viewer reach them on older pages', async () => {
        const home = await addHome();
        const first = homeAdministrationEventFixture({ id: 'evt-home', action: 'home.owner.claim', summary: {} });
        const older = homeAdministrationEventFixture({
            id: 'evt-index', action: 'community_index.listing.restricted',
            target: { kind: 'community_index_listing', id: 'listing', profile: null }, summary: { slug: 'listing', reason: 'Reason' },
        });
        harness.answer(home, AUDIT_PATH, {
            select: (input) => ((input as { cursor?: string }).cursor === 'cur-2'
                ? { body: { items: [older], nextCursor: null } }
                : { body: { items: [first], nextCursor: 'cur-2' } }),
        });
        const screen = await renderActivity(home);
        await waitForHomeGovernance(() => expect(screen.findByTestId('home-activity-row:evt-home')).not.toBeNull());
        await screen.pressByTestIdAsync('home-activity-filter-community-index');
        expect(screen.findByTestId('home-activity-row:evt-home')).toBeNull();
        await screen.pressByTestIdAsync('home-activity-show-older');
        await waitForHomeGovernance(() => expect(screen.findByTestId('home-activity-row:evt-index')).not.toBeNull());
        await screen.pressByTestIdAsync('home-activity-filter-community-index');
        expect(screen.findByTestId('home-activity-row:evt-home')).not.toBeNull();
    });

    it('pages older events with the Home cursor and keeps the ones already read', async () => {
        const home = await addHome();
        const first = homeAdministrationEventFixture({ id: 'evt-new', action: 'home.owner.claim', summary: {} });
        const older = homeAdministrationEventFixture({ id: 'evt-old', action: 'home.owner.claim', summary: {} });
        harness.answer(home, AUDIT_PATH, {
            select: (input) => ((input as { cursor?: string }).cursor === 'cur-2'
                ? { body: { items: [older], nextCursor: null } }
                : { body: { items: [first], nextCursor: 'cur-2' } }),
        });

        const screen = await renderActivity(home);
        await waitForHomeGovernance(() => {
            expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('home-activity-show-older');
        });
        await act(async () => {
            await screen.pressByTestIdAsync('home-activity-show-older');
        });

        await waitForHomeGovernance(() => {
            expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('home-activity-row:evt-old');
        });
        const ids = collectRenderedTestIds(screen.tree.toJSON());
        expect(ids).toContain('home-activity-row:evt-new');
        expect(ids).not.toContain('home-activity-show-older');
        expect(harness.requestsFor(AUDIT_PATH).map((request) => request.input)).toEqual([{}, { cursor: 'cur-2' }]);
    });

    it.each([
        { status: 403, code: 'home_governance_forbidden', message: 'homeGovernance.forbiddenBody' },
        { status: 400, code: 'invalid_home_input', message: 'homeGovernance.invalidRead' },
    ])('shows $code on the Activity read without Retry', async ({ status, code, message }) => {
        const home = await addHome();
        harness.answer(home, AUDIT_PATH, { status, body: { error: code } });
        const screen = await renderActivity(home);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(message));
        expect(screen.findByTestId('home-activity-retry')).toBeNull();
    });

    it('offers Refresh after an expired Activity page and sends a fresh read without its cursor', async () => {
        const home = await addHome();
        const first = homeAdministrationEventFixture({ id: 'evt-new', action: 'home.owner.claim', summary: {} });
        harness.answer(home, AUDIT_PATH, { body: { items: [first], nextCursor: 'cur-2' } });
        const screen = await renderActivity(home);
        await waitForHomeGovernance(() => expect(screen.findByTestId('home-activity-show-older')).not.toBeNull());
        harness.answer(home, AUDIT_PATH, { status: 400, body: { error: 'invalid_home_cursor' } });
        await screen.pressByTestIdAsync('home-activity-show-older');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('homeGovernance.peopleCursorExpired'));
        expect(screen.findByTestId('home-activity-retry')).toBeNull();
        expect(screen.findByTestId('home-activity-row:evt-new')).not.toBeNull();
        harness.answer(home, AUDIT_PATH, { body: { items: [], nextCursor: null } });
        await screen.pressByTestIdAsync('home-activity-reload');
        await waitForHomeGovernance(() => expect(screen.findByTestId('home-activity-empty')).not.toBeNull());
        expect(harness.requestsFor(AUDIT_PATH).map(({ input }) => input)).toEqual([{}, { cursor: 'cur-2' }, {}]);
    });

    it('keeps loaded events visible while reopening Activity rereads the Home', async () => {
        const home = await addHome();
        const event = homeAdministrationEventFixture({ id: 'evt-retained', action: 'home.owner.claim', summary: {} });
        harness.answer(home, AUDIT_PATH, { body: { items: [event], nextCursor: null } });
        const screen = await renderActivity(home);
        await waitForHomeGovernance(() => {
            expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('home-activity-row:evt-retained');
        });
        await act(async () => screen.tree.unmount());

        let releaseRefusal!: () => void;
        const respondAfter = new Promise<void>(resolve => { releaseRefusal = resolve; });
        harness.answer(home, AUDIT_PATH, { status: 403, respondAfter });
        const reopened = await renderScreen(<HomeAdministrationActivityScreen serverId={home} />);
        await waitForHomeGovernance(() => {
            expect(harness.requestsFor(AUDIT_PATH)).toHaveLength(2);
        });
        const ids = collectRenderedTestIds(reopened.tree.toJSON());
        expect(ids).toContain('home-activity-row:evt-retained');
        expect(ids).not.toContain('home-activity-loading');
        await act(async () => { releaseRefusal(); });
        await waitForHomeGovernance(() => {
            const afterRefusal = collectRenderedTestIds(reopened.tree.toJSON());
            expect(afterRefusal).not.toContain('home-activity-row:evt-retained');
            expect(afterRefusal).toContain('home-activity');
        });
    });

    it('opens a person Activity without borrowing the Home-wide observation', async () => {
        const home = await addHome();
        const event = homeAdministrationEventFixture({ id: 'evt-all', action: 'home.owner.claim', summary: {} });
        harness.answer(home, AUDIT_PATH, { body: { items: [event], nextCursor: null } });
        const allActivity = await renderActivity(home);
        await waitForHomeGovernance(() => {
            expect(collectRenderedTestIds(allActivity.tree.toJSON())).toContain('home-activity-row:evt-all');
        });
        await act(async () => allActivity.tree.unmount());

        harness.answer(home, AUDIT_PATH, {
            body: { items: [], nextCursor: null }, respondAfter: new Promise<void>(() => {}),
        });
        const personActivity = await renderScreen(<HomeAdministrationActivityScreen serverId={home} targetId="account-other" />);
        await waitForHomeGovernance(() => {
            expect(harness.requestsFor(AUDIT_PATH).at(-1)?.input).toEqual({ targetId: 'account-other' });
        });
        const ids = collectRenderedTestIds(personActivity.tree.toJSON());
        expect(ids).toContain('home-activity-loading');
        expect(ids).not.toContain('home-activity-row:evt-all');
    });

    it('shows the empty state when the Home has recorded nothing yet', async () => {
        const home = await addHome();
        harness.answer(home, AUDIT_PATH, { body: { items: [], nextCursor: null } });

        const screen = await renderActivity(home);
        await waitForHomeGovernance(() => {
            expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('home-activity-empty');
        });
    });
});
