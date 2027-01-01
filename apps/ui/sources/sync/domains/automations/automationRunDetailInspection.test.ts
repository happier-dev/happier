import { describe, expect, it, vi } from 'vitest';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import {
    AutomationV3RunDetailSchema} from '@happier-dev/protocol/automations/automationApiV3';
import {
    convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1} from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import {
    admitAccountWritePolicy,
    createAccountScopedCryptoMaterialSnapshotV1,
    sealAccountScopedBlobCiphertext} from '@happier-dev/protocol/crypto/accountScopedCipher';
import {
    createCanonicalJsonSigningInput} from '@happier-dev/protocol/crypto/canonicalJson';
import {
    AutomationPluginEventOccurrenceEvidenceV1Schema, buildAutomationConversationOccurrenceEvidenceV1, deriveAutomationOccurrenceKeyV1} from '@happier-dev/protocol/automations/automationOccurrenceV1';
import {
    AutomationRunTriggerEvidenceV1Schema,
    materializeAutomationRunPromptV1,
    materializeAutomationRunExecutionRecipeV1,
    parseAutomationRunExecutionRecipeV1,
    serializeAutomationRunExecutionRecipeV1,
} from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import {
    sealAutomationRunFailureDetailStoredEnvelopeV1} from '@happier-dev/protocol/automations/automationRunFailureDetailStoredContent';
import {
    sealAutomationRunResultStoredEnvelopeV1} from '@happier-dev/protocol/automations/automationReplyHandoffStoredContent';

