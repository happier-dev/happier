import { WORKFLOW_TRIGGER_LIST_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { AUTOMATION_PRIVATE_DISPLAY_PLACEHOLDER_V1, AutomationDefinitionDetailSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { WorkflowRunReadingsResultV1Schema } from '@happier-dev/protocol/workflows/workflowRunReadingsV1';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { act, renderScreen } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { createWorkflowAutomationDetailFixture, createWorkflowAutomationHttpBoundary } from '@/dev/testkit/harness/workflowAutomationHttpBoundary';

const AUTOMATION = 'signups-check';
const TRIGGER = 'c0aecc53-6cca-4a2d-b103-f3d0947abedf';
const OTHER_TRIGGER = '357f3dfe-be93-439e-ac7f-823c52410253';

// HTTP, credentials and native rendering are the boundaries; which checks there are and what the page says stay real.
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const route = vi.hoisted(() => ({ params: {} as Record<string, string> }));
const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ params: () => route.params }));
vi.mock('expo-router', () => router.module);

const account = createProviderSettingsAccountHarness();
afterEach(async () => { await account.reset(); });

it('opens an encrypted Account’s check from Monitoring and says that the numbers aren’t there', async () => {
    const home = createWorkflowAutomationHttpBoundary();
    // Nothing the Home hands out says that this delivery is a check: only its kept looks do.
    const saveCheck = (id: string, triggerId: string, viewId: string) => {
        const { executionRecipe: _recipe, ...definition } = createWorkflowAutomationDetailFixture({ id, revision: 1, triggerId });
        home.rows.set(id, AutomationDefinitionDetailSchema.parse({ ...definition, enabled: true, name: AUTOMATION_PRIVATE_DISPLAY_PLACEHOLDER_V1, assignments: [],
            hostedDataViewArtifactId: viewId, observationOnly: { kind: 'observationOnly', templateVersion: 1,
                brokerDelivery: { brokerId: 'broker', permission: { permissionId: '6aa2404e-74d6-423b-a1ec-c6418a4f391d', permissionDigest: 'A'.repeat(43) },
                    input: { sealedOperand: { keyId: 'key', ciphertext: 'sealed' } } } } }));
    };
    saveCheck(AUTOMATION, TRIGGER, 'daily-signups-view');
    saveCheck('orders-check', OTHER_TRIGGER, 'orders-view');
    const titlesAsked: string[] = [];
    const features = createRootLayoutFeaturesResponse();
    tryWriteServerEnabledBitInPlace(features, 'workflows', true);
    tryWriteServerEnabledBitInPlace(features, 'automations', true);
    let looksAsked = false;
    let releaseLooks = () => {};
    const looksRead = new Promise<void>(resolve => { releaseLooks = resolve; });
    const serverId = `srv_${'f'.repeat(32)}`;
    await account.restore({
        accountId: 'owner-account', currentAccount: true, serverIdentityId: serverId, e2eeSecret: new Uint8Array(32).fill(7),
        features, waivedActions: [WORKFLOW_TRIGGER_LIST_ACTION_ID],
        httpAnswers: {
            'POST /v3/automations/query': { select: async (_body, request) => {
                if ((_body as { savedHealthWatchers?: unknown }).savedHealthWatchers) {
                    return { status: 200, body: { savedHealthWatchers: [], nextCursor: null } };
                }
                const response = await home.handle(new URL(request.url), request.init);
                if (!response) throw new Error('Expected the Home Automation census');
                return { status: response.status, body: await response.json() };
            } },
            'POST /v1/artifacts/read': { select: async body => {
                titlesAsked.push(JSON.stringify(body));
                const { artifactIds } = body as { artifactIds: readonly string[] };
                return { status: 200, body: { items: artifactIds.map(artifactId => ({ artifactId, ok: false, status: 404, error: 'artifact_not_found', retryable: false })) } };
            } },
            [`POST ${WORKFLOW_RUN_STORAGE_HTTP_PATH}`]: { select: async () => {
                looksAsked = true;
                await looksRead;
                return { status: 200, body: WorkflowRunReadingsResultV1Schema.parse({ readingsByTriggerId: { [TRIGGER]: [
                    { runId: 'second-look', reading: { at: 172_800_000, outcome: 'crossed' } },
                    { runId: 'first-look', reading: { at: 86_400_000, outcome: 'good' } },
                ], [OTHER_TRIGGER]: [{ runId: 'other-look', reading: { at: 86_400_000, outcome: 'good' } }] } }) };
            } },
        },
    });
    // Only the person's own device knows what the View is called.
    const { storage } = await import('@/sync/domains/state/storageStore');
    storage.getState().addArtifact({ id: 'daily-signups-view', isDecrypted: true, title: 'Signups per day', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
    const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
    const { InboxArtifactSourceBoundary } = await import('@/hooks/inbox/useInboxArtifactSource');
    const { WorkspaceRouteBody: Monitoring } = await import('@/app/(app)/monitoring/index');
    const monitoring = await renderScreen(<InboxArtifactSourceBoundary><AppPaneProvider><Monitoring /></AppPaneProvider></InboxArtifactSourceBoundary>);
    const rowId = `monitoring.metric.row.${AUTOMATION}.${TRIGGER}`;
    let openBeforeRetirement: (() => void) | undefined;
    try {
        await waitForHomeGovernance(() => expect(looksAsked).toBe(true));
        expect(monitoring.findByTestId(rowId)).toBeNull();
        releaseLooks();
        await waitForHomeGovernance(() => expect(monitoring.findByTestId(rowId)).not.toBeNull());
        const listed = monitoring.getTextContent();
        expect(listed).toContain('Signups per day');
        expect(listed).not.toContain(AUTOMATION_PRIVATE_DISPLAY_PLACEHOLDER_V1);
        openBeforeRetirement = monitoring.root.findAll(node => node.props.testID === rowId && typeof node.props.onPress === 'function')[0]?.props.onPress;
        await monitoring.pressByTestIdAsync(rowId);
        const [href] = router.spies.push.mock.lastCall ?? [];
        expect(href).toBe(`/monitoring/check?automation=${AUTOMATION}&trigger=${TRIGGER}&serverId=${encodeURIComponent(serverId)}`);
        route.params = Object.fromEntries(new URL(String(href), 'https://app.test').searchParams);
    } finally { await monitoring.unmount(); }

    expect(titlesAsked.some(body => body.includes('orders-view'))).toBe(true);
    titlesAsked.length = 0;

    const { NumberCheckPage } = await import('./NumberCheckPage');
    const screen = await renderScreen(<NumberCheckPage />);
    try {
        await waitForHomeGovernance(() => expect(screen.findByTestId('number-check.sealed')).not.toBeNull());
        // One check's page asks for the title of its own View alone.
        expect(titlesAsked.some(body => body.includes('orders-view'))).toBe(false);
        expect(screen.findByTestId('number-check.missing')).toBeNull();
        expect(screen.findByTestId('number-check.chart')).toBeNull();
        expect(screen.findByTestId('number-check.results')).not.toBeNull();
        const text = screen.getTextContent();
        expect(text).toContain('Signups per day');
        expect(text).toContain('Number not shown here');
        expect(screen.findByTestId('number-check.happened')).toBeNull();
        expect(screen.findByTestId('number-check.facts')).not.toBeNull();
    } finally { await screen.unmount(); }
}, 60_000);
