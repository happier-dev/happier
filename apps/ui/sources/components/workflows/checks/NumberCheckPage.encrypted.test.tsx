import { randomBytes } from 'node:crypto';

import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import type { WorkflowProgressEnvelopeV1, WorkflowRunInvocationIndexV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowCheckReadingV1 } from '@happier-dev/protocol/workflows/workflowReadingV1';
import { prepareWorkflowRunDataKeyV1 } from '@happier-dev/protocol/workflows/workflowRunDataKeyV1';
import type { WorkflowRunRecipientCensusResponseV1 } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import { openWorkflowProgressStoredEnvelopeV1, prepareWorkflowDestinationPublicationV1, sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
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
            [`GET /v3/automations/${AUTOMATION}`]: { select: async (_body, request) => {
                const response = await home.handle(new URL(request.url), request.init);
                if (!response) throw new Error('Expected the selected Automation');
                return { status: response.status, body: await response.json() };
            } },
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

it.each([
    ['detail', 2, 'opening'], ['detail', 20, 'opening'], ['report', 2, 'opening'], ['report', 20, 'opening'],
    ['detail', 2, 'transient refresh'], ['report', 2, 'transient refresh'],
] as const)(
    '%s reads only the selected check among %s unrelated checks during %s',
    async (surface, unrelated, scenario) => {
        const home = createWorkflowAutomationHttpBoundary();
        const check = { automationId: AUTOMATION, triggerId: TRIGGER };
        const opens: string[] = [];
        const histories: string[][] = [];
        const reads: string[] = [];
        const cipher = await import('@happier-dev/protocol/crypto/accountScopedCipher');
        const open = cipher.openAccountScopedBlobCiphertextWithHistory;
        let releaseSlow!: () => void;
        const slow = new Promise<void>(resolve => { releaseSlow = resolve; });
        const opening = vi.spyOn(cipher, 'openAccountScopedBlobCiphertextWithHistory').mockImplementation(async input => {
            if (input.kind === 'plugin_collection_private_payload') {
                opens.push(input.ciphertext);
                if (input.ciphertext === 'slow-review') await slow;
            }
            return open(input);
        });
        const signer = vi.spyOn(await import('./monitoringCheckNow'), 'readHostedCheckNowSigner');
        const selectedView = 'selected-view';
        function save(id: string, triggerId: string, viewId: string, enabled: boolean, ciphertext?: string) {
            const { executionRecipe: _recipe, ...definition } = createWorkflowAutomationDetailFixture({ id, revision: 1, triggerId });
            home.rows.set(id, AutomationDefinitionDetailSchema.parse({ ...definition, enabled,
                name: AUTOMATION_PRIVATE_DISPLAY_PLACEHOLDER_V1, assignments: [], hostedDataViewArtifactId: viewId,
                observationOnly: { kind: 'observationOnly', templateVersion: 1,
                    brokerDelivery: { brokerId: 'broker', permission: { permissionId: '6aa2404e-74d6-423b-a1ec-c6418a4f391d', permissionDigest: 'A'.repeat(43) },
                        input: { sealedOperand: { keyId: 'key', ciphertext: 'sealed' } } },
                    ...(ciphertext ? { brokerDeliveryReview: JSON.stringify({ t: 'encrypted', c: ciphertext }) } : {}),
                },
            }));
        }
        // The selected Check is stopped. An unrelated running hosted Check needs signing to run now.
        save(AUTOMATION, TRIGGER, selectedView, false, 'selected-review');
        const unrelatedTriggers = Array.from({ length: unrelated }, (_, i) => {
            const triggerId = `b33c81a1-c9ab-44f3-be53-${String(i).padStart(12, '0')}`;
            save(`unrelated-${i}`, triggerId, `view-${i}`, i === 1, i === 0 ? 'slow-review' : `unopenable-review-${i}`);
            return triggerId;
        });
        const serverId = `srv_${'9'.repeat(32)}`;
        const features = createRootLayoutFeaturesResponse();
        tryWriteServerEnabledBitInPlace(features, 'workflows', true);
        tryWriteServerEnabledBitInPlace(features, 'automations', true);
        let failExactRead = false;
        const answerAutomations = async (_body: unknown, request: { url: string; init?: RequestInit }) => {
            if ((_body as { savedHealthWatchers?: unknown } | undefined)?.savedHealthWatchers) {
                return { status: 200, body: { savedHealthWatchers: [], nextCursor: null } };
            }
            const url = new URL(request.url);
            reads.push(url.searchParams.has('dataViewReview') ? 'selected-review'
                : url.pathname.endsWith(AUTOMATION) ? AUTOMATION
                : _body && typeof _body === 'object' && 'homeViewCheckSource' in _body ? 'companion' : 'census');
            if (failExactRead && url.pathname.endsWith(AUTOMATION) && !url.searchParams.has('dataViewReview')) {
                return { status: 503, body: { error: 'temporarily_unavailable' } };
            }
            const response = await home.handle(url, request.init);
            if (!response) throw new Error('Expected the Home Automation read');
            return { status: response.status, body: await response.json() };
        };
        let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            await account.restore({
                accountId: 'owner-account', currentAccount: true, serverIdentityId: serverId, e2eeSecret: new Uint8Array(32).fill(7),
                features, waivedActions: [WORKFLOW_TRIGGER_LIST_ACTION_ID],
                httpAnswers: {
                    'POST /v3/automations/query': { select: answerAutomations },
                    [`GET /v3/automations/${AUTOMATION}`]: { select: answerAutomations },
                    [`POST ${WORKFLOW_RUN_STORAGE_HTTP_PATH}`]: { select: async input => {
                        const { triggerIds } = input as { triggerIds: string[] };
                        histories.push(triggerIds);
                        const unopenable = unrelatedTriggers[0];
                        return { status: 200, body: { readingsByTriggerId: Object.fromEntries(triggerIds.map(id => [id, id === unopenable ? [] : [
                            { runId: `run-${id}`, reading: { at: 86_400_000, outcome: 'good' } },
                        ]])) } };
                    } },
                },
            });
            const { storage } = await import('@/sync/domains/state/storageStore');
            storage.getState().addArtifact({ id: selectedView, isDecrypted: true, title: 'Selected View', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
            const { NumberCheckPage } = await import('./NumberCheckPage');
            const { CheckReportImprove } = await import('./CheckImproveOffer');
            route.params = { automation: AUTOMATION, trigger: TRIGGER, serverId };
            reads.length = 0;
            screen = await renderScreen(surface === 'detail' ? <NumberCheckPage />
                : <CheckReportImprove check={check} serverId={serverId} evidence="/automations/signups/run/completed" />);
            await waitForHomeGovernance(() => expect(opens).toContain('selected-review'));
            await act(async () => releaseSlow());
            const testId = surface === 'detail' ? 'number-check.results' : 'check-report.improve';
            await waitForHomeGovernance(() => expect(screen?.findByTestId(testId)).not.toBeNull());
            if (surface === 'detail') await waitForHomeGovernance(() => {
                expect(histories.length).toBeGreaterThanOrEqual(3);
                expect(reads).toContain('companion');
            });
            const foreignHistoryIds = [...new Set(histories.flat().filter(id => id !== TRIGGER))];
            const foreignOpens = opens.filter(ciphertext => ciphertext !== 'selected-review');
            console.info('ONECHECK', JSON.stringify({ surface, unrelated, opens: opens.length, foreignOpens: foreignOpens.length,
                histories: histories.map(ids => ids.length), foreignHistoryIds: foreignHistoryIds.length, signerReads: signer.mock.calls.length, reads }));
            expect({ foreignOpens, foreignHistoryIds, signerReads: signer.mock.calls.length }).toEqual({
                foreignOpens: [], foreignHistoryIds: [], signerReads: 0,
            });
            expect(reads.filter(read => read !== 'selected-review')).toEqual(surface === 'detail' ? [AUTOMATION, 'companion'] : [AUTOMATION]);
            expect(opens).toContain('selected-review');
            expect(histories).toEqual(surface === 'detail' ? [[TRIGGER], [TRIGGER], [TRIGGER]] : [[TRIGGER]]);
            if (scenario === 'transient refresh') {
                const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
                const publishSelected = () => publishHomeAccountChange(serverId, [AUTOMATION], {
                    changeKinds: ['automation'], workflowTriggersAffect: true,
                });
                const actions = await import('@/sync/domains/workflows/workflowTriggerActions');
                const list = vi.spyOn(actions, 'listWorkflowTriggerPage');
                try {
                    failExactRead = true;
                    await act(async () => publishSelected());
                    await waitForHomeGovernance(() => {
                        expect(list.mock.calls.some(([request]) => 'automationId' in request && request.automationId === AUTOMATION)).toBe(true);
                    });
                    const call = list.mock.calls.findIndex(([request]) => 'automationId' in request && request.automationId === AUTOMATION);
                    expect(call).toBeGreaterThanOrEqual(0);
                    await act(async () => {
                        await expect(list.mock.results[call]?.value).rejects.toBeDefined();
                    });
                    expect(screen?.findByTestId(testId)).not.toBeNull();
                    expect(screen?.findByTestId('number-check.failed')).toBeNull();

                    failExactRead = false;
                    home.rows.delete(AUTOMATION);
                    await act(async () => publishSelected());
                    await waitForHomeGovernance(() => {
                        expect(reads.filter(read => read === AUTOMATION)).toHaveLength(3);
                        expect(screen?.findByTestId(testId)).toBeNull();
                        if (surface === 'detail') expect(screen?.findByTestId('number-check.missing')).not.toBeNull();
                    });
                } finally {
                    list.mockRestore();
                }
            } else if (surface === 'detail' && unrelated === 2) {
                const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
                const publish = (id: string) => publishHomeAccountChange(serverId, [id], {
                    changeKinds: ['automation'], workflowTriggersAffect: true,
                });
                await act(async () => publish('unrelated-0'));
                expect(reads.filter(read => read === AUTOMATION)).toHaveLength(1);
                const changedView = 'selected-view-after-push';
                await act(async () => {
                    storage.getState().addArtifact({
                        id: changedView, isDecrypted: true, title: 'Updated View', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
                    });
                    save(AUTOMATION, TRIGGER, changedView, false, 'selected-review');
                    publish(AUTOMATION);
                });
                await waitForHomeGovernance(() => {
                    expect(reads.filter(read => read === AUTOMATION)).toHaveLength(2);
                    expect(screen?.getTextContent()).toContain('Updated View');
                });
            }
        } finally {
            releaseSlow();
            await screen?.unmount();
            opening.mockRestore();
            signer.mockRestore();
        }
    }, 60_000);

it('shows the computer’s encrypted script and page/Agent readings with the reading kept from before encryption', async () => {
    const secret = new Uint8Array(32).fill(7);
    const accountId = 'owner-account';
    const contentRoot = deriveAccountContentRootV2(secret);
    const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material: { type: 'legacy', secret, contentRoot } });
    const publicKey = await deriveAccountXWingDraft11PublicKey(contentRoot);
    const witness = { mode: 'e2ee', version: 1, contentKeyFingerprint:
        convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(material.contentPublicKeyFingerprint) } as const;

    async function writeReading(runId: string, blockId: string, reading: WorkflowCheckReadingV1, mode: 'plain' | 'e2ee') {
        const date = new Date(reading.at).toISOString();
        const index: WorkflowRunInvocationIndexV1 = { id: runId, runId, sequence: '0', parentRecordId: null,
            memberOrdinal: '0', attempt: '0', contentRevision: '1', lifecycle: 'completed', createdAt: date, updatedAt: date };
        const binding = { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: index.id,
            sequence: index.sequence, parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal, attempt: index.attempt } as const;
        const progress: WorkflowProgressEnvelopeV1 = { kind: 'happier.workflow-progress.v1', blockKind: 'root',
            invocationPath: { blockId: '$root', scope: [] }, attempt: index.attempt, logicalInvocationRecordId: index.id,
            stepProgress: { completed: 1, total: 1, destinations: [{ sourceKey: '$root', blockId, sessionIds: [] }] },
            checkReading: reading };
        const publish = (sealMode: Parameters<typeof prepareWorkflowDestinationPublicationV1>[0]) => {
            const publication = prepareWorkflowDestinationPublicationV1(sealMode);
            return sealWorkflowProgressStoredEnvelopeV1({ ...sealMode, binding, progress: publication.progress });
        };
        if (mode === 'plain') {
            const envelope = publish({ mode, accountId, runId, progress });
            const opened = openWorkflowProgressStoredEnvelopeV1({ mode, binding, envelope });
            if (opened.kind !== 'available' || !opened.content.checkReading) throw new Error('Expected the plain Run reading');
            return { runId, reading: opened.content.checkReading };
        }
        const census: WorkflowRunRecipientCensusResponseV1 = { runId, ownerAccountId: accountId, visibleTeamId: null,
            encryptionMode: mode, access: 'owner', ownerAccountCurrentness: witness, dataEncryptionKey: null,
            callerDataEncryptionKey: null, recipients: [] };
        const { runCrypto, recipientKeyEnvelopes } = await prepareWorkflowRunDataKeyV1({
            accountId, encryption: { kind: 'available', witness, material }, randomBytes,
            census: { ...census, ownerWriteRecipient: { kind: 'other', publicKey: encodeBase64(publicKey),
                bindingFingerprint: computeContentPublicKeyFingerprint(publicKey) } },
        });
        if (runCrypto.mode !== 'e2ee' || !recipientKeyEnvelopes[0]) throw new Error('Expected the computer’s Run key');
        const { encryptedDataKey } = recipientKeyEnvelopes[0];
        return { runId, keyCensus: { ...census, dataEncryptionKey: encryptedDataKey, callerDataEncryptionKey: encryptedDataKey },
            rootProgress: { index, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(publish({
                mode, runDataKey: runCrypto.runDataKey, accountId, runId, progress, randomBytes,
            })) } };
    }

    const plainScript = await writeReading('plain-script-run', 'report-script', { at: 1000, value: 2, limits: [4], outcome: 'good' }, 'plain');
    const encryptedScript = await writeReading('encrypted-script-run', 'report-script', { at: 2000, value: 7, limits: [4], outcome: 'crossed',
        told: { title: 'Signups passed the limit' } }, 'e2ee');
    const encryptedPageAgent = await writeReading('encrypted-page-agent-run', 'read-page-agent', { at: 3000, value: 11, limits: [12], outcome: 'good' }, 'e2ee');
    const groups = { [TRIGGER]: [encryptedScript, plainScript], [OTHER_TRIGGER]: [encryptedPageAgent] };
    const { serverId } = await account.restore({
        accountId, currentAccount: true, serverIdentityId: `srv_${'f'.repeat(32)}`, e2eeSecret: secret,
        httpAnswers: {
            [`POST ${WORKFLOW_RUN_STORAGE_HTTP_PATH}`]: { select: input => {
                const { triggerIds } = input as { triggerIds: (keyof typeof groups)[] };
                return { status: 200, body: WorkflowRunReadingsResultV1Schema.parse({
                    readingsByTriggerId: Object.fromEntries(triggerIds.map(id => [id, groups[id]])),
                }) };
            } },
        },
    });
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { readMonitoringMetricCheckPage } = await import('./monitoringMetricChecks');
    const action = await captureLazyActionAccountContext(serverId);
    try {
        const script = await readMonitoringMetricCheckPage({ automationId: AUTOMATION, triggerId: TRIGGER }, action.accountLifetime);
        const pageAgent = await readMonitoringMetricCheckPage({ automationId: 'orders-check', triggerId: OTHER_TRIGGER }, action.accountLifetime);
        expect({ script, pageAgent }).toEqual({
            script: { readings: [
                { runId: 'plain-script-run', at: 1000, value: { kind: 'available', value: 2 }, state: 'fine', limits: [4] },
                { runId: 'encrypted-script-run', at: 2000, value: { kind: 'available', value: 7 }, state: 'crossed',
                    limits: [4], told: { title: 'Signups passed the limit' } },
            ] },
            pageAgent: { readings: [
                { runId: 'encrypted-page-agent-run', at: 3000, value: { kind: 'available', value: 11 }, state: 'fine', limits: [12] },
            ] },
        });
    } finally { action.dispose(); }
}, 60_000);
