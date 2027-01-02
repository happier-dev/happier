import { makeSignedAccountResourceRecipient } from '@/dev/testkit/harness/accountResourceRecipient';
import { resolveAccountScopedCryptoMaterialFromCredentials } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import { HOME_MONITOR_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { materializeWorkflowAcceptedSnapshotFixture } from '../../../../../../apps/server/sources/testkit/workflowAcceptedSnapshot';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { describe, expect, it, vi } from 'vitest';
import { createE2eeAccountScopedStorageFixture, PLAIN_ACCOUNT_SCOPED_STORAGE_FIXTURE } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1, deriveAccountMachineKeyFromRecoverySecret, openAccountScopedBlobCiphertext, sealAccountScopedBlobCiphertext,
    deriveAutomationTriggerEvidenceEqualityKeyV1, type AccountScopedCryptoMaterial } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { AutomationOccurrenceEvidenceV1Schema, AutomationPluginEventOccurrenceEvidenceV1Schema, deriveAutomationOccurrenceKeyV1, deriveAutomationOccurrenceEvidenceEqualityTagV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AutomationStoredContentEnvelopeV1Schema } from '@happier-dev/protocol/automations/automationStoredContentEnvelopeV1';
import { openAutomationTemplateStoredForMigrationV1, openAutomationTemplateStoredV1 } from '@happier-dev/protocol/automations/automationTemplateStoredV1';
import {
    openAutomationComposerTemplateV1, parseAutomationRunExecutionRecipeV1, parseAutomationStoredDefinitionExecutionRecipeV1,
    sealAutomationComposerTemplateV1, serializeAutomationRunExecutionRecipeV1, serializeAutomationStoredDefinitionExecutionRecipeV1,
    type AutomationComposerPayloadV1,
} from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import { parseAutomationStoredWorkflowDefinitionRecipeV2, serializeAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import type { AccountEncryptionMigrateAutomationsInventoryResponse } from '@happier-dev/protocol/account/encryptionMigrate';
import {
    AUTOMATION_TEMPLATE_V02_ENCRYPTED,
    AUTOMATION_TEMPLATE_V02_EXISTING_ENCRYPTED,
    AUTOMATION_TEMPLATE_V02_EXISTING_RAW_ENCRYPTED,
    AUTOMATION_TEMPLATE_V02_RAW_ENCRYPTED,
    AUTOMATION_TEMPLATE_V02_MCP_PLAIN,
    AUTOMATION_TEMPLATE_V02_MCP_ENCRYPTED,
    AUTOMATION_TEMPLATE_V02_MCP_SELECTION,
} from '../../../../../../packages/protocol/src/automations/automationTemplateV02.testFixtures';
import {
    buildAccountEncryptionMigrationAutomations,
    convertAccountEncryptionMigrationTemplate,
    isAccountEncryptionMigrationAutomationContentPlain,
    recoverAccountEncryptionMigrationAutomations,
} from './buildAccountEncryptionMigrationAutomations';

const historicalMaterial: AccountScopedCryptoMaterial = { type: 'legacy', secret: new Uint8Array(32).fill(7) };
const plainSession = async (sessionId: string) => ({ sessionId, encryptionMode: 'plain' as const });
const retainedSession = async (sessionId: string) => ({ sessionId, encryptionMode: 'e2ee' as const });
const row = (templateCiphertext: string) => ({ automationId: 'automation-old', expectedTemplateVersion: 4, templateCiphertext });

const retainedRun = {
    runId: 'run-kept', expectedRunRevision: 1, automationId: 'automation-a', triggerId: null, occurrenceKey: null,
    summaryCiphertext: null, triggerEvidenceEnvelope: null, occurrenceEvidenceEqualityTag: null,
    executionInputEnvelope: null, resultEnvelope: null, replyContextEnvelope: null, failureDetailEnvelope: null,
} satisfies AccountEncryptionMigrateAutomationsInventoryResponse['runs'][number];

describe('Account transition Automation recovery', () => {
    const recoverySecret = new Uint8Array(32).fill(17);
    const recoveryLocator = encodeBase64(new Uint8Array(16).fill(9), 'base64url');
    const typed = { token: 'account', secret: encodeBase64(recoverySecret, 'base64url'), recoveryLocator };
    const rotated = { token: 'account', rotatedContent: {
        contentRoot: encodeBase64(deriveAccountContentRootV2(recoverySecret)), recoveryLocator,
    } };
    it('preserves scheduled composer definitions and a waiting Run across both Account encryption transitions', async () => {
        const accountId = 'account-a';
        const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 2 });
        const material = resolveAccountScopedCryptoMaterialFromCredentials(rotated, true, true);
        const plain = { kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } } as const;
        const encrypted = {
            kind: 'available', witness: { mode: 'e2ee', version: 2, contentKeyFingerprint: 'current' }, writePolicy,
            material: createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material }),
        } as const;
        const scheduledSend = { scheduledAt: Date.UTC(2027, 0, 5, 8), timezone: 'Asia/Tokyo' };
        const items = [
            { id: 'message-with-files', composer: {
                kind: 'message', sessionId: 'session-files', text: 'Keep {{these words}}',
                meta: { scheduledSend }, stagedAttachments: [{
                    v: 1, id: '85f50eab-635c-4468-ab10-85df82721d00', kind: 'file',
                    executionTarget: { serverId: 'home', machineId: 'machine-a' },
                    name: 'notes.txt', sizeBytes: 16, sha256: 'a'.repeat(64),
                }],
            } },
            { id: 'waiting-message', composer: {
                kind: 'message', sessionId: 'session-waiting', text: 'Waiting for the computer',
                meta: { scheduledSend: { ...scheduledSend, timezone: 'Europe/Amsterdam' } },
            } },
            { id: 'session-start', composer: {
                kind: 'sessionStart', destination: 'newSession', scheduledSend,
                input: { directory: { kind: 'path', path: '/chosen-project' }, initialInput: { text: 'Start here' } },
            } },
        ] satisfies { id: string; composer: AutomationComposerPayloadV1 }[];
        const entries = items.map(({ id, composer }) => ({
            id, composer, scopeSessionId: composer.kind === 'message' ? composer.sessionId : null,
            recipe: { v: 1, templateVersion: 4, triggerEvidence: null,
                target: { kind: composer.kind === 'message' ? 'composerMessage' : 'composerSessionStart' },
                template: sealAutomationComposerTemplateV1({ composer, encryption: plain, randomBytes: n => new Uint8Array(n) }),
            },
        }));
        const waiting = entries[1]!;
        const input = serializeAutomationRunExecutionRecipeV1({ ...waiting.recipe, assignmentMachineIds: ['machine-a'] });
        if (input.kind !== 'available') throw new Error('Expected waiting Run recipe');
        const triggerId = AutomationTriggerIdSchema.parse('waiting-trigger');
        const evidence = { v: 1 as const, kind: 'schedule' as const, scheduledFor: scheduledSend.scheduledAt };
        const run = { ...retainedRun, runId: 'waiting-run', automationId: waiting.id, triggerId,
            occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence }),
            triggerEvidenceEnvelope: JSON.stringify({ t: 'plain', v: evidence }), executionInputEnvelope: input.serialized };
        const inventory = { templates: entries.map(({ id, recipe }) => {
            const definition = serializeAutomationStoredDefinitionExecutionRecipeV1(recipe);
            if (definition.kind !== 'available') throw new Error('Expected schedule definition');
            return { ...row(definition.serialized), automationId: id, triggerDefinitionEnvelopes: [] };
        }), runs: [run] };

        const on = await buildAccountEncryptionMigrationAutomations({ accountId, fromMode: 'plain', toMode: 'e2ee',
            inventory, sourceStorage: PLAIN_ACCOUNT_SCOPED_STORAGE_FIXTURE, targetCredentials: rotated, targetWritePolicy: writePolicy });
        if (on.action !== 'migrate') throw new Error('Expected encrypted migration');
        const encryptedRun = on.runs.find(row => row.runId === run.runId);
        if (!encryptedRun) throw new Error('Expected encrypted Run migration');
        const off = await buildAccountEncryptionMigrationAutomations({ accountId, fromMode: 'e2ee', toMode: 'plain',
            inventory: {
                templates: on.templates.map(template => ({ ...template, expectedTemplateVersion: template.expectedTemplateVersion + 1 })),
                runs: [{
                    ...run, executionInputEnvelope: encryptedRun.executionInputEnvelope,
                    triggerEvidenceEnvelope: encryptedRun.triggerEvidenceEnvelope,
                    occurrenceEvidenceEqualityTag: encryptedRun.occurrenceEvidenceEqualityTag,
                }],
            },
            sourceStorage: { mode: 'e2ee', material, writePolicy }, sourceCredentials: rotated, targetCredentials: null });
        if (off.action !== 'migrate') throw new Error('Expected plaintext migration');

        for (const [result, encryption] of [[on, encrypted], [off, plain]] as const) {
            for (const entry of entries) {
                const definition = parseAutomationStoredDefinitionExecutionRecipeV1(
                    result.templates.find(template => template.automationId === entry.id)?.templateCiphertext);
                if (definition.kind !== 'available') throw new Error(`Unreadable migrated definition: ${entry.id}`);
                await expect(openAutomationComposerTemplateV1({ ...definition.recipe, scopeSessionId: entry.scopeSessionId, encryption }))
                    .resolves.toEqual({ kind: 'available', composer: entry.composer });
            }
            const migratedRun = parseAutomationRunExecutionRecipeV1(result.runs.find(run => run.runId === 'waiting-run')?.executionInputEnvelope);
            if (migratedRun.kind !== 'available') throw new Error('Unreadable migrated Run');
            await expect(openAutomationComposerTemplateV1({ ...migratedRun.recipe, scopeSessionId: waiting.scopeSessionId, encryption }))
                .resolves.toEqual({ kind: 'available', composer: waiting.composer });
        }
    });

    it.each([
        { signIn: 'Recovery Key with original key', credentials: { ...typed, legacyContentKey: encodeBase64(new Uint8Array(32).fill(7), 'base64url') } },
        { signIn: 'Recovery Key alone', credentials: typed },
        { signIn: 'paired Device', credentials: rotated },
    ])('round-trips saved Automation content after key replacement using $signIn', async ({ credentials }) => {
        const accountId = 'account-a';
        const homeId = 'srv_encryption_switch';
        const { verified } = await makeSignedAccountResourceRecipient({ accountId, homeId, recoverySecret });
        const contentKeyFingerprint = computeAccountEncryptionMigrateKeyFingerprintV1(await deriveAccountXWingDraft11PublicKey(deriveAccountContentRootV2(recoverySecret)));
        const snapshot = await materializeWorkflowAcceptedSnapshotFixture({
            definition: { version: 1, inputs: [], defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'example.agent', localId: 'agent' } } },
                blocks: [{ kind: 'step', id: 'step', document: { text: 'Retained work', references: [], attachments: [] }, input: [], result: { kind: 'text' } }] },
            context: { source: { kind: 'inline' }, inputs: {}, machineId: 'machine-a', executionTarget: { kind: 'session' },
                workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } },
                origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
        });
        const acceptedSnapshotEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
            mode: 'plain', binding: { v: 1, accountId, runId: retainedRun.runId, purpose: 'accepted_snapshot' }, acceptedSnapshot: snapshot,
        }));
        const recipe = serializeAutomationRunExecutionRecipeV1({
            v: 1, templateVersion: 4, template: { t: 'plain', v: { v: 1, prompt: '',
                actionInput: { kind: 'literal', value: { marker: 'retained-action' } } } },
            triggerEvidence: null, target: { kind: 'contributedAction', action: { pluginId: 'example.automations', localId: 'retained-action' } },
            assignmentMachineIds: ['machine-a'],
        });
        if (recipe.kind !== 'available') throw new Error('Expected Action recipe');
        const triggerId = AutomationTriggerIdSchema.parse('trigger-a');
        const scheduleEvidence = { v: 1 as const, kind: 'schedule' as const, scheduledFor: 1234 };
        const scheduled = { ...retainedRun, runId: 'run-action', automationId: 'automation-old', triggerId,
            occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: scheduleEvidence }),
            triggerEvidenceEnvelope: JSON.stringify({ t: 'plain', v: scheduleEvidence }),
            executionInputEnvelope: recipe.serialized };
        const workflow = { keyCensus: { runId: retainedRun.runId, ownerAccountId: accountId, access: 'owner' as const,
            encryptionMode: 'plain' as const, visibleTeamId: null, ownerAccountCurrentness: { mode: 'plain' as const, version: 1, contentKeyFingerprint: null },
            dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [] },
            acceptedSnapshotEnvelope, checkpointEnvelope: null, invocations: [] };
        const reportRecipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
            v: 2, templateVersion: 4, reportOnly: true, triggerEvidence: null,
            workflow: { t: 'plain', v: {
                workspace: { directory: '/chosen-project' }, executionTarget: { kind: 'session' },
                scopeSessionId: 'origin-chat', reportOnly: true,
            } },
        });
        if (reportRecipe.kind !== 'available') throw new Error('Expected report-only schedule recipe');
        const inventory: AccountEncryptionMigrateAutomationsInventoryResponse = {
            templates: [{ ...row(AUTOMATION_TEMPLATE_V02_MCP_PLAIN), triggerDefinitionEnvelopes: [] },
                { ...row(reportRecipe.serialized), automationId: 'automation-report', triggerDefinitionEnvelopes: [] }],
            runs: [scheduled, { ...retainedRun, workflow }],
        };
        const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 2 });
        const on = await buildAccountEncryptionMigrationAutomations({ accountId, fromMode: 'plain', toMode: 'e2ee',
            inventory, sourceStorage: PLAIN_ACCOUNT_SCOPED_STORAGE_FIXTURE, targetCredentials: credentials, targetWritePolicy: writePolicy,
            targetAccountRecipient: verified, targetRecipientHomeId: homeId });
        if (on.action !== 'migrate') throw new Error('Expected encrypted migration');
        expect(JSON.parse(on.runs[0]!.triggerEvidenceEnvelope!)).toMatchObject({ t: 'encrypted' });
        expect(on.runs[0]!.occurrenceEvidenceEqualityTag).toBeTruthy();
        expect(parseAutomationRunExecutionRecipeV1(on.runs[0]!.executionInputEnvelope!)).toMatchObject({ kind: 'available', recipe: { template: { t: 'encrypted' } } });
        const encryptedRun = on.runs[1]!.workflow!;
        const encryptedKey = encryptedRun.recipientKeyEnvelopes[0]!.encryptedDataKey;
        const closedKeyBytes = Buffer.from(encryptedKey, 'base64');
        closedKeyBytes[closedKeyBytes.length - 1]! ^= 1;
        const closedKey = closedKeyBytes.toString('base64');
        const turnOffClosedRun = (readPredecessorHistory: () => Promise<null>) => buildAccountEncryptionMigrationAutomations({
            accountId, fromMode: 'e2ee', toMode: 'plain',
            inventory: { templates: [], runs: [{ ...retainedRun, workflow: { ...workflow, acceptedSnapshotEnvelope: encryptedRun.acceptedSnapshotEnvelope,
                keyCensus: { ...workflow.keyCensus, encryptionMode: 'e2ee', dataEncryptionKey: closedKey, callerDataEncryptionKey: closedKey,
                    ownerAccountCurrentness: { mode: 'e2ee', version: 2, contentKeyFingerprint } } } }] },
            sourceStorage: { mode: 'e2ee', material: resolveAccountScopedCryptoMaterialFromCredentials(credentials, true, true), writePolicy, readPredecessorHistory },
            sourceCredentials: credentials, sourceContentKeyFingerprint: contentKeyFingerprint, targetCredentials: null });
        await expect(turnOffClosedRun(async () => null)).rejects.toMatchObject({ item: { kind: 'workflowRun' } });
        const lostConnection = new TypeError('Failed to fetch');
        await expect(turnOffClosedRun(async () => { throw lostConnection; })).rejects.toBe(lostConnection);
        const off = await buildAccountEncryptionMigrationAutomations({ accountId, fromMode: 'e2ee', toMode: 'plain',
            inventory: {
                templates: on.templates.map(template => ({ ...template, expectedTemplateVersion: template.expectedTemplateVersion + 1 })),
                runs: [{ ...scheduled, triggerEvidenceEnvelope: on.runs[0]!.triggerEvidenceEnvelope,
                    occurrenceEvidenceEqualityTag: on.runs[0]!.occurrenceEvidenceEqualityTag, executionInputEnvelope: on.runs[0]!.executionInputEnvelope },
                    { ...retainedRun, workflow: { ...workflow, acceptedSnapshotEnvelope: encryptedRun.acceptedSnapshotEnvelope,
                        keyCensus: { ...workflow.keyCensus, encryptionMode: 'e2ee', dataEncryptionKey: encryptedKey, callerDataEncryptionKey: encryptedKey,
                            ownerAccountCurrentness: { mode: 'e2ee', version: 2, contentKeyFingerprint } } } }],
            },
            sourceStorage: { mode: 'e2ee', material: resolveAccountScopedCryptoMaterialFromCredentials(credentials, true, true), writePolicy },
            sourceCredentials: credentials, sourceContentKeyFingerprint: contentKeyFingerprint, targetCredentials: null });
        if (off.action !== 'migrate') throw new Error('Expected plaintext migration');
        expect(openAutomationTemplateStoredV1({ accountMode: 'plain', templateCiphertext: off.templates[0]!.templateCiphertext }))
            .toMatchObject({ ok: true, template: { capabilitySelection: { mcp: AUTOMATION_TEMPLATE_V02_MCP_SELECTION } } });
        expect(off.runs[0]!.triggerEvidenceEnvelope).toBe(scheduled.triggerEvidenceEnvelope);
        expect(off.runs[0]!.occurrenceEvidenceEqualityTag).toBeNull();
        expect(JSON.parse(off.runs[0]!.executionInputEnvelope!)).toEqual(JSON.parse(recipe.serialized));
        expect(off.runs[1]!.workflow?.acceptedSnapshotEnvelope).toBe(acceptedSnapshotEnvelope);
        expect([on, off].map(switchResult => {
            const report = switchResult.templates.find(template => template.automationId === 'automation-report');
            return parseAutomationStoredWorkflowDefinitionRecipeV2(report?.templateCiphertext);
        })).toMatchObject([
            { kind: 'available', recipe: { reportOnly: true, workflow: { t: 'encrypted' } } },
            { kind: 'available', recipe: { reportOnly: true, workflow: { t: 'plain', v: { reportOnly: true, scopeSessionId: 'origin-chat' } } } },
        ]);
    });

    it('keeps retained public Home monitor occurrences public through both mode changes', async () => {
        const evidence = AutomationPluginEventOccurrenceEvidenceV1Schema.parse({ v: 1, kind: 'pluginEvent',
            eventRef: HOME_MONITOR_EVENT_REFS_V1.failed, sourceSelectorId: '11111111-1111-4111-8111-111111111111', occurrenceId: 'incident-a', occurredAt: 1234,
            payload: { transition: 'failed' } });
        const triggerId = AutomationTriggerIdSchema.parse('trigger-a');
        const run = { ...retainedRun, triggerId, occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence }),
            triggerEvidenceEnvelope: JSON.stringify({ t: 'plain', v: evidence }) };
        const credentials = { token: 'account', secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') };
        const on = await buildAccountEncryptionMigrationAutomations({ accountId: 'account-a', fromMode: 'plain', toMode: 'e2ee',
            inventory: { templates: [], runs: [run] }, sourceStorage: PLAIN_ACCOUNT_SCOPED_STORAGE_FIXTURE, targetCredentials: credentials,
            targetWritePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 2 }) });
        if (on.action !== 'migrate') throw new Error('Expected encrypted migration');
        expect(on.runs[0]?.triggerEvidenceEnvelope).toBe(run.triggerEvidenceEnvelope);
        expect(on.runs[0]?.occurrenceEvidenceEqualityTag).toBeNull();
        const off = await buildAccountEncryptionMigrationAutomations({ accountId: 'account-a', fromMode: 'e2ee', toMode: 'plain',
            inventory: { templates: [], runs: [run] }, sourceStorage: createE2eeAccountScopedStorageFixture(credentials), targetCredentials: null });
        if (off.action !== 'migrate') throw new Error('Expected plaintext migration');
        expect(off.runs[0]?.triggerEvidenceEnvelope).toBe(run.triggerEvidenceEnvelope);
    });

    it('preserves observation-only intent while advancing the existing definition revision on a mode change', async () => {
        const observationOnly = JSON.stringify({ kind: 'observationOnly', templateVersion: 4 });
        const converted = await convertAccountEncryptionMigrationTemplate({ id: 'monitor',
            templateCiphertext: observationOnly, toMode: 'e2ee' });
        expect(JSON.parse(converted)).toEqual({ kind: 'observationOnly', templateVersion: 5 });
        const writes: string[] = [];
        expect(await recoverAccountEncryptionMigrationAutomations({ templates: [row(observationOnly)],
            historicalMaterial, resolveSession: plainSession,
            commitTemplate: async (_id, _version, content) => { writes.push(content); },
        })).toEqual([{ automationId: 'automation-old', status: 'already_plain' }]);
        expect(writes).toEqual([]);
    });
    const destination = { connectionId: 'connection-a', endpoint: { kind: 'direct', audience: 'direct', id: 'destination-a' } };
    it.each([
        { hostedDataViewAlert: { destination, condition: {
            kind: 'percent_change', series: { kind: 'result', producer: { blockId: 'data-view', scope: { kind: 'current' } }, path: [] },
            cooldownMs: 900_000, direction: 'increase', percentThreshold: 25, minAbsoluteChange: 1, minPercentChange: 0, seasonality: 'none',
        } } },
        { hostedDataViewDigest: { destination } },
    ])('omits plain Channel delivery from the encrypted Account migration request (%j)', async delivery => {
        const observation = { kind: 'observationOnly', templateVersion: 4, ...delivery };
        const templateCiphertext = JSON.stringify(observation);
        const directive = await buildAccountEncryptionMigrationAutomations({
            accountId: 'account-a', fromMode: 'plain', toMode: 'e2ee', sourceStorage: PLAIN_ACCOUNT_SCOPED_STORAGE_FIXTURE,
            targetCredentials: typed, targetWritePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 2 }),
            inventory: { templates: [{ ...row(templateCiphertext), triggerDefinitionEnvelopes: [] }], runs: [] },
        });
        expect(directive.action).toBe('migrate');
        if (directive.action !== 'migrate') throw new Error('Expected encrypted migration');
        expect(JSON.parse(directive.templates[0]!.templateCiphertext)).toEqual({ kind: 'observationOnly', templateVersion: 5 });

        const scheduleOnly = await convertAccountEncryptionMigrationTemplate({ id: 'automation-old', templateCiphertext, toMode: 'e2ee' });
        expect(JSON.parse(scheduleOnly)).toEqual({ kind: 'observationOnly', templateVersion: 5 });
        const plain = await convertAccountEncryptionMigrationTemplate({ id: 'automation-old', templateCiphertext, toMode: 'plain' });
        expect(JSON.parse(plain)).toEqual({ ...observation, templateVersion: 5 });
    });

    it('normalizes retained occurrence evidence before deriving transition equality', async () => {
        const targetCredentials = { token: 'target', secret: Buffer.from(new Uint8Array(32).fill(7)).toString('base64url') };
        const knownEvidence = { v: 1 as const, kind: 'schedule' as const, scheduledFor: 1234 };
        const evidence = { ...knownEvidence, retired: true };
        const triggerId = AutomationTriggerIdSchema.parse('trigger-a');
        const occurrenceKey = deriveAutomationOccurrenceKeyV1({ triggerId, evidence: knownEvidence });
        const sealedInventory: AccountEncryptionMigrateAutomationsInventoryResponse = { templates: [], runs: [{
            runId: 'run-a', expectedRunRevision: 1, automationId: 'automation-a',
            occurrenceKey, triggerId,
            summaryCiphertext: null, triggerEvidenceEnvelope: JSON.stringify({ t: 'encrypted',
                c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'automation_trigger_evidence', material: historicalMaterial,
                    payload: knownEvidence, randomBytes: length => new Uint8Array(length).fill(9) }) }),
            occurrenceEvidenceEqualityTag: null, executionInputEnvelope: null, resultEnvelope: null,
            replyContextEnvelope: null, failureDetailEnvelope: null,
        }] };
        const produced = await buildAccountEncryptionMigrationAutomations({ accountId: 'account-a', fromMode: 'e2ee', toMode: 'plain',
            inventory: sealedInventory, sourceStorage: createE2eeAccountScopedStorageFixture(targetCredentials), targetCredentials: null });
        if (produced.action !== 'migrate') throw new Error('Expected canonical migration producer output');
        const stored = AutomationStoredContentEnvelopeV1Schema.parse(JSON.parse(produced.runs[0]!.triggerEvidenceEnvelope!));
        if (stored.t !== 'plain') throw new Error('Expected canonical plain producer output');
        const producedEvidence = AutomationOccurrenceEvidenceV1Schema.parse(stored.v);
        const inventory = { ...sealedInventory, runs: [{ ...sealedInventory.runs[0]!,
            triggerEvidenceEnvelope: JSON.stringify({ ...stored, v: { ...producedEvidence, retired: true } }),
        }] };
        const result = await buildAccountEncryptionMigrationAutomations({ accountId: 'account-a', fromMode: 'plain', toMode: 'e2ee',
            inventory, sourceStorage: PLAIN_ACCOUNT_SCOPED_STORAGE_FIXTURE, targetCredentials,
            targetWritePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 2 }) });
        expect(result.action).toBe('migrate');
        if (result.action !== 'migrate') throw new Error('Expected transition');
        expect(result.runs[0]?.occurrenceEvidenceEqualityTag).toBe(deriveAutomationOccurrenceEvidenceEqualityTagV1({
            accountId: 'account-a', automationId: 'automation-a', triggerId, occurrenceKey, evidence: knownEvidence,
            purposeSeparatedAccountKey: deriveAutomationTriggerEvidenceEqualityKeyV1({ material: historicalMaterial }),
        }));
        const opened = openAccountScopedBlobCiphertext({ kind: 'automation_trigger_evidence',
            material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(new Uint8Array(32).fill(7)) },
            ciphertext: JSON.parse(result.runs[0]!.triggerEvidenceEnvelope!).c });
        expect(opened?.value).toEqual(evidence);
        await expect(buildAccountEncryptionMigrationAutomations({ accountId: 'account-a', fromMode: 'plain', toMode: 'e2ee',
            inventory: { ...inventory, runs: [{ ...inventory.runs[0]!, triggerEvidenceEnvelope: JSON.stringify({ t: 'plain',
                v: { ...evidence, scheduledFor: -1 } }) }] }, sourceStorage: PLAIN_ACCOUNT_SCOPED_STORAGE_FIXTURE, targetCredentials,
            targetWritePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 2 }) })).rejects.toThrow();
    });
    it('does not declare historical material dispensable while trigger or retained Run content still needs it', () => {
        const plain = JSON.stringify({ t: 'plain', v: { retained: 'content' } });
        const inventory: AccountEncryptionMigrateAutomationsInventoryResponse = { templates: [], runs: [{
            runId: 'old-run', expectedRunRevision: 1, automationId: null, occurrenceKey: null, triggerId: null,
            summaryCiphertext: null, triggerEvidenceEnvelope: null, occurrenceEvidenceEqualityTag: null,
            executionInputEnvelope: null, resultEnvelope: plain, replyContextEnvelope: null, failureDetailEnvelope: null,
        }] };
        expect(isAccountEncryptionMigrationAutomationContentPlain(inventory)).toBe(true);
        expect(isAccountEncryptionMigrationAutomationContentPlain({ ...inventory, runs: [{ ...inventory.runs[0]!,
            summaryCiphertext: 'retained-summary', resultEnvelope: JSON.stringify({ t: 'legacySummaryCiphertext', c: 'retained-summary' }),
        }] })).toBe(false);
        expect(isAccountEncryptionMigrationAutomationContentPlain({ ...inventory, runs: [{ ...inventory.runs[0]!,
            resultEnvelope: JSON.stringify({ t: 'encrypted', c: 'retained-result' }),
        }] })).toBe(false);
        expect(isAccountEncryptionMigrationAutomationContentPlain({ templates: [{
            ...row(JSON.stringify({ kind: 'happier_automation_template_plain_v1', payload: { directory: '/repo', prompt: 'Review' } })),
            triggerDefinitionEnvelopes: [{ triggerId: AutomationTriggerIdSchema.parse('trigger-old'), triggerRevision: 1,
                envelope: JSON.stringify({ t: 'encrypted', c: 'retained-trigger' }) }],
        }], runs: [] })).toBe(false);
    });

    it('leaves valid current plain recipes untouched without treating current encrypted or malformed recipes as recovered', async () => {
        const definition = { v: 1, templateVersion: 2,
            template: { t: 'plain', v: { v: 1, prompt: 'Current task' } }, triggerEvidence: null,
            target: { kind: 'existingSession', sessionId: 'session-1' } };
        const workflow = { v: 2, templateVersion: 3,
            workflow: { t: 'plain', v: { workspace: { directory: '/repo' }, executionTarget: { kind: 'session' } } },
            triggerEvidence: null };
        const current = [serializeAutomationStoredDefinitionExecutionRecipeV1(definition),
            serializeAutomationStoredWorkflowDefinitionRecipeV2(workflow)];
        const writes: string[] = [];
        for (const serialized of current) {
            if (serialized.kind !== 'available') throw new Error('Invalid current recipe fixture');
            expect(await recoverAccountEncryptionMigrationAutomations({ templates: [row(serialized.serialized)],
                historicalMaterial, resolveSession: plainSession,
                commitTemplate: async (_id, _version, content) => { writes.push(content); },
            })).toEqual([{ automationId: 'automation-old', status: 'already_plain' }]);
        }
        expect(await recoverAccountEncryptionMigrationAutomations({ templates: [row(JSON.stringify({ ...workflow, retired: true }))],
            historicalMaterial, resolveSession: plainSession,
            commitTemplate: async (_id, _version, next) => { writes.push(next); },
        })).toEqual([{ automationId: 'automation-old', status: 'already_plain' }]);
        expect(serializeAutomationStoredWorkflowDefinitionRecipeV2({ ...workflow, retired: true }).kind).toBe('contentInvalid');
        for (const content of [JSON.stringify({ ...definition, template: { t: 'encrypted', c: 'unavailable' } }),
            JSON.stringify({ ...workflow, workflow: { t: 'encrypted', c: 'unavailable' } }),
            JSON.stringify({ ...workflow, templateVersion: 'invalid' })]) {
            expect(await recoverAccountEncryptionMigrationAutomations({ templates: [row(content)], historicalMaterial,
                resolveSession: plainSession, commitTemplate: async (_id, _version, next) => { writes.push(next); },
            })).toEqual([{ automationId: 'automation-old', status: 'locked' }]);
        }
        expect(writes).toEqual([]);
    });

    it.each([
        {
            kind: 'Action',
            serialize: () => serializeAutomationStoredDefinitionExecutionRecipeV1({
                v: 1,
                templateVersion: 2,
                template: { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                    kind: 'automation_template_payload', material: historicalMaterial,
                    payload: { v: 1, prompt: 'Current task', display: { name: 'Private action', description: null } },
                    randomBytes: length => new Uint8Array(length).fill(3),
                }) },
                triggerEvidence: null,
                target: { kind: 'existingSession', sessionId: 'session-1' },
            }),
            readDisplay: (serialized: string) => {
                const parsed = parseAutomationStoredDefinitionExecutionRecipeV1(serialized);
                if (parsed.kind !== 'available' || parsed.recipe.template.t !== 'plain') throw new Error('expected plain Action recipe');
                const payload = parsed.recipe.template.v;
                if (payload === null || typeof payload !== 'object' || Array.isArray(payload) || !('display' in payload)) throw new Error('expected Action display');
                return payload.display;
            },
        },
        {
            kind: 'Workflow',
            serialize: () => serializeAutomationStoredWorkflowDefinitionRecipeV2({
                v: 2,
                templateVersion: 2,
                workflow: { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                    kind: 'automation_template_payload', material: historicalMaterial,
                    payload: { workspace: { directory: '/repo' }, executionTarget: { kind: 'session' },
                        display: { name: 'Private workflow', description: 'Keep this title private' },
                        fixedEnvironmentOwners: { staging: { kind: 'team', teamId: 'team' } } },
                    randomBytes: length => new Uint8Array(length).fill(3),
                }) },
                triggerEvidence: null,
            }),
            readDisplay: (serialized: string) => {
                const parsed = parseAutomationStoredWorkflowDefinitionRecipeV2(serialized);
                if (parsed.kind !== 'available' || parsed.recipe.workflow.t !== 'plain') throw new Error('expected plain Workflow recipe');
                const payload = parsed.recipe.workflow.v;
                if (payload === null || typeof payload !== 'object' || Array.isArray(payload) || !('display' in payload)) throw new Error('expected Workflow display');
                expect(payload).not.toHaveProperty('fixedEnvironmentOwners');
                return payload.display;
            },
        },
    ])('converts the current $kind display carrier with the existing Account transition', async ({ serialize, readDisplay }) => {
        const recipe = serialize();
        if (recipe.kind !== 'available') throw new Error('expected current recipe');
        const retainedOuterField = { introducedByANewerWriter: true };
        const retainedRecipe = JSON.stringify({ ...JSON.parse(recipe.serialized), retainedOuterField });
        const sourceCredentials = { token: 'source', secret: Buffer.from(new Uint8Array(32).fill(7)).toString('base64url') };
        const eventDisplay = { name: 'Private event monitor', description: 'Keep this Event title private' };
        const triggerEnvelope = JSON.stringify({ t: 'encrypted', c: sealAccountScopedBlobCiphertext({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            kind: 'automation_trigger_definition', material: historicalMaterial,
            payload: { v: 1, binding: { v: 1, automationId: 'automation-current', triggerId: 'trigger-current',
                triggerRevision: 1, triggerKind: 'pluginEvent',
                eventRef: { pluginId: 'com.example.events', localId: 'changed' },
                sourceSelectorId: '11111111-1111-4111-8111-111111111111' },
            definition: { v: 1, automationDisplay: eventDisplay } },
            randomBytes: length => new Uint8Array(length).fill(4),
        }) });
        const directive = await buildAccountEncryptionMigrationAutomations({
            accountId: 'account-current', fromMode: 'e2ee', toMode: 'plain',
            inventory: { templates: [{ ...row(retainedRecipe), automationId: 'automation-current',
                triggerDefinitionEnvelopes: [{ triggerId: AutomationTriggerIdSchema.parse('trigger-current'), triggerRevision: 1,
                    envelope: triggerEnvelope }] }], runs: [] },
            sourceStorage: createE2eeAccountScopedStorageFixture(sourceCredentials), targetCredentials: null,
        });
        if (directive.action !== 'migrate') throw new Error('expected migration directive');
        expect(readDisplay(directive.templates[0]!.templateCiphertext)).toMatchObject({ name: expect.stringMatching(/^Private /) });
        expect(JSON.parse(directive.templates[0]!.templateCiphertext)).toMatchObject({ retainedOuterField });
        const migratedTrigger = AutomationStoredContentEnvelopeV1Schema.parse(
            JSON.parse(directive.templates[0]!.triggerDefinitionEnvelopes[0]!.envelope),
        );
        if (migratedTrigger.t !== 'plain') throw new Error('expected plain Event envelope');
        expect(migratedTrigger.v).toMatchObject({ definition: { automationDisplay: eventDisplay } });
    });

    it('turns encryption off and on again for the frozen input of a Run whose schedule is still in the 0.2 form', async () => {
        const credentials = { token: 'account', secret: Buffer.from(new Uint8Array(32).fill(7)).toString('base64url') };
        const origin = { kind: 'scheduled' as const, scheduledFor: 1234 };
        const run = (templateCiphertext: string) => ({ runId: 'run-kept', expectedRunRevision: 1, automationId: 'automation-old',
            occurrenceKey: null, triggerId: null, summaryCiphertext: null, triggerEvidenceEnvelope: null, occurrenceEvidenceEqualityTag: null,
            executionInputEnvelope: JSON.stringify({ kind: 'happier_automation_run_execution_input_v1', targetType: 'new_session',
                templateVersion: 4, templateCiphertext, origin }),
            resultEnvelope: null, replyContextEnvelope: null, failureDetailEnvelope: null });
        const off = await buildAccountEncryptionMigrationAutomations({ accountId: 'account-a', fromMode: 'e2ee', toMode: 'plain',
            inventory: { templates: [], runs: [run(AUTOMATION_TEMPLATE_V02_ENCRYPTED)] },
            sourceStorage: createE2eeAccountScopedStorageFixture(credentials), targetCredentials: null });
        if (off.action !== 'migrate') throw new Error('expected migration directive');
        const plain = JSON.parse(off.runs[0]!.executionInputEnvelope!);
        expect(plain).toMatchObject({ kind: 'happier_automation_run_execution_input_v1', templateVersion: 4, origin });
        expect(JSON.parse(plain.templateCiphertext)).toMatchObject({ kind: 'happier_automation_template_plain_v1',
            payload: { directory: '/repo', prompt: 'Review the release' } });
        const on = await buildAccountEncryptionMigrationAutomations({ accountId: 'account-a', fromMode: 'plain', toMode: 'e2ee',
            inventory: { templates: [], runs: [run(plain.templateCiphertext)] }, sourceStorage: PLAIN_ACCOUNT_SCOPED_STORAGE_FIXTURE,
            targetCredentials: credentials, targetWritePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 2 }) });
        if (on.action !== 'migrate') throw new Error('expected migration directive');
        expect(JSON.parse(JSON.parse(on.runs[0]!.executionInputEnvelope!).templateCiphertext).kind).toBe('happier_automation_template_encrypted_v1');
        expect(on.runs[0]!.executionInputEnvelope).not.toContain('Review the release');
    });

    it('names an Automation or Run whose 0.2 template no key opens, but not while the earlier keys can’t be asked for', async () => {
        const otherCredentials = { token: 'account', secret: Buffer.from(new Uint8Array(32).fill(8)).toString('base64url') };
        const turnOff = (inventory: Partial<AccountEncryptionMigrateAutomationsInventoryResponse>, readPredecessorHistory: () => Promise<null>) =>
            buildAccountEncryptionMigrationAutomations({ accountId: 'account-a', fromMode: 'e2ee', toMode: 'plain',
                inventory: { templates: [], runs: [], ...inventory }, targetCredentials: null,
                sourceStorage: { ...createE2eeAccountScopedStorageFixture(otherCredentials), readPredecessorHistory },
                readAutomationTitle: async () => 'Nightly cleanup' });
        const templates = [{ ...row(AUTOMATION_TEMPLATE_V02_ENCRYPTED), triggerDefinitionEnvelopes: [] }];
        const runs = [{ ...retainedRun, executionInputEnvelope: JSON.stringify({ kind: 'happier_automation_run_execution_input_v1',
            targetType: 'new_session', templateVersion: 4, templateCiphertext: AUTOMATION_TEMPLATE_V02_ENCRYPTED,
            origin: { kind: 'scheduled', scheduledFor: 1234 } }) }];
        await expect(turnOff({ templates }, async () => null)).rejects.toMatchObject({ item: { kind: 'automation', title: 'Nightly cleanup' } });
        await expect(turnOff({ runs }, async () => null)).rejects.toMatchObject({ item: { kind: 'workflowRun' } });
        const unreachable = async () => { throw new TypeError('Failed to fetch'); };
        await expect(turnOff({ templates }, unreachable)).rejects.toMatchObject({ name: 'AutomationTemplateEncryptionMaterialUnavailableError' });
        await expect(turnOff({ runs }, unreachable)).rejects.toMatchObject({ name: 'AutomationTemplateEncryptionMaterialUnavailableError' });
    });

    it.each([
        { fromMode: 'plain', toMode: 'e2ee', templateCiphertext: AUTOMATION_TEMPLATE_V02_MCP_PLAIN },
        { fromMode: 'e2ee', toMode: 'plain', templateCiphertext: AUTOMATION_TEMPLATE_V02_MCP_ENCRYPTED },
    ] as const)('preserves the released MCP choice when changing encryption from $fromMode to $toMode', async ({ fromMode, toMode, templateCiphertext }) => {
        const credentials = { token: 'account', secret: Buffer.from(new Uint8Array(32).fill(7)).toString('base64url') };
        const directive = await buildAccountEncryptionMigrationAutomations({
            accountId: 'account-a', fromMode, toMode,
            inventory: { templates: [{ ...row(templateCiphertext), triggerDefinitionEnvelopes: [] }], runs: [] },
            sourceStorage: fromMode === 'e2ee' ? createE2eeAccountScopedStorageFixture(credentials) : PLAIN_ACCOUNT_SCOPED_STORAGE_FIXTURE,
            targetCredentials: toMode === 'e2ee' ? credentials : null,
            ...(toMode === 'e2ee' ? { targetWritePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 2 }) } : {}),
        });
        if (directive.action !== 'migrate') throw new Error('expected migration directive');
        const result = openAutomationTemplateStoredV1({
            accountMode: toMode, templateCiphertext: directive.templates[0]!.templateCiphertext,
            ...(toMode === 'e2ee' ? { material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(new Uint8Array(32).fill(7)) } } : {}),
        });
        expect(result).toMatchObject({ ok: true, template: {
            capabilitySelection: { mcp: AUTOMATION_TEMPLATE_V02_MCP_SELECTION },
        } });
    });

    it('converts the Action recipe a Run kept, with its evidence', async () => {
        const recipe = serializeAutomationRunExecutionRecipeV1({ v: 1, templateVersion: 2, template: { t: 'plain', v: { v: 1, prompt: 'Current task' } },
            triggerEvidence: null, target: { kind: 'existingSession', sessionId: 'session-1' }, assignmentMachineIds: ['machine-1'] });
        if (recipe.kind !== 'available') throw new Error('expected current recipe');
        const credentials = { token: 'account', secret: Buffer.from(new Uint8Array(32).fill(7)).toString('base64url') };
        const inventory = (executionInputEnvelope: string): AccountEncryptionMigrateAutomationsInventoryResponse => ({ templates: [], runs: [{
            runId: 'run-action', expectedRunRevision: 1, automationId: 'automation-old', occurrenceKey: null, triggerId: null, summaryCiphertext: null,
            triggerEvidenceEnvelope: null, occurrenceEvidenceEqualityTag: null, executionInputEnvelope, resultEnvelope: null,
            replyContextEnvelope: null, failureDetailEnvelope: null }] });
        const on = await buildAccountEncryptionMigrationAutomations({ accountId: 'account-a', fromMode: 'plain', toMode: 'e2ee',
            inventory: inventory(recipe.serialized), sourceStorage: PLAIN_ACCOUNT_SCOPED_STORAGE_FIXTURE, targetCredentials: credentials,
            targetWritePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }) });
        if (on.action !== 'migrate') throw new Error('expected migration directive');
        const sealed = on.runs[0]!.executionInputEnvelope!;
        expect(parseAutomationRunExecutionRecipeV1(sealed)).toMatchObject({ kind: 'available', recipe: { template: { t: 'encrypted' } } });
        const off = await buildAccountEncryptionMigrationAutomations({ accountId: 'account-a', fromMode: 'e2ee', toMode: 'plain',
            inventory: inventory(sealed), sourceStorage: createE2eeAccountScopedStorageFixture(credentials), targetCredentials: null });
        if (off.action !== 'migrate') throw new Error('expected migration directive');
        expect(JSON.parse(off.runs[0]!.executionInputEnvelope!)).toEqual(JSON.parse(recipe.serialized));
    });

    it('keeps a preview enrollment working by copying its Environment into the encrypted Event definition', async () => {
        const targetCredentials = { token: 'target', secret: Buffer.from(new Uint8Array(32).fill(7)).toString('base64url') };
        const convert = async (previewRole?: 'preview_admission') => {
            const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({ v: 2, templateVersion: 4,
                workflow: { t: 'plain', v: { workspace: { directory: '/repo' }, executionTarget: { kind: 'detached_run' },
                    deploymentPreview: { serverId: 'home', environmentId: 'template', owner: { kind: 'account', accountId: 'account-a' } } } },
                ...(previewRole ? { deploymentEnvironment: { serverId: 'home', environmentId: 'template', projectSourceId: 'source', previewRole } } : {}),
                triggerEvidence: null });
            if (recipe.kind !== 'available') throw new Error('expected current recipe');
            const definition = { v: 1, sourceInstanceId: 'github:repository:42', displayLabel: 'owner/app' };
            const directive = await buildAccountEncryptionMigrationAutomations({ accountId: 'account-a', fromMode: 'plain', toMode: 'e2ee',
                inventory: { templates: [{ ...row(recipe.serialized), triggerDefinitionEnvelopes: [{
                    triggerId: AutomationTriggerIdSchema.parse('trigger-preview'), triggerRevision: 1,
                    envelope: JSON.stringify({ t: 'plain', v: { v: 1, binding: { v: 1, automationId: 'automation-old', triggerId: 'trigger-preview',
                        triggerRevision: 1, triggerKind: 'pluginEvent', eventRef: { pluginId: 'com.example.events', localId: 'changed' },
                        sourceSelectorId: '11111111-1111-4111-8111-111111111111' }, definition } }) }] }], runs: [] },
                sourceStorage: PLAIN_ACCOUNT_SCOPED_STORAGE_FIXTURE, targetCredentials,
                targetWritePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 2 }) });
            if (directive.action !== 'migrate') throw new Error('expected migration directive');
            const opened = openAccountScopedBlobCiphertext({ kind: 'automation_trigger_definition',
                material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(new Uint8Array(32).fill(7)) },
                ciphertext: JSON.parse(directive.templates[0]!.triggerDefinitionEnvelopes[0]!.envelope).c });
            return { definition, stored: opened?.value };
        };
        const enrolled = await convert('preview_admission');
        expect(enrolled.stored).toMatchObject({ definition: { ...enrolled.definition,
            deploymentPreview: { serverId: 'home', environmentId: 'template' } } });
        expect(enrolled.stored).not.toHaveProperty('definition.deploymentPreview.owner');
        const other = await convert();
        expect(other.stored).toMatchObject({ definition: other.definition });
        expect(other.stored).not.toHaveProperty('definition.deploymentPreview');
    });

    it('names the trigger that only works with encryption instead of asking to delete its Workflow', async () => {
        const credentials = { token: 'account', secret: Buffer.from(new Uint8Array(32).fill(7)).toString('base64url') };
        const turnOff = (definition: Record<string, unknown>) => {
            const envelope = sealAccountScopedBlobCiphertext({ kind: 'automation_trigger_definition', randomBytes: size => new Uint8Array(size).fill(3),
                material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(new Uint8Array(32).fill(7)) },
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 2 }),
                payload: { v: 1, binding: { v: 1, automationId: 'automation-old', triggerId: 'trigger-mcp', triggerRevision: 1,
                    triggerKind: 'pluginEvent', eventRef: { pluginId: 'com.example.events', localId: 'changed' },
                    sourceSelectorId: '11111111-1111-4111-8111-111111111111' }, definition } });
            return buildAccountEncryptionMigrationAutomations({ accountId: 'account-a', fromMode: 'e2ee', toMode: 'plain',
                inventory: { templates: [{ ...row(AUTOMATION_TEMPLATE_V02_ENCRYPTED), triggerDefinitionEnvelopes: [{
                    triggerId: AutomationTriggerIdSchema.parse('trigger-mcp'), triggerRevision: 1,
                    envelope: JSON.stringify({ t: 'encrypted', c: envelope }) }] }], runs: [] },
                targetCredentials: null, sourceStorage: createE2eeAccountScopedStorageFixture(credentials),
                readAutomationTitle: async () => 'Nightly cleanup' });
        };
        const definition = { v: 1, sourceInstanceId: 'mcp:issues', displayLabel: 'Issue opened', sourceConfig: {}, filter: null, maximumObservationAgeMs: 60_000 };
        await expect(turnOff({ ...definition, sep3415WebhookSigningSecret: 'whsec_fixture' }))
            .rejects.toMatchObject({ item: { kind: 'privateTrigger', title: 'Nightly cleanup · Issue opened' } });
        await expect(turnOff(definition)).resolves.toMatchObject({ action: 'migrate' });
    });

    it.each([AUTOMATION_TEMPLATE_V02_ENCRYPTED, AUTOMATION_TEMPLATE_V02_RAW_ENCRYPTED,
        AUTOMATION_TEMPLATE_V02_EXISTING_ENCRYPTED, AUTOMATION_TEMPLATE_V02_EXISTING_RAW_ENCRYPTED])
        ('recovers exact predecessor bytes to canonical plain content and is idempotent', async (templateCiphertext) => {
            const writes: Array<{ id: string; version: number; content: string }> = [];
            const recover = (content: string) => recoverAccountEncryptionMigrationAutomations({
                templates: [row(content)], historicalMaterial, resolveSession: plainSession,
                commitTemplate: async (id, version, next) => { writes.push({ id, version, content: next }); },
            });
            expect(await recover(templateCiphertext)).toEqual([{ automationId: 'automation-old', status: 'recovered' }]);
            expect(writes).toHaveLength(1);
            expect(writes[0]).toMatchObject({ id: 'automation-old', version: 4 });
            expect(JSON.parse(writes[0]!.content)).toMatchObject({ kind: 'happier_automation_template_plain_v1',
                payload: { directory: '/repo', prompt: 'Review the release' } });
            expect(JSON.parse(writes[0]!.content)).not.toHaveProperty('existingSessionId');
            expect(await recover(writes[0]!.content)).toEqual([{ automationId: 'automation-old', status: 'already_plain' }]);
            expect(writes).toHaveLength(1);
        });

    it('preserves an exact retained E2EE Session template even when its Session key is not embedded', async () => {
        const converted = await convertAccountEncryptionMigrationTemplate({ id: 'automation-old',
            templateCiphertext: AUTOMATION_TEMPLATE_V02_EXISTING_ENCRYPTED, toMode: 'plain',
            historicalMaterial, resolveSession: retainedSession });
        expect(converted).toBe(AUTOMATION_TEMPLATE_V02_EXISTING_ENCRYPTED);
        const writes: string[] = [];
        expect(await recoverAccountEncryptionMigrationAutomations({ templates: [row(converted)],
            historicalMaterial, resolveSession: retainedSession,
            commitTemplate: async (_id, _version, content) => { writes.push(content); },
        })).toEqual([{ automationId: 'automation-old', status: 'retained_e2ee' }]);
        expect(writes).toEqual([]);
    });

    it.each([
        { templateCiphertext: AUTOMATION_TEMPLATE_V02_ENCRYPTED,
            machineKey: deriveAccountMachineKeyFromRecoverySecret(new Uint8Array(32).fill(7)) },
        { templateCiphertext: AUTOMATION_TEMPLATE_V02_RAW_ENCRYPTED, machineKey: new Uint8Array(32).fill(7) },
    ])('recovers scoped and raw predecessor bytes using genuine historical machine-key custody', async ({ templateCiphertext, machineKey }) => {
        let committed: string | null = null;
        expect(await recoverAccountEncryptionMigrationAutomations({ templates: [row(templateCiphertext)],
            historicalMaterial: { type: 'dataKey', machineKey }, resolveSession: plainSession,
            commitTemplate: async (_id, _version, content) => { committed = content; },
        })).toEqual([{ automationId: 'automation-old', status: 'recovered' }]);
        expect(JSON.parse(committed!)).toMatchObject({ kind: 'happier_automation_template_plain_v1',
            payload: { directory: '/repo', prompt: 'Review the release' } });
    });

    it('preserves a transport failure resolving an Automation’s retained Session', async () => {
        const failure = new TypeError('Network request failed');
        const resolveSession = vi.fn(async () => { throw failure; });
        await expect(buildAccountEncryptionMigrationAutomations({
            accountId: 'owner', fromMode: 'e2ee', toMode: 'plain', targetCredentials: null,
            sourceStorage: { mode: 'e2ee', material: historicalMaterial,
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                readPredecessorHistory: async () => null },
            inventory: { templates: [{ ...row(AUTOMATION_TEMPLATE_V02_EXISTING_ENCRYPTED), triggerDefinitionEnvelopes: [] }], runs: [] },
            resolveSession,
        })).rejects.toBe(failure);
        expect(resolveSession).toHaveBeenCalledWith('session-old');
    });

    it('uses authoritative Session mode rather than a stale embedded key when recovering', async () => {
        const opened = openAutomationTemplateStoredForMigrationV1({
            templateCiphertext: AUTOMATION_TEMPLATE_V02_EXISTING_ENCRYPTED, material: historicalMaterial,
        });
        expect(opened.ok).toBe(true);
        if (!opened.ok) throw new Error('Pinned predecessor fixture unavailable');
        const encrypted = JSON.stringify({ kind: 'happier_automation_template_encrypted_v1', existingSessionId: 'session-old',
            payloadCiphertext: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'automation_template_payload', material: historicalMaterial,
                payload: { ...opened.template, sessionEncryptionMode: 'e2ee', sessionEncryptionKeyBase64: 'old-session-key' },
                randomBytes: (size) => new Uint8Array(size).fill(1) }),
        });
        await expect(convertAccountEncryptionMigrationTemplate({ id: 'old', templateCiphertext: encrypted,
            toMode: 'plain', historicalMaterial })).rejects.toThrow('encryption material is unavailable');
        const converted = await convertAccountEncryptionMigrationTemplate({ id: 'old', templateCiphertext: encrypted,
            toMode: 'plain', historicalMaterial, resolveSession: plainSession });
        expect(JSON.parse(converted).payload).toMatchObject({ existingSessionId: 'session-old', sessionEncryptionMode: 'plain' });
        expect(JSON.parse(converted).payload).not.toHaveProperty('sessionEncryptionKeyBase64');
    });

    it('leaves failed decryptions and unavailable target Sessions locked with zero writes', async () => {
        const writes: string[] = [];
        const commitTemplate = async (_id: string, _version: number, content: string) => { writes.push(content); };
        expect(await recoverAccountEncryptionMigrationAutomations({ templates: [row(AUTOMATION_TEMPLATE_V02_ENCRYPTED)],
            historicalMaterial: { type: 'legacy', secret: new Uint8Array(32).fill(8) }, resolveSession: plainSession,
            commitTemplate,
        })).toEqual([{ automationId: 'automation-old', status: 'locked' }]);
        expect(await recoverAccountEncryptionMigrationAutomations({ templates: [row(AUTOMATION_TEMPLATE_V02_EXISTING_ENCRYPTED)],
            historicalMaterial, resolveSession: async () => null, commitTemplate,
        })).toEqual([{ automationId: 'automation-old', status: 'locked' }]);
        expect(writes).toEqual([]);
    });

    it('does not overwrite a CAS conflict or retry it and continues independent recovery', async () => {
        const attempts: string[] = [];
        const conflict = Object.assign(new Error('Changed elsewhere'), { code: 'automation_template_version_conflict' });
        expect(await recoverAccountEncryptionMigrationAutomations({ templates: [row(AUTOMATION_TEMPLATE_V02_ENCRYPTED),
            { ...row(AUTOMATION_TEMPLATE_V02_ENCRYPTED), automationId: 'next' }], historicalMaterial,
            resolveSession: plainSession, commitTemplate: async (id) => {
                attempts.push(id);
                if (id === 'automation-old') throw conflict;
            },
        })).toEqual([{ automationId: 'automation-old', status: 'conflict' }, { automationId: 'next', status: 'recovered' }]);
        expect(attempts).toEqual(['automation-old', 'next']);
    });

    it('stops before mutation when the captured Account scope is no longer current', async () => {
        const writes: string[] = [];
        let current = true;
        await expect(recoverAccountEncryptionMigrationAutomations({
            templates: [row(AUTOMATION_TEMPLATE_V02_EXISTING_ENCRYPTED)], historicalMaterial,
            resolveSession: async (sessionId) => { current = false; return plainSession(sessionId); },
            isCurrent: () => current, commitTemplate: async (id) => { writes.push(id); },
        })).rejects.toThrow('Account encryption scope changed');
        expect(writes).toEqual([]);
    });
});
