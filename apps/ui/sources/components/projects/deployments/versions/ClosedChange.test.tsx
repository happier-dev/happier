import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1 } from '@happier-dev/protocol';
import type { DeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/deployments/deploymentHeadersV1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';

import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { act, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { renderScreenWithHappierUi } from '@/dev/testkit/render/renderInCollectionLayout';
import { t } from '@/text';
import { resolveInboxItemPageRoute } from '@/components/inbox/inboxItemFocus';
import { createAccountNoticeArtifactFixture } from '@/dev/testkit/fixtures/usageNoticeFixtures';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

vi.mock('@legendapp/list/react-native', async () => (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);

const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { DeploymentInsights } = await import('../DeploymentInsights');

const ASK_PATH = '/v1/deployments/environments/production/versions/ask';

afterEach(async () => {
    standardCleanup();
    await homes.reset();
});

/** Sam may deploy to Test only; Nora changes Production. */
async function openClosed(lens: 'tests' | 'flags', state: { askable: boolean; asked: boolean; refuse?: boolean; names?: Promise<void>; decisionAbout?: 'flag' | 'test' }) {
    const serverIdentityId = `srv_${(lens === 'tests' ? 'd' : 'e').repeat(32)}`;
    const serverId = await homes.addHome({ serverIdentityId, currentAccount: true, name: 'Shop Home',
        serverUrl: `https://closed-${lens}.test`, accountId: 'sam', accountEncryptionMode: 'plain' });
    const account = await captureLazyActionAccountContext(serverId);
    const environments: DeploymentEnvironmentHeaderV1[] = [];
    for (const [id, title] of [['production', 'Production'], ['test', 'Test']] as const) {
        const owned = createDeploymentEnvironmentHeaderV1({ id, serverId: serverIdentityId, projectSourceId: 'site', owner: { kind: 'account', accountId: 'sam' }, contentArtifactId: `art-${id}` });
        const { revision } = await account.createArtifactDocument({ artifactId: owned.contentArtifactId, header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title }, body: JSON.stringify(createDeploymentEnvironmentDetailV1({ environment: owned }).content) });
        const environment = { ...owned, contentHeaderVersion: revision.headerVersion, contentBodyVersion: revision.bodyVersion, capabilities: { ...owned.capabilities, deploy: id === 'test' } };
        environments.push(environment);
        homes.answer(serverId, `/v1/deployments/environments/${id}`, { body: { ok: true, environment, targetLinks: [] } });
    }
    homes.answer(serverId, '/v1/deployments/environments', { select: async (_input, request) => {
        await state.names;
        const wanted = new URL(request.url).searchParams.get('environmentIds')?.split(',');
        return { body: { ok: true, coverage: 'complete', nextCursor: null, items: environments.filter(({ id }) => !wanted || wanted.includes(id)) } };
    } });
    homes.answer(serverId, '/v1/deployments/environments/access', { body: { ok: true, items: [{ environmentId: 'production', read: true, deploy: false, askNames: ['Nora'] }] } });
    const test = state.decisionAbout === 'test' ? {
        id: 'gift-run', ruleId: 'everyone', shares: [{ versionId: 'a', percent: 50 }, { versionId: 'b', percent: 50 }],
        round: 1, allocationRevision: 1, startedAtMs: 1, newVisitorsUntilMs: null, resultOnMs: null,
        state: 'finished', keptVersionId: 'a', endedAtMs: 2,
    } : null;
    homes.answer(serverId, DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1, { select: () => ({ body: { items: [
        { mayChange: true, revision: 1, changedAtMs: 1, production: false, lastAskedOnDay: null, key: 'gift-note', environmentId: 'test', environmentName: 'Test', content: null,
            serving: { originalVersionId: 'a', versions: [{ id: 'a', value: { kind: 'text', text: 'Before' } }, { id: 'b', value: { kind: 'text', text: 'After' } }], rules: test ? [{ id: 'everyone', versionId: 'a', kind: 'everyone', off: false }] : [], allowedOrigins: [], test } },
        { mayChange: false, environmentId: 'production', ...(state.askable ? { askable: [{ key: 'gift-note', ...(state.asked ? { asked: true } : {}) }] } : {}) },
    ] } }) });
    homes.answer(serverId, ASK_PATH, { select: () => {
        if (state.refuse) return { status: 403, body: { ok: false, error: 'deployment_access_denied' } };
        const status = state.asked ? 'alreadyAsked' : 'asked';
        state.asked = true;
        return { body: { status } };
    } });
    const path = (environmentId: string) => `environment/site/${environmentId}/${lens}/gift-note`;
    let initialPath = path('production');
    if (state.decisionAbout) {
        const { header } = createAccountNoticeArtifactFixture({ header: {
            type: 'update', source: { kind: 'host', topic: 'deployment_version_answer' },
            page: { kind: 'host', page: 'deployment_version_answer', versionKey: 'gift-note', deciderAccountId: 'nora',
                environment: { serverId, projectSourceId: 'site', environmentId: 'test' } },
        } });
        const destination = resolveInboxItemPageRoute({ kind: 'notice', serverId, id: 'decision' }, { notice: header });
        const insights = new URL(destination, 'https://happier.test').searchParams.get('deploymentInsights');
        if (!insights) throw new Error('Expected the decision to link to Insights');
        initialPath = insights;
    }
    function Page() {
        const [subPath, open] = React.useState(initialPath);
        return (
            <PluginSurfaceFocusEligibilityProvider active>
                <DeploymentInsights lifetime={account.accountLifetime} placement="page" subPath={subPath} columnVisible open={open} />
            </PluginSurfaceFocusEligibilityProvider>
        );
    }
    const screen = await renderScreenWithHappierUi(<InjectedAuthProvider credentials={null}><Page /></InjectedAuthProvider>);
    return { screen, close: async () => { await screen.unmount(); account.dispose(); } };
}

const shown = (check: () => void) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });
const requestsTo = (path: string) => homes.requests.filter((request) => request.path === path).length;

