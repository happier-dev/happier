/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

import { encodeAnalyticsViewArtifact } from '@happier-dev/database-protocol/v1';
import { AutomationDefinitionDetailSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import type { SharedChartCheckConsentNoticeSourceV1, SharedChartCheckNoticeSourceV1, SharedChartCheckRecipientV1 } from '@happier-dev/protocol/automations/sharedChartCheckConsentV1';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';

import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createAccountNoticeArtifactFixture } from '@/dev/testkit/fixtures/usageNoticeFixtures';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { createSharedChartCheckHttpBoundary } from '@/dev/testkit/harness/sharedChartCheckHttpBoundary';
import { createWorkflowAutomationDetailFixture, createWorkflowAutomationHttpBoundary } from '@/dev/testkit/harness/workflowAutomationHttpBoundary';

import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('react-native', async () => {
    const { getVitestNodeBuiltin } = await import('@/dev/vitestNodeBuiltins');
    const { createRequire } = getVitestNodeBuiltin<Pick<typeof import('node:module'), 'createRequire'>>('node:module');
    return await vi.importActual(createRequire(import.meta.url).resolve('react-native-web'));
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsRealModule());
const CHECK = { automationId: 'orders-check', triggerId: AutomationTriggerIdSchema.parse('c0aecc53-6cca-4a2d-b103-f3d0947abedf') };
const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    params: () => ({ automation: 'orders-check', trigger: 'c0aecc53-6cca-4a2d-b103-f3d0947abedf' }) }));
vi.mock('expo-router', () => router.module);

const account = createProviderSettingsAccountHarness();
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { ModalProvider } = await import('@/modal/ModalProvider');
const { InboxModelProvider, useInboxModel } = await import('@/hooks/inbox/useInboxModel');
const { InboxContent } = await import('@/components/inbox/InboxContent');
const { NumberCheckPage } = await import('./NumberCheckPage');
const { AT_ONCE, buildHomeCheckWrite, defaultCheckSchedule } = await import('./viewCheck');
const { storage } = await import('@/sync/domains/state/storage');

let close: (() => Promise<void>) | null = null;
afterEach(async () => { await close?.(); close = null; router.spies.push.mockClear(); await account.reset(); });

const ARTIFACT = 'daily-orders';
const MIA: SharedChartCheckRecipientV1 = { accountId: 'mia', state: 'asked', requestId: 'question-mia' };
const NOAH: SharedChartCheckRecipientV1 = { accountId: 'noah', state: 'accepted', requestId: 'question-noah' };
const PEOPLE = new Map([['mia', 'Mia'], ['noah', 'Noah']]);

/** An Account with its own check on the chart "Orders", which other people can see. */
async function restoreCheck(recipients: readonly SharedChartCheckRecipientV1[], notices: readonly (SharedChartCheckConsentNoticeSourceV1 | SharedChartCheckNoticeSourceV1)[] = []) {
    const home = createWorkflowAutomationHttpBoundary();
    const permission = { permissionId: '6aa2404e-74d6-423b-a1ec-c6418a4f391d', permissionDigest: 'A'.repeat(43) };
    const write = buildHomeCheckWrite({ side: 'above', limit: 15, care: AT_ONCE, when: defaultCheckSchedule('day') }, { artifactId: ARTIFACT, revision: { headerVersion: 1, bodyVersion: 1 } });
    if (!write.ready) throw new Error('Expected a valid Home check');
    const { executionRecipe: _recipe, ...definition } = createWorkflowAutomationDetailFixture({ id: CHECK.automationId, revision: 1, triggerId: CHECK.triggerId });
    home.rows.set(CHECK.automationId, AutomationDefinitionDetailSchema.parse({ ...definition, name: 'Orders', assignments: [], hostedDataViewArtifactId: ARTIFACT,
        observationOnly: { kind: 'observationOnly', templateVersion: 1, brokerDelivery: { brokerId: 'broker', permission, input: { sealedOperand: { keyId: 'key', ciphertext: 'sealed' } } },
            brokerDeliveryReview: JSON.stringify({ t: 'plain', signature: 'signature', v: { ...CHECK, artifactId: ARTIFACT, target: { dataViewId: 'remote-view', revision: 1 },
                permission, receiptPublicKey: 'receipt', withdrawalSeed: 'seed', delivery: write.delivery } }) } }));
    const consent = createSharedChartCheckHttpBoundary({ checkRef: CHECK, callerAccountId: 'owner-account', owns: true, recipients });
    const features = createRootLayoutFeaturesResponse();
    tryWriteServerEnabledBitInPlace(features, 'workflows', true);
    tryWriteServerEnabledBitInPlace(features, 'automations', true);
    const automation = { select: async (_body: unknown, request: { url: string; init?: RequestInit }) => {
        const response = await home.handle(new URL(request.url), request.init);
        if (!response) throw new Error('Expected an Automation read');
        return { status: response.status, body: await response.json() };
    } };
    await account.restore({ accountId: 'owner-account', currentAccount: true, serverIdentityId: `srv_${'f'.repeat(32)}`, features, httpAnswers: {
        'POST /v3/automations/query': automation,
        [`GET /v3/automations/${CHECK.automationId}`]: automation,
        ...consent.answers,
        'POST /v1/session-access/principals/resolve': { select: async raw => ({ body: { v: 1, principals: (raw as { subjects: { accountId: string }[] }).subjects
            .map(({ accountId }) => ({ kind: 'account', accountId, firstName: PEOPLE.get(accountId) ?? null, lastName: null, username: null, avatarUrl: null })) } }) },
        'POST /v1/user/profiles': { select: async raw => ({ body: { users: (raw as { ids: string[] }).ids.map(id => ({ id, firstName: PEOPLE.get(id) ?? '', lastName: null, username: id,
            avatar: null, bio: null, status: 'none', publicKey: null })) } }) },
    } });
    const { scope } = captureActiveServerAccountScopeLifetime()!;
    const chart: DecryptedArtifact = { ...encodeAnalyticsViewArtifact({ title: 'Orders', source: { kind: 'database-query', savedQuery: { ownerAccountId: scope.accountId, rowId: 'orders', revision: 1 } },
        presentation: { kind: 'chart', series: { periodColumn: 'day', measureColumn: 'orders', granularity: 'day' } } }), id: ARTIFACT, sourceServerId: scope.serverId, title: 'Orders',
        isDecrypted: true, ownerAccountId: scope.accountId, access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    const rows = [chart, ...notices.map((source, index) => createAccountNoticeArtifactFixture({ id: `notice-${index}`, sourceServerId: scope.serverId, ownerAccountId: scope.accountId, storageMode: 'plain',
        header: { title: source.topic, source, type: source.topic === 'shared_chart_check_consent' && source.event === 'asked' ? 'decision' : 'update', page: undefined } }))];
    for (const row of rows) account.home.artifacts(scope.serverId).replaceStoredRow(createPlainArtifactHttpFixture(JSON.parse(JSON.stringify(row)), scope.accountId));
    storage.getState().applyArtifacts(rows);
    return consent;
}

async function open(content: React.ReactNode) {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(<InjectedAuthProvider credentials={null}><InboxModelProvider>{content}</InboxModelProvider><ModalProvider /></InjectedAuthProvider>));
    close = async () => { await act(async () => root.unmount()); container.remove(); };
    const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    const text = (id: string) => find(id)?.textContent ?? null;
    const until = (condition: () => unknown) => vi.waitFor(async () => { await act(async () => {}); expect(condition(), document.body.textContent ?? '').toBeTruthy(); }, { timeout: 15_000 });
    return { find, text, until, press: async (id: string) => { await until(() => find(id)); await act(async () => find(id)!.click()); } };
}

