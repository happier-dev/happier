import { WORKFLOW_TRIGGER_LIST_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { AutomationDefinitionDetailSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { WorkflowRunReadingsResultV1Schema } from '@happier-dev/protocol/workflows/workflowRunReadingsV1';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { createWorkflowAutomationDetailFixture, createWorkflowAutomationHttpBoundary } from '@/dev/testkit/harness/workflowAutomationHttpBoundary';

const AUTOMATION = 'signups-check';
const TRIGGER = 'c0aecc53-6cca-4a2d-b103-f3d0947abedf';

// HTTP, credentials and native rendering are the boundaries; which checks there are and what the page says stay real.
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router'))
    .createExpoRouterMock({ params: { automation: 'signups-check', trigger: 'c0aecc53-6cca-4a2d-b103-f3d0947abedf' } }).module);

const account = createProviderSettingsAccountHarness();
afterEach(async () => { await account.reset(); });

it('finds an encrypted Account’s check by what its Home kept of it, and says that the numbers aren’t there', async () => {
    const { executionRecipe: _recipe, ...definition } = createWorkflowAutomationDetailFixture({ id: AUTOMATION, revision: 1, triggerId: TRIGGER });
    const home = createWorkflowAutomationHttpBoundary();
    // Nothing the Home hands out says that this delivery is a check: only its kept looks do.
    home.rows.set(AUTOMATION, AutomationDefinitionDetailSchema.parse({ ...definition, enabled: true, name: 'Signups', assignments: [],
        hostedDataViewArtifactId: 'daily-signups-view', observationOnly: { kind: 'observationOnly', templateVersion: 1,
            brokerDelivery: { brokerId: 'broker', permission: { permissionId: '6aa2404e-74d6-423b-a1ec-c6418a4f391d', permissionDigest: 'A'.repeat(43) },
                input: { sealedOperand: { keyId: 'key', ciphertext: 'sealed' } } } } }));
    const features = createRootLayoutFeaturesResponse();
    tryWriteServerEnabledBitInPlace(features, 'workflows', true);
    tryWriteServerEnabledBitInPlace(features, 'automations', true);
    let looksAsked = false;
    let releaseLooks = () => {};
    const looksRead = new Promise<void>(resolve => { releaseLooks = resolve; });
    await account.restore({
        accountId: 'owner-account', currentAccount: true, serverIdentityId: `srv_${'f'.repeat(32)}`, e2eeSecret: new Uint8Array(32).fill(7),
        features, waivedActions: [WORKFLOW_TRIGGER_LIST_ACTION_ID],
        httpAnswers: {
            'POST /v3/automations/query': { select: async (_body, request) => {
                const response = await home.handle(new URL(request.url), request.init);
                if (!response) throw new Error('Expected the Home Automation census');
                return { status: response.status, body: await response.json() };
            } },
            [`POST ${WORKFLOW_RUN_STORAGE_HTTP_PATH}`]: { select: async () => {
                looksAsked = true;
                await looksRead;
                return { status: 200, body: WorkflowRunReadingsResultV1Schema.parse({ readingsByTriggerId: { [TRIGGER]: [
                    { runId: 'second-look', reading: { at: 172_800_000, outcome: 'crossed' } },
                    { runId: 'first-look', reading: { at: 86_400_000, outcome: 'good' } },
                ] } }) };
            } },
        },
    });
    const { NumberCheckPage } = await import('./NumberCheckPage');
    const screen = await renderScreen(<NumberCheckPage />);
    try {
        // The check is known, but not yet that it is one: the page keeps loading instead of denying it.
        await waitForHomeGovernance(() => expect(looksAsked).toBe(true));
        expect(screen.findByTestId('number-check.missing')).toBeNull();
        expect(screen.findByTestId('number-check.loading')).not.toBeNull();
        releaseLooks();
        await waitForHomeGovernance(() => expect(screen.findByTestId('number-check.sealed')).not.toBeNull());
        expect(screen.findByTestId('number-check.missing')).toBeNull();
        expect(screen.findByTestId('number-check.chart')).toBeNull();
        expect(screen.findByTestId('number-check.results')).not.toBeNull();
        const text = screen.getTextContent();
        expect(text).toContain('Number not shown here');
        expect(screen.findByTestId('number-check.happened')).toBeNull();
        expect(screen.findByTestId('number-check.facts')).not.toBeNull();
    } finally { await screen.unmount(); }
}, 60_000);