import { encodeBase64 } from '@/encryption/base64';
import { resolveAccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import { inspectAutomationRunDetailPrivateContent, readAutomationRunDetailConversationTrigger } from './automationRunDetailInspection';

const ACCOUNT_CURRENTNESS_PLAIN = {
    mode: 'plain' as const,
    version: 7,
    contentKeyFingerprint: null,
    signingKeyFingerprint: null,
    updatedAt: 7,
};

const ACCOUNT_MATERIAL = {
    type: 'legacy' as const,
    secret: new Uint8Array(32).fill(7),
};

const ACCOUNT_CURRENTNESS_E2EE = {
    mode: 'e2ee' as const,
    version: 8,
    contentKeyFingerprint: 'current-content-key',
    signingKeyFingerprint: null,
    updatedAt: 8,
};

const parsedEventEvidence = AutomationRunTriggerEvidenceV1Schema.parse({
    v: 1,
    kind: 'pluginEvent' as const,
    eventRef: {
        pluginId: 'com.example.github',
        localId: 'issue-opened',
    },
    sourceSelectorId: '9d5af559-2c82-4c22-b6a0-ecabce38a631',
    occurrenceId: 'occurrence-1',
    occurredAt: 1_700_000_000_000,
    payload: { action: 'opened', issue: { number: 42 } },
    sourceInstanceId: 'repository-acme-example',
    sourceContractVersion: 1,
    observationReceivedAt: 1_700_000_000_100,
    filter: { version: 1, result: 'matched' as const },
});
if (parsedEventEvidence.kind !== 'pluginEvent') {
    throw new Error('Expected plugin-event evidence fixture');
}
const EVENT_EVIDENCE = parsedEventEvidence;
const EVENT_TRIGGER_ID = 'trigger-event-1';

function deriveOccurrenceKey(): string {
    return deriveAutomationOccurrenceKeyV1({
        triggerId: EVENT_TRIGGER_ID,
        evidence: {
            v: EVENT_EVIDENCE.v,
            kind: EVENT_EVIDENCE.kind,
            eventRef: EVENT_EVIDENCE.eventRef,
            sourceSelectorId: EVENT_EVIDENCE.sourceSelectorId,
            occurrenceId: EVENT_EVIDENCE.occurrenceId,
            occurredAt: EVENT_EVIDENCE.occurredAt,
            payload: EVENT_EVIDENCE.payload,
        },
    });
}

// A Session-scoped PR comment start: the pull request is sealed in the occurrence evidence, never the cause.
const CONVERSATION_EVIDENCE = buildAutomationConversationOccurrenceEvidenceV1({
    accountMode: 'e2ee', bindingId: 'binding-1', occurrenceId: 'github:comment:1', occurredAt: 1_700_000_000_000,
    caller: { pluginId: 'happier.channels', contributionLocalId: 'provider/observation-ingest-v1', machineId: 'machine-1' },
    sender: { principalId: 'github:user:7' }, text: '@happier review this', resultDelivery: { kind: 'none' },
    hostEvidence: { sessionId: 'session-1', triggerId: AutomationTriggerIdSchema.parse('trigger-pr'), triggerRevision: 0, triggerKind: 'prComment',
        bindingId: 'binding-1', pullRequest: { repository: 'acme/widgets', number: 7 },
        observationActorPrincipalId: 'github:user:7', actor: { principalId: 'github:user:7', repositoryWriteAccess: true } },
});

function createConversationDetail(params: Readonly<{
    triggerEvidenceEnvelope: string;
    occurrenceKey?: string;
    executionInputEnvelope?: string | null;
}>) {
    return AutomationV3RunDetailSchema.parse({
        ...createDetail({ recipe: createPlainRecipe() }),
        triggerId: 'trigger-pr',
        cause: { kind: 'conversation', triggerId: 'trigger-pr', occurredAt: CONVERSATION_EVIDENCE.occurredAt,
            occurrenceKey: params.occurrenceKey ?? deriveAutomationOccurrenceKeyV1(CONVERSATION_EVIDENCE) },
        ...(params.executionInputEnvelope ? {} : { workflowRun: { recipeKind: 'workflow-v2', workflowRunId: 'run-1' } }),
        executionInputEnvelope: params.executionInputEnvelope ?? null,
        triggerEvidenceEnvelope: params.triggerEvidenceEnvelope,
    });
}

function createPlainRecipe() {
    return {
        v: 1,
        templateVersion: 4,
        template: {
            t: 'plain' as const,
            v: { v: 1, prompt: 'Review this Event: {{input}}' },
        },
        triggerEvidence: {
            t: 'plain' as const,
            v: EVENT_EVIDENCE,
        },
        target: {
            kind: 'existingSession' as const,
            sessionId: 'session-1',
        },
        assignmentMachineIds: ['machine-1'],
    };
}

function createDetail(params: Readonly<{
    recipe: unknown;
    resultEnvelope?: string | null;
    triggerEvidenceEnvelope?: string | null;
    errorDetailEnvelope?: string | null;
}>) {
    const serialized = serializeAutomationRunExecutionRecipeV1(params.recipe);
    if (serialized.kind !== 'available') {
        throw new Error('Expected the strict test recipe to serialize');
    }
    const parsedRecipe = parseAutomationRunExecutionRecipeV1(serialized.serialized);
    if (parsedRecipe.kind !== 'available') {
        throw new Error('Expected the strict test recipe to parse');
    }
    return AutomationV3RunDetailSchema.parse({
        id: 'run-1',
        automationId: 'automation-1',
        revision: 1,
        state: 'succeeded',
        triggerId: EVENT_TRIGGER_ID,
        triggerRetired: false,
        cause: {
            kind: 'trigger',
            triggerId: EVENT_TRIGGER_ID,
            triggerRevision: 1,
            triggerKind: 'pluginEvent',
            occurrenceKey: deriveOccurrenceKey(),
            occurredAt: EVENT_EVIDENCE.occurredAt,
            evidence: {
                eventRef: EVENT_EVIDENCE.eventRef,
                sourceSelectorId: EVENT_EVIDENCE.sourceSelectorId,
            },
        },
        dueAt: EVENT_EVIDENCE.occurredAt,
        claimedAt: EVENT_EVIDENCE.occurredAt,
        startedAt: EVENT_EVIDENCE.occurredAt,
        finishedAt: EVENT_EVIDENCE.occurredAt + 1,
        claimedByMachineId: 'machine-1',
        leaseExpiresAt: null,
        attempt: 2,
        errorCode: null,
        producedSessionId: null,
        executionDispatchState: null,
        executionAttempt: 0,
        replyHandoffState: 'none',
        replyHandoffAttempt: 0,
        replyHandoffDueAt: null,
        createdAt: EVENT_EVIDENCE.occurredAt,
        updatedAt: EVENT_EVIDENCE.occurredAt + 1,
        triggerEvidenceEnvelope: params.triggerEvidenceEnvelope
            ?? createCanonicalJsonSigningInput(parsedRecipe.recipe.triggerEvidence),
        executionInputEnvelope: serialized.serialized,
        resultEnvelope: params.resultEnvelope ?? null,
        legacySummaryCiphertext: null,
        executionNativeRunId: null,
        executionNativeCallId: null,
        executionNativeSidechainId: null,
        events: [],
        errorDetailEnvelope: params.errorDetailEnvelope ?? null,
    });
}

function createPlainResultEnvelope(): string {
    return JSON.stringify(sealAutomationRunResultStoredEnvelopeV1({
        mode: 'plain',
        correspondence: {
            accountId: 'account-1',
            automationId: 'automation-1',
            runId: 'run-1',
        },
        result: { v: 1, kind: 'text', text: 'The issue was reviewed.' },
    }));
}

describe('inspectAutomationRunDetailPrivateContent', () => {
    it('projects persisted trigger evidence with retired fields instead of hiding the run', async () => {
        const detail = createDetail({ recipe: createPlainRecipe() });
        const evidence = { t: 'plain', v: { ...EVENT_EVIDENCE, retired: true } };
        const recipe = { ...createPlainRecipe(), triggerEvidence: evidence };
        const inspection = await inspectAutomationRunDetailPrivateContent({
            detail: { ...detail, executionInputEnvelope: createCanonicalJsonSigningInput(recipe), triggerEvidenceEnvelope: createCanonicalJsonSigningInput(evidence) },
            accountCurrentness: ACCOUNT_CURRENTNESS_PLAIN,
        });
        expect(inspection.recipe).toMatchObject({ kind: 'available', evidence: EVENT_EVIDENCE });
        if (inspection.recipe.kind === 'available') expect(inspection.recipe.evidence).not.toHaveProperty('retired');
        expect((await inspectAutomationRunDetailPrivateContent({
            detail: { ...detail, executionInputEnvelope: createCanonicalJsonSigningInput(recipe),
                triggerEvidenceEnvelope: createCanonicalJsonSigningInput({ ...evidence,
                    v: { ...evidence.v, occurrenceId: 'different-occurrence' } }) },
            accountCurrentness: ACCOUNT_CURRENTNESS_PLAIN,
        })).recipe).toMatchObject({ kind: 'invalid' });
    });
    it('opens the retained Workflow event on the keyed Account device and refuses a different occurrence', async () => {
        const { v, kind, eventRef, sourceSelectorId, occurrenceId, occurredAt, payload } = EVENT_EVIDENCE;
        const evidence = AutomationPluginEventOccurrenceEvidenceV1Schema.parse({
            v, kind, eventRef, sourceSelectorId, occurrenceId, occurredAt, payload,
        });
        const run = createDetail({ recipe: createPlainRecipe() });
        const detail = {
            ...run,
            workflowRun: { recipeKind: 'workflow-v2' as const, workflowRunId: 'run-1' },
            executionInputEnvelope: null,
            triggerEvidenceEnvelope: JSON.stringify({
                t: 'encrypted',
                c: sealAccountScopedBlobCiphertext({
                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                    kind: 'automation_trigger_evidence',
                    material: ACCOUNT_MATERIAL,
                    payload: evidence,
                    randomBytes: (length) => new Uint8Array(length).fill(1),
                }),
            }),
        };
        const input = { detail, accountCurrentness: ACCOUNT_CURRENTNESS_E2EE };
        await expect(inspectAutomationRunDetailPrivateContent(input)).resolves.toMatchObject({
            event: { kind: 'unavailable', reason: 'materialUnavailable' },
        });
        await expect(inspectAutomationRunDetailPrivateContent({ ...input, material: ACCOUNT_MATERIAL })).resolves.toMatchObject({
            event: { kind: 'available', evidence },
        });
        if (detail.cause.kind !== 'trigger' || detail.cause.triggerKind !== 'pluginEvent') {
            throw new Error('Expected plugin-event cause');
        }
        const occurrenceKey = deriveAutomationOccurrenceKeyV1({
            triggerId: detail.cause.triggerId, evidence: { ...evidence, occurrenceId: 'different-occurrence' },
        });
        await expect(inspectAutomationRunDetailPrivateContent({
            ...input, material: ACCOUNT_MATERIAL,
            detail: { ...detail, cause: { ...detail.cause, occurrenceKey } },
        })).resolves.toMatchObject({ event: { kind: 'invalid', reason: 'contentInvalid' } });
    });

    it('says that a rented computer\'s event is not for this device, with and without the Account key', async () => {
        const run = createDetail({ recipe: createPlainRecipe() });
        const detail = {
            ...run,
            workflowRun: { recipeKind: 'workflow-v2' as const, workflowRunId: 'run-1' },
            executionInputEnvelope: null,
            triggerEvidenceEnvelope: JSON.stringify({
                t: 'encrypted', c: JSON.stringify({ ciphertext: 'c2VhbGVk', keyId: 'service-key' }),
            }),
        };
        const expected = { event: { kind: 'unavailable', reason: 'heldByPrivateService' } };
        const input = { detail, accountCurrentness: ACCOUNT_CURRENTNESS_E2EE };
        await expect(inspectAutomationRunDetailPrivateContent(input)).resolves.toMatchObject(expected);
        await expect(inspectAutomationRunDetailPrivateContent({ ...input, material: ACCOUNT_MATERIAL })).resolves.toMatchObject(expected);
    });

    it('opens a retained Workflow Conversation start apart from Events and refuses a different occurrence', async () => {
        const pullRequest = { triggerKind: 'prComment', pullRequest: { repository: 'acme/widgets', number: 7 } };
        const plain = await inspectAutomationRunDetailPrivateContent({
            detail: createConversationDetail({ triggerEvidenceEnvelope: createCanonicalJsonSigningInput({ t: 'plain', v: CONVERSATION_EVIDENCE }) }),
            accountCurrentness: ACCOUNT_CURRENTNESS_PLAIN,
        });
        expect(plain).toMatchObject({ conversation: { kind: 'available', evidence: CONVERSATION_EVIDENCE }, recipe: { kind: 'absent' } });
        // Event readers (payload, diagnostics) never receive a Conversation start.
        expect(plain).not.toHaveProperty('event');
        expect(readAutomationRunDetailConversationTrigger(plain)).toMatchObject(pullRequest);

        const sealed = JSON.stringify({ t: 'encrypted', c: sealAccountScopedBlobCiphertext({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            kind: 'automation_trigger_evidence', material: ACCOUNT_MATERIAL, payload: CONVERSATION_EVIDENCE,
            randomBytes: (length) => new Uint8Array(length).fill(1),
        }) });
        const input = { detail: createConversationDetail({ triggerEvidenceEnvelope: sealed }), accountCurrentness: ACCOUNT_CURRENTNESS_E2EE };
        const locked = await inspectAutomationRunDetailPrivateContent(input);
        expect(locked).toMatchObject({ conversation: { kind: 'unavailable', reason: 'materialUnavailable' } });
        expect(readAutomationRunDetailConversationTrigger(locked)).toBeNull();
        const opened = await inspectAutomationRunDetailPrivateContent({ ...input, material: ACCOUNT_MATERIAL });
        expect(readAutomationRunDetailConversationTrigger(opened)).toMatchObject(pullRequest);

        const refused = await inspectAutomationRunDetailPrivateContent({ ...input, material: ACCOUNT_MATERIAL,
            detail: createConversationDetail({ triggerEvidenceEnvelope: sealed,
                occurrenceKey: deriveAutomationOccurrenceKeyV1({ ...CONVERSATION_EVIDENCE, occurrenceId: 'github:comment:2' }) }) });
        expect(refused).toMatchObject({ conversation: { kind: 'invalid', reason: 'contentInvalid' } });
        expect(readAutomationRunDetailConversationTrigger(refused)).toBeNull();
    });

    it('reads the same Conversation start from an admitted recipe', async () => {
        const triggerEvidence = { t: 'plain' as const, v: { ...CONVERSATION_EVIDENCE, observationReceivedAt: 1_700_000_000_100 } };
        const serialized = serializeAutomationRunExecutionRecipeV1({ ...createPlainRecipe(), triggerEvidence });
        if (serialized.kind !== 'available') throw new Error('Expected the Conversation recipe to serialize');
        const inspection = await inspectAutomationRunDetailPrivateContent({
            detail: createConversationDetail({ executionInputEnvelope: serialized.serialized,
                triggerEvidenceEnvelope: createCanonicalJsonSigningInput(triggerEvidence) }),
            accountCurrentness: ACCOUNT_CURRENTNESS_PLAIN,
        });
        expect(inspection.recipe).toMatchObject({ kind: 'available' });
        expect(readAutomationRunDetailConversationTrigger(inspection))
            .toMatchObject({ triggerKind: 'prComment', pullRequest: { repository: 'acme/widgets', number: 7 } });
    });

    it('opens the admitted plain recipe, evidence, and result without retaining transport envelopes', async () => {
        const detail = createDetail({
            recipe: createPlainRecipe(),
            resultEnvelope: createPlainResultEnvelope(),
        });
        const parsedRecipe = parseAutomationRunExecutionRecipeV1(detail.executionInputEnvelope);
        expect(parsedRecipe).toMatchObject({ kind: 'available' });
        if (parsedRecipe.kind !== 'available') throw new Error('Expected a strict recipe');
        expect(detail.triggerEvidenceEnvelope).toBe(
            createCanonicalJsonSigningInput(parsedRecipe.recipe.triggerEvidence),
        );
        const triggerEvidence = parsedRecipe.recipe.triggerEvidence;
        expect(triggerEvidence).not.toBeNull();
        if (triggerEvidence?.t !== 'plain') throw new Error('Expected plain trigger evidence');
        const parsedTriggerEvidence = AutomationRunTriggerEvidenceV1Schema.safeParse(triggerEvidence.v);
        expect(parsedTriggerEvidence.success).toBe(true);
        if (!parsedTriggerEvidence.success || parsedTriggerEvidence.data.kind !== 'pluginEvent') {
            throw new Error('Expected strict plugin-event trigger evidence');
        }
        const cause = detail.cause;
        expect(cause).toMatchObject({ kind: 'trigger', triggerKind: 'pluginEvent' });
        if (cause.kind !== 'trigger' || cause.triggerKind !== 'pluginEvent') {
            throw new Error('Expected plugin-event cause');
        }
        expect(deriveAutomationOccurrenceKeyV1({
            triggerId: cause.triggerId,
            evidence: {
                v: parsedTriggerEvidence.data.v,
                kind: parsedTriggerEvidence.data.kind,
                eventRef: parsedTriggerEvidence.data.eventRef,
                sourceSelectorId: parsedTriggerEvidence.data.sourceSelectorId,
                occurrenceId: parsedTriggerEvidence.data.occurrenceId,
                occurredAt: parsedTriggerEvidence.data.occurredAt,
                payload: parsedTriggerEvidence.data.payload,
            },
        })).toBe(cause.occurrenceKey);
        expect(materializeAutomationRunPromptV1({
            template: parsedRecipe.recipe.template.t === 'plain'
                ? parsedRecipe.recipe.template.v
                : null,
            triggerEvidence: parsedTriggerEvidence.data,
        })).toMatchObject({ kind: 'available' });
        expect(materializeAutomationRunExecutionRecipeV1({
            recipe: parsedRecipe.recipe,
            cause: detail.cause,
            accountCurrentness: {
                mode: ACCOUNT_CURRENTNESS_PLAIN.mode,
                version: ACCOUNT_CURRENTNESS_PLAIN.version,
                contentKeyFingerprint: ACCOUNT_CURRENTNESS_PLAIN.contentKeyFingerprint,
            },
            runId: detail.id,
        })).toMatchObject({ kind: 'available' });
        const inspection = await inspectAutomationRunDetailPrivateContent({
            detail,
            accountCurrentness: ACCOUNT_CURRENTNESS_PLAIN,
        });

        expect(inspection).toMatchObject({
            recipe: {
                kind: 'available',
                templateVersion: 4,
                evidence: {
                    kind: 'pluginEvent',
                    sourceInstanceId: 'repository-acme-example',
                    filter: { result: 'matched' },
                },
                target: {
                    kind: 'existingSession',
                    sessionId: 'session-1',
                    prompt: expect.stringContaining('<automation_input v="1">'),
                },
            },
            result: {
                kind: 'available',
                result: { kind: 'text', text: 'The issue was reviewed.' },
            },
        });
        expect(JSON.stringify(inspection)).not.toContain('"t":"plain"');
    });

    it('opens E2EE recipe/evidence/result only with the supplied canonical Account material', async () => {
        const plainRecipe = createPlainRecipe();
        const encryptedRecipe = {
            ...plainRecipe,
            template: {
                t: 'encrypted' as const,
                c: sealAccountScopedBlobCiphertext({
                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                    kind: 'automation_template_payload',
                    material: ACCOUNT_MATERIAL,
                    payload: plainRecipe.template.v,
                    randomBytes: (length) => new Uint8Array(length).fill(1),
                }),
            },
            triggerEvidence: {
                t: 'encrypted' as const,
                c: sealAccountScopedBlobCiphertext({
                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                    kind: 'automation_trigger_evidence',
                    material: ACCOUNT_MATERIAL,
                    payload: EVENT_EVIDENCE,
                    randomBytes: (length) => new Uint8Array(length).fill(2),
                }),
            },
        };
        const resultEnvelope = JSON.stringify(sealAutomationRunResultStoredEnvelopeV1({
            mode: 'e2ee',
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: ACCOUNT_MATERIAL,
            randomBytes: (length) => new Uint8Array(length).fill(3),
            correspondence: {
                accountId: 'account-1',
                automationId: 'automation-1',
                runId: 'run-1',
            },
            result: { v: 1, kind: 'text', text: 'Encrypted result.' },
        }));
        const readPredecessorHistory = vi.fn(async () => null);
        const inspection = await inspectAutomationRunDetailPrivateContent({
            detail: createDetail({
                recipe: encryptedRecipe,
                resultEnvelope,
            }),
            accountCurrentness: ACCOUNT_CURRENTNESS_E2EE,
            material: ACCOUNT_MATERIAL,
            readPredecessorHistory,
        });

        expect(inspection).toMatchObject({
            recipe: {
                kind: 'available',
                evidence: { payload: { issue: { number: 42 } } },
            },
            result: {
                kind: 'available',
                result: { text: 'Encrypted result.' },
            },
        });
        expect(readPredecessorHistory).not.toHaveBeenCalled();
        expect(JSON.stringify(inspection)).not.toContain('automation_template_payload');
    });

    it('opens retained Run detail with one selected history lease across both predecessor formats', async () => {
        const selected = {
            legacyContentKey: new Uint8Array(32).fill(11),
            predecessorContentRoots: [new Uint8Array(32).fill(12)],
        };
        const currentRoot = new Uint8Array(32).fill(13);
        const randomBytes = (length: number) => new Uint8Array(length).fill(19);
        const legacyCrypto = {
            material: { type: 'dataKey' as const, machineKey: selected.legacyContentKey },
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            randomBytes,
        };
        const previousRootCrypto = {
            material: { type: 'contentRoot' as const, contentRoot: selected.predecessorContentRoots[0] },
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 4 }),
            randomBytes,
        };
        const plainRecipe = createPlainRecipe();
        const correspondence = { automationId: 'automation-1', runId: 'run-1' };
        const result = { v: 1, kind: 'text', text: 'Retained Run result.' } as const;
        const failure = 'Retained Run failure detail.';
        const detail = createDetail({
            recipe: {
                ...plainRecipe,
                template: { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
                    ...legacyCrypto, kind: 'automation_template_payload', payload: plainRecipe.template.v,
                }) },
                triggerEvidence: { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
                    ...previousRootCrypto, kind: 'automation_trigger_evidence', payload: EVENT_EVIDENCE,
                }) },
            },
            resultEnvelope: JSON.stringify(sealAutomationRunResultStoredEnvelopeV1({
                ...previousRootCrypto, mode: 'e2ee', correspondence: { ...correspondence, accountId: 'account-1' }, result,
            })),
            errorDetailEnvelope: JSON.stringify(sealAutomationRunFailureDetailStoredEnvelopeV1({
                ...legacyCrypto, mode: 'e2ee', correspondence, detail: failure,
            })),
        });
        const readPredecessorHistory = vi.fn(async () => selected);
        const input = {
            detail,
            accountCurrentness: { ...ACCOUNT_CURRENTNESS_E2EE, accountScopedWriteV2At: 4, rotatedContentKeyFingerprint: 'rotated-content-key' },
            material: { type: 'contentRoot' as const, contentRoot: currentRoot },
            readPredecessorHistory,
        };
        await expect(inspectAutomationRunDetailPrivateContent(input)).resolves.toMatchObject({
            recipe: { kind: 'available', evidence: EVENT_EVIDENCE },
            result: { kind: 'available', result },
            failureDetail: { kind: 'available', correspondence, detail: failure },
        });
        expect(readPredecessorHistory).toHaveBeenCalledTimes(1);
        expect(selected.legacyContentKey).toEqual(new Uint8Array(32));
        expect(selected.predecessorContentRoots[0]).toEqual(new Uint8Array(32));
        expect(currentRoot).toEqual(new Uint8Array(32).fill(13));
    });

    it('keeps E2EE private content unavailable instead of treating it as absent when material is unavailable', async () => {
        const plainRecipe = createPlainRecipe();
        const encryptedRecipe = {
            ...plainRecipe,
            template: {
                t: 'encrypted' as const,
                c: sealAccountScopedBlobCiphertext({
                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                    kind: 'automation_template_payload',
                    material: ACCOUNT_MATERIAL,
                    payload: plainRecipe.template.v,
                    randomBytes: (length) => new Uint8Array(length).fill(4),
                }),
            },
            triggerEvidence: {
                t: 'encrypted' as const,
                c: sealAccountScopedBlobCiphertext({
                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                    kind: 'automation_trigger_evidence',
                    material: ACCOUNT_MATERIAL,
                    payload: EVENT_EVIDENCE,
                    randomBytes: (length) => new Uint8Array(length).fill(5),
                }),
            },
        };
        const inspection = await inspectAutomationRunDetailPrivateContent({
            detail: createDetail({ recipe: encryptedRecipe }),
            accountCurrentness: ACCOUNT_CURRENTNESS_E2EE,
        });

        expect(inspection).toEqual({
            recipe: { kind: 'unavailable', reason: 'materialUnavailable' },
            result: { kind: 'absent' },
            failureDetail: { kind: 'absent' },
        });
    });

    it('admits E2EE material only when the credential-derived key matches Account currentness', async () => {
        const credentials = {
            token: 'token-1',
            secret: encodeBase64(ACCOUNT_MATERIAL.secret, 'base64url'),
        };
        const contentKeyFingerprint =
            convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
                createAccountScopedCryptoMaterialSnapshotV1({
                    accountEncryptionMode: 'e2ee',
                    material: ACCOUNT_MATERIAL,
                }).contentPublicKeyFingerprint,
            );

        const open = (fingerprint: string) => resolveAccountScopedStorageContext(credentials, {
            encryption: null, usage: 'identity', readIdentity: async () => ({
                ...ACCOUNT_CURRENTNESS_E2EE,
                contentKeyFingerprint: fingerprint,
            }),
        });
        await expect(open(contentKeyFingerprint)).resolves.toMatchObject({ mode: 'e2ee', material: ACCOUNT_MATERIAL });
        await expect(open('other-current-content-key')).rejects.toMatchObject({ reason: 'encryption-material-unavailable' });
    });

    it('distinguishes a mode mismatch and invalid retained content from an absent result', async () => {
        const plainRecipe = createPlainRecipe();
        const modeMismatchedRecipe = {
            ...plainRecipe,
            template: {
                t: 'encrypted' as const,
                c: 'invalid-but-mode-tagged',
            },
            triggerEvidence: {
                t: 'encrypted' as const,
                c: 'invalid-but-mode-tagged-evidence',
            },
        };
        const modeMismatch = await inspectAutomationRunDetailPrivateContent({
            detail: createDetail({ recipe: modeMismatchedRecipe }),
            accountCurrentness: ACCOUNT_CURRENTNESS_PLAIN,
        });
        expect(modeMismatch).toEqual({
            recipe: { kind: 'invalid', reason: 'modeMismatch' },
            result: { kind: 'absent' },
            failureDetail: { kind: 'absent' },
        });

        const invalidDetail = {
            ...createDetail({ recipe: createPlainRecipe() }),
            executionInputEnvelope: '{"not":"a recipe"}',
            triggerEvidenceEnvelope: null,
        };
        expect((await inspectAutomationRunDetailPrivateContent({
            detail: invalidDetail,
            accountCurrentness: ACCOUNT_CURRENTNESS_PLAIN,
        }))).toEqual({
            recipe: { kind: 'invalid', reason: 'contentInvalid' },
            result: { kind: 'absent' },
            failureDetail: { kind: 'absent' },
        });
    });

    it('opens a Run-bound private failure detail only from the direct detail response', async () => {
        const privateDetail = 'The worker could not start /private/project.';
        const detail = createDetail({
            recipe: createPlainRecipe(),
            errorDetailEnvelope: JSON.stringify({
                t: 'plain',
                v: {
                    v: 1,
                    correspondence: {
                        automationId: 'automation-1',
                        runId: 'run-1',
                    },
                    detail: privateDetail,
                },
            }),
        });
        const failedDetail = {
            ...detail,
            state: 'failed' as const,
            errorCode: 'worker_crashed',
        };

        const inspection = await inspectAutomationRunDetailPrivateContent({
            detail: failedDetail,
            accountCurrentness: ACCOUNT_CURRENTNESS_PLAIN,
        });

        expect(inspection.failureDetail).toEqual({
            kind: 'available',
            correspondence: {
                automationId: 'automation-1',
                runId: 'run-1',
            },
            detail: privateDetail,
        });
    });

    it('opens an E2EE Run failure detail only with the current Account material', async () => {
        const detail = createDetail({
            recipe: createPlainRecipe(),
            errorDetailEnvelope: JSON.stringify(sealAutomationRunFailureDetailStoredEnvelopeV1({
                mode: 'e2ee',
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: ACCOUNT_MATERIAL,
                randomBytes: (length) => new Uint8Array(length).fill(23),
                correspondence: { automationId: 'automation-1', runId: 'run-1' },
                detail: 'The E2EE worker could not reach /private/project.',
            })),
        });

        expect((await inspectAutomationRunDetailPrivateContent({
            detail,
            accountCurrentness: ACCOUNT_CURRENTNESS_E2EE,
        })).failureDetail).toEqual({
            kind: 'unavailable',
            reason: 'materialUnavailable',
        });
        expect((await inspectAutomationRunDetailPrivateContent({
            detail,
            accountCurrentness: ACCOUNT_CURRENTNESS_E2EE,
            material: ACCOUNT_MATERIAL,
        })).failureDetail).toEqual({
            kind: 'available',
            correspondence: { automationId: 'automation-1', runId: 'run-1' },
            detail: 'The E2EE worker could not reach /private/project.',
        });
    });
});