function Inbox({ view }: Readonly<{ view: 'needs_you' | 'updates' }>) {
    return <InboxContent model={useInboxModel()} view={view} />;
}

it('shows on a check\'s own page who asks and who is told, and lets its owner accept, decline and remove', async () => {
    const consent = await restoreCheck([MIA, NOAH]);
    const app = await open(<NumberCheckPage />);
    await app.until(() => app.text('check-others.mia')?.includes('Mia') && app.text('check-others.noah')?.includes('Noah'));
    expect(app.text('check-others.mia')).toContain('Asks to be told');
    expect(app.text('check-others.noah')).toContain('Is told');
    expect(app.text('check-others')).toContain('They get the number, its limit and the chart’s last values, even if they can’t read its source. Where an account is encrypted, they only hear that it happened.');
    await app.press('check-others.mia.accept');
    await app.until(() => app.find('check-others.mia.remove'));
    await app.press('check-others.noah.remove');
    await app.until(() => !app.find('check-others.noah'));
    expect(consent.mutations).toEqual([{ kind: 'answer', requestId: 'question-mia', decision: 'accept' }, { kind: 'remove', accountId: 'noah' }]);
});

it('says that a question was taken back while the list still showed it', async () => {
    const consent = await restoreCheck([MIA]);
    const app = await open(<NumberCheckPage />);
    await app.until(() => app.find('check-others.mia.decline'));
    consent.refuse('request_not_found');
    await app.press('check-others.mia.decline');
    await app.until(() => app.text('check-others.problem')?.includes('This question is no longer open.'));
});

it('asks in the Inbox with the person and the chart named, and sends the answer given there', async () => {
    const consent = await restoreCheck([MIA], [{ kind: 'host', topic: 'shared_chart_check_consent', event: 'asked', checkRef: CHECK, requesterAccountId: 'mia', requestId: MIA.requestId }]);
    const app = await open(<Inbox view="needs_you" />);
    await app.until(() => document.body.textContent?.includes('Mia asks to be told by your check') && document.body.textContent.includes('Orders'));
    expect(document.body.textContent).toContain('They would get the number, its limit and the chart’s last values, even if they can’t read its source. If either account is encrypted, they only hear that it happened.');
    const decline = document.querySelector<HTMLElement>('[data-testid$=".decline"]')!;
    await act(async () => decline.click());
    await app.until(() => !document.querySelector('[data-testid$=".decline"]'));
    expect(consent.mutations).toEqual([{ kind: 'answer', requestId: MIA.requestId, decision: 'decline' }]);
});

it('tells about a shared chart without its number, and opens the chart', async () => {
    const chartRef = { artifactId: ARTIFACT };
    await restoreCheck([], [
        { kind: 'host', topic: 'shared_chart_check', event: 'noticed', occurredAtMs: 1, chartRef },
        { kind: 'host', topic: 'shared_chart_check', event: 'recovered', occurredAtMs: 2, chartRef },
        { kind: 'host', topic: 'shared_chart_check_consent', event: 'declined', checkRef: CHECK, requesterAccountId: 'owner-account', requestId: 'mine' },
    ]);
    const app = await open(<Inbox view="updates" />);
    await app.until(() => document.body.textContent?.includes('A check on a shared chart noticed something'));
    expect(document.body.textContent).toContain('A shared chart is back to normal');
    expect(document.body.textContent).toContain('You won’t be told by that check');
    const row = [...document.querySelectorAll<HTMLElement>('[data-testid^="inbox.item."]')].find(node => node.textContent?.includes('noticed something'))!;
    expect(row.textContent).toContain('Orders');
    await act(async () => row.click());
    await app.until(() => router.spies.push.mock.calls.length > 0);
    expect(JSON.stringify(router.spies.push.mock.calls)).toContain(ARTIFACT);
});