it.each(['flags', 'tests'] as const)('asks who changes it in the closed Environment of %s, and keeps that after reading the Home again', async (lens) => {
    const { screen, close } = await openClosed(lens, { askable: true, asked: false });
    try {
        await shown(() => expect(screen.findByTestId('visitor-closed.ask')).not.toBeNull());
        await shown(() => expect(screen.getTextContent()).toContain(t('visitorVersions.ask', { name: 'Nora' })));
        const reads = requestsTo(DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1);
        await screen.pressByTestIdAsync('visitor-closed.ask');
        await shown(() => expect(screen.findByTestId('visitor-closed.asked')).not.toBeNull());
        expect(screen.findByTestId('visitor-closed.ask')).toBeNull();
        expect(requestsTo(ASK_PATH)).toBe(1);
        expect(requestsTo(DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1)).toBeGreaterThan(reads);
    } finally {
        await close();
    }
});

it('keeps the button and says so when the Home refuses the question', async () => {
    const { screen, close } = await openClosed('flags', { askable: true, asked: false, refuse: true });
    try {
        await shown(() => expect(screen.findByTestId('visitor-closed.ask')).not.toBeNull());
        await screen.pressByTestIdAsync('visitor-closed.ask');
        await shown(() => expect(screen.getTextContent()).toContain(t('visitorVersions.noRight', { environment: 'Production' })));
        expect(screen.findByTestId('visitor-closed.ask')).not.toBeNull();
        expect(screen.findByTestId('visitor-closed.asked')).toBeNull();
    } finally {
        await close();
    }
});

it('offers no question the Home does not allow', async () => {
    const { screen, close } = await openClosed('flags', { askable: false, asked: false });
    try {
        await shown(() => expect(screen.findByTestId('visitor-versions.closed')).not.toBeNull());
        await shown(() => expect(screen.getTextContent()).toContain('Nora'));
        expect(screen.findByTestId('visitor-closed.ask')).toBeNull();
    } finally {
        await close();
    }
});

it('waits for the name of the closed Environment before it says what is open there', async () => {
    let arrive = () => {};
    const { screen, close } = await openClosed('flags', { askable: true, asked: false, names: new Promise((resolve) => { arrive = resolve; }) });
    try {
        await shown(() => expect(requestsTo(DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1)).toBeGreaterThan(0));
        for (let turn = 0; turn < 20; turn += 1) {
            await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
            expect(screen.getTextContent()).not.toContain(t('visitorVersions.missing'));
        }
        arrive();
        await shown(() => expect(screen.findByTestId('visitor-closed.ask')).not.toBeNull());
    } finally {
        arrive();
        await close();
    }
});

it.each(['flag', 'test'] as const)('opens the actual %s from a decision update', async (decisionAbout) => {
    const { screen, close } = await openClosed('tests', { askable: false, asked: false, decisionAbout });
    try {
        await shown(() => expect(screen.findByTestId('visitor-flag.header') ?? screen.findByTestId('visitor-test.header')).not.toBeNull());
        expect(screen.findByTestId(`visitor-${decisionAbout}.header`)).not.toBeNull();
    } finally {
        await close();
    }
});
