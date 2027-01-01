import { projectAutomationTriggerDefinitionStoredPayloadForReadV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { AccountEncryptionMigrationItemReadError } from './accountEncryptionMigrationItemReadError';
import {
    AccountEncryptionMigrateAutomationsDirectiveSchema,
    type AccountEncryptionMigrateAutomationsDirective,
    type AccountEncryptionMigrateAutomationsInventoryResponse,
} from '@happier-dev/protocol/account/encryptionMigrate';
import { AutomationStoredContentEnvelopeV1ReadSchema } from '@happier-dev/protocol/automations/automationStoredContentEnvelopeV1';
import { AutomationOccurrenceEvidenceV1ReadSchema, AutomationOccurrenceKeyV1Schema, type AutomationOccurrenceEvidenceEqualityTagV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { deriveAutomationOccurrenceTriggerEvidenceEqualityTagV1 } from '@happier-dev/protocol/automations/automationEventTriggerEvidence';
import type { VerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { convertWorkflowRunAccountEncryptionV1, type StageWorkflowRunFilmConversionV1 } from '@happier-dev/protocol/workflows/workflowRunAccountEncryptionV1';
import { createAccountScopedBlobHistoryReader, createAccountScopedCryptoMaterialSnapshotV1, sealAccountScopedBlobCiphertext, type AccountScopedContentCryptoMaterial, type AccountScopedCryptoMaterial, type AccountScopedCryptoMaterialSnapshotV1, type AdmittedAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { openAutomationTemplateStoredV1, openAutomationTemplateStoredForMigrationV1,
    readAutomationTemplateStoredEnvelopeV1, readAutomationTemplateStoredPayloadV1 } from '@happier-dev/protocol/automations/automationTemplateStoredV1';
import { HomeViewCheckReachedEvidenceV1Schema, openHomeViewCheckInvestigationV1 } from '@happier-dev/protocol/dataViews/homeViewCheckV1';
import { parseAutomationRunExecutionRecipeV1, parseAutomationStoredDefinitionExecutionRecipeV1, readPublicHomeMonitorEvidenceV1, readPublicHomeMonitorOccurrenceEvidenceV1, readHomeViewCheckRunEvidenceV1 } from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import { AutomationRunExecutionInputV1Schema } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationTriggerDefinitionStoredPayloadV1Schema } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { AutomationStoredWorkflowDefinitionV2Schema } from '@happier-dev/protocol/automations/automationWorkflowRecipeSchemaV2';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { parseAutomationObservationOnlyDefinitionV1, parseAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { parseAutomationRunResultStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationReplyHandoffStoredContent';
import { isRecord } from '@happier-dev/protocol/inputs/inputRecords';
import type { AccountScopedBlobKind } from '@happier-dev/protocol/crypto/accountScopedCipherEnvelope';
import { isAvailableE2eeAutomationAccountEncryptionV1, type AvailableAutomationAccountEncryptionV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import type { AccountEncryptionAutomationTemplatesRecoverResultV1 } from '@happier-dev/protocol/auth/accountSecurity';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { deriveAccountScopedCryptoMaterialSnapshot, resolveAccountScopedCryptoMaterialFromCredentials } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import type { AccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import { decodeAutomationTemplate } from '@/sync/domains/automations/automationTemplateCodec';
import { encodeAutomationTemplateForTransport, resolveAutomationTemplatePayload, tryDecodeAutomationTemplateEnvelope,
    AUTOMATION_TEMPLATE_ENVELOPE_KIND } from '@/sync/domains/automations/automationTemplateTransport';
import { AutomationTemplateEncryptionMaterialUnavailableError } from '@/sync/domains/automations/automationTemplateAvailability';
import { getRandomBytes } from '@/platform/cryptoRandom';
import type { InstalledBrokerJobAuthority } from '@/sync/ops/actions/actionAccountAutomationArming';

type MigrationTemplateSession = Readonly<{ sessionId: string; encryptionMode: 'plain' | 'e2ee' }>;
type MigrationTemplateSessionResolver = (sessionId: string) => Promise<MigrationTemplateSession | null>;

/**
 * Authenticated plain-Account inventory already validates current Run codecs on the server.
 * The explicit Forget listing also identifies retained summaries and trigger envelopes returned unchanged.
 */
export function isAccountEncryptionMigrationAutomationContentPlain(
    inventory: AccountEncryptionMigrateAutomationsInventoryResponse,
): boolean {
    const triggersPlain = inventory.templates.every(row => row.triggerDefinitionEnvelopes.every(trigger => {
        try {
            const envelope = AutomationStoredContentEnvelopeV1ReadSchema.safeParse(JSON.parse(trigger.envelope));
            return envelope.success && envelope.data.t === 'plain';
        } catch { return false; }
    }));
    if (!triggersPlain) return false;
    return inventory.runs.every(run => {
        if (run.summaryCiphertext !== null) return false;
        if (run.triggerDefinitionEnvelope !== undefined) {
            try {
                const definition = AutomationStoredContentEnvelopeV1ReadSchema.parse(JSON.parse(run.triggerDefinitionEnvelope));
                if (definition.t !== 'plain') return false;
            } catch { return false; }
        }
        const result = parseAutomationRunResultStoredEnvelopeV1(run.resultEnvelope);
        return result?.t !== 'legacySummaryCiphertext' && result?.t !== 'encrypted';
    });
}

/** Complete plain-content assessment shared by recovery and the explicit Forget listing. */
export function readAccountEncryptionMigrationPlainAutomationTarget(
    templateCiphertext: string,
): Readonly<{ existingSessionId: string | null }> | null {
    if (parseAutomationObservationOnlyDefinitionV1(templateCiphertext)) return { existingSessionId: null };
    const definition = parseAutomationStoredDefinitionExecutionRecipeV1(templateCiphertext);
    if (definition.kind === 'available') return definition.recipe.template.t === 'plain'
        ? { existingSessionId: definition.recipe.target.kind === 'existingSession' ? definition.recipe.target.sessionId : null }
        : null;
    const workflow = parseAutomationStoredWorkflowDefinitionRecipeV2(templateCiphertext);
    if (workflow.kind === 'available') return workflow.recipe.workflow.t === 'plain' ? { existingSessionId: null } : null;
    const legacy = openAutomationTemplateStoredV1({ accountMode: 'plain', templateCiphertext });
    return legacy.ok ? { existingSessionId: legacy.template.existingSessionId ?? null } : null;
}

/** The existing template transition, also used by schedule-only V4 request callers. */
export async function convertAccountEncryptionMigrationTemplate(params: Readonly<{
    id: string; templateCiphertext: string; toMode: 'plain' | 'e2ee';
    decryptRaw?: (ciphertext: string) => Promise<unknown | null>;
    target?: Readonly<{ material: AccountScopedContentCryptoMaterial; writePolicy: AdmittedAccountWritePolicy }>;
    historicalMaterial?: AccountScopedContentCryptoMaterial;
    resolveSession?: MigrationTemplateSessionResolver;
    onUnreadable?: () => Promise<never>;
    brokerReviewMigration?: Readonly<{ source: AccountScopedStorageContext; plainAuthority: InstalledBrokerJobAuthority }>;
}>): Promise<string> {
    const observationOnly = parseAutomationObservationOnlyDefinitionV1(params.templateCiphertext);
    if (observationOnly) {
        const templateVersion = observationOnly.templateVersion + 1;
        if (observationOnly.brokerDelivery && observationOnly.brokerDeliveryReview !== undefined) {
            const { brokerReviewMigration, target } = params;
            const { brokerDeliveryReview: sourceReview, ...definition } = observationOnly;
            let brokerDeliveryReview: string | null = null;
            if (brokerReviewMigration && (params.toMode === 'plain' || target)) {
                const { resealHostedDataViewBrokerReview } = await import('@/sync/domains/workflows/hostedDataViewDeliveryBroker');
                brokerDeliveryReview = await resealHostedDataViewBrokerReview({
                    brokerDelivery: observationOnly.brokerDelivery,
                    review: sourceReview,
                    ...brokerReviewMigration,
                    target: target ? { mode: 'e2ee', ...target } : { mode: 'plain' },
                }).catch((error: unknown) => {
                    const { plainAuthority } = brokerReviewMigration;
                    plainAuthority.signal?.throwIfAborted();
                    if (!plainAuthority.isCurrent()) throw error;
                    return null;
                });
            }
            return JSON.stringify({ ...definition, templateVersion, ...(brokerDeliveryReview === null ? {} : { brokerDeliveryReview }) });
        }
        if (params.toMode === 'e2ee') {
            const { hostedDataViewAlert: _alert, hostedDataViewDigest: _digest, ...publicObservation } = observationOnly;
            return JSON.stringify({ ...publicObservation, templateVersion });
        }
        return JSON.stringify({ ...observationOnly, templateVersion });
    }
    const envelope = tryDecodeAutomationTemplateEnvelope(params.templateCiphertext);
    if (!envelope) {
        if (params.onUnreadable) return await params.onUnreadable();
        throw new Error(`Invalid automation template envelope (${params.id})`);
    }
    if (params.toMode === 'e2ee' && envelope.kind === AUTOMATION_TEMPLATE_ENVELOPE_KIND) return params.templateCiphertext;
    const historical = params.historicalMaterial ? openAutomationTemplateStoredForMigrationV1({
        templateCiphertext: params.templateCiphertext, material: params.historicalMaterial,
    }) : null;
    const opened = historical?.ok
        ? { kind: 'ready' as const, payload: historical.template }
        : historical && !params.decryptRaw ? { kind: 'locked' as const }
            : await resolveAutomationTemplatePayload({ templateCiphertext: params.templateCiphertext, decryptRaw: params.decryptRaw });
    if (opened.kind === 'locked') throw new AutomationTemplateEncryptionMaterialUnavailableError();
    if (opened.kind !== 'ready') {
        if (params.onUnreadable) return await params.onUnreadable();
        throw new Error(`Invalid automation template envelope (${params.id})`);
    }
    const stored = historical && !historical.ok ? readAutomationTemplateStoredEnvelopeV1(params.templateCiphertext) : null;
    const payload = stored ? readAutomationTemplateStoredPayloadV1(stored, opened.payload) : opened.payload;
    let template = decodeAutomationTemplate(JSON.stringify(payload));
    if (!template) {
        if (params.onUnreadable) return await params.onUnreadable();
        throw new Error(`Invalid automation template payload (${params.id})`);
    }
    if (params.toMode === 'plain' && template.existingSessionId) {
        const session = await params.resolveSession?.(template.existingSessionId);
        if (!session || session.sessionId !== template.existingSessionId) throw new AutomationTemplateEncryptionMaterialUnavailableError();
        // Session mode, not an embedded key or Account mode, owns retained E2EE custody.
        if (session.encryptionMode === 'e2ee') return params.templateCiphertext;
        const { sessionEncryptionKeyBase64: _key, sessionEncryptionVariant: _variant, ...plainTemplate } = template;
        template = { ...plainTemplate, sessionEncryptionMode: 'plain' };
    } else if (params.toMode === 'plain') {
        const { sessionEncryptionKeyBase64: _key, sessionEncryptionVariant: _variant,
            sessionEncryptionMode: _mode, ...plainTemplate } = template;
        template = plainTemplate;
    }
    const target = params.target;
    return encodeAutomationTemplateForTransport({ accountMode: params.toMode, template,
        ...(target ? { encryptRaw: async (payload: unknown) => sealAccountScopedBlobCiphertext({
            writePolicy: target.writePolicy,
            kind: 'automation_template_payload', material: target.material, payload, randomBytes: getRandomBytes,
        }) } : {}),
    });
}

export type AccountEncryptionAutomationRecoveryResult = Readonly<AccountEncryptionAutomationTemplatesRecoverResultV1['templates'][number]>;

/** Same transition converter, with per-template CAS for predecessor data on an already-plain Account. */
export async function recoverAccountEncryptionMigrationAutomations(params: Readonly<{
    templates: readonly Readonly<{ automationId: string; expectedTemplateVersion: number; templateCiphertext: string }>[];
    historicalMaterial?: AccountScopedCryptoMaterial;
    resolveSession: MigrationTemplateSessionResolver;
    commitTemplate: (automationId: string, expectedTemplateVersion: number, templateCiphertext: string) => Promise<void>;
    isCurrent?: () => boolean;
}>): Promise<readonly AccountEncryptionAutomationRecoveryResult[]> {
    const assertCurrent = () => {
        if (params.isCurrent && !params.isCurrent()) throw new Error('Account encryption scope changed');
    };
    const results: AccountEncryptionAutomationRecoveryResult[] = [];
    for (const row of params.templates) {
        assertCurrent();
        if (readAccountEncryptionMigrationPlainAutomationTarget(row.templateCiphertext)) {
            results.push({ automationId: row.automationId, status: 'already_plain' });
            continue;
        }
        let templateCiphertext: string;
        try {
            templateCiphertext = await convertAccountEncryptionMigrationTemplate({ id: row.automationId,
                templateCiphertext: row.templateCiphertext, toMode: 'plain', historicalMaterial: params.historicalMaterial,
                resolveSession: params.resolveSession });
        } catch {
            assertCurrent();
            results.push({ automationId: row.automationId, status: 'locked' });
            continue;
        }
        assertCurrent();
        if (templateCiphertext === row.templateCiphertext) {
            results.push({ automationId: row.automationId, status: 'retained_e2ee' });
            continue;
        }
        try {
            await params.commitTemplate(row.automationId, row.expectedTemplateVersion, templateCiphertext);
        } catch (error) {
            assertCurrent();
            if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'automation_template_version_conflict') throw error;
            results.push({ automationId: row.automationId, status: 'conflict' });
            continue;
        }
        assertCurrent();
        results.push({ automationId: row.automationId, status: 'recovered' });
    }
    return results;
}

/** On an encrypted Account the preview observer takes its Environment from its own private Event definition. */
function addSavedPreviewEnvironment(templateCiphertext: string, triggerPayload: unknown): unknown {
    const definition = parseAutomationStoredWorkflowDefinitionRecipeV2(templateCiphertext);
    if (definition.kind !== 'available' || definition.recipe.workflow.t !== 'plain'
        || definition.recipe.deploymentEnvironment?.previewRole !== 'preview_admission') return triggerPayload;
    const stored = createStoredReadSchema(AutomationStoredWorkflowDefinitionV2Schema).safeParse(definition.recipe.workflow.v);
    const saved = stored.success ? stored.data.deploymentPreview : undefined;
    const trigger = createStoredReadSchema(AutomationTriggerDefinitionStoredPayloadV1Schema).safeParse(triggerPayload);
    if (!saved || !trigger.success || trigger.data.binding.triggerKind !== 'pluginEvent' || !isRecord(trigger.data.definition)) return triggerPayload;
    return { ...trigger.data, definition: { ...trigger.data.definition,
        deploymentPreview: { serverId: saved.serverId, environmentId: saved.environmentId } } };
}

type AutomationMigrationPrerequisites = Readonly<{
    accountId: string; fromMode: 'plain' | 'e2ee'; toMode: 'plain' | 'e2ee';
    sourceStorage: AccountScopedStorageContext; targetCredentials: AuthCredentials | null;
    sourceCredentials?: AuthCredentials; sourceContentKeyFingerprint?: string | null;
    plainBrokerReviewAuthority?: InstalledBrokerJobAuthority;
    targetWritePolicy?: AdmittedAccountWritePolicy;
    targetAccountRecipient?: VerifiedOtherResourceRecipientV1;
    targetRecipientHomeId?: string;
    resolveSession?: MigrationTemplateSessionResolver;
    readAutomationTitle?: (automationId: string) => Promise<string | undefined>;
    stageFilm?: StageWorkflowRunFilmConversionV1;
}>;

type AutomationMigrationRun = AccountEncryptionMigrateAutomationsInventoryResponse['runs'][number];
type AutomationMigrationPatch = Extract<AccountEncryptionMigrateAutomationsDirective, { action: 'migrate' }>;

export async function buildAccountEncryptionMigrationAutomations(
    params: AutomationMigrationPrerequisites & Readonly<{ inventory: AccountEncryptionMigrateAutomationsInventoryResponse }>,
): Promise<AccountEncryptionMigrateAutomationsDirective> {
    if (!params.inventory.templates.length && !params.inventory.runs.length) return { action: 'assert_empty' };
    const converter = createAccountEncryptionMigrationAutomationConverter(params);
    try {
        const templates = await converter.convertTemplates(params.inventory.templates);
        const runs: AutomationMigrationPatch['runs'] = [];
        for (const row of params.inventory.runs) runs.push(await converter.convertRun(row));
        return AccountEncryptionMigrateAutomationsDirectiveSchema.parse({ action: 'migrate', templates, runs });
    } finally {
        converter.dispose();
    }
}

export function createAccountEncryptionMigrationAutomationConverter(params: AutomationMigrationPrerequisites) {
    const sourceMaterial = params.sourceStorage.material;
    const targetCredentials = params.toMode === 'e2ee' ? params.targetCredentials : null;
    const writePolicy = params.targetWritePolicy;
    if (params.toMode === 'e2ee' && (!targetCredentials || !writePolicy)) {
        throw new AutomationTemplateEncryptionMaterialUnavailableError();
    }
    const target = targetCredentials && writePolicy
        ? { material: resolveAccountScopedCryptoMaterialFromCredentials(targetCredentials, true, true), writePolicy }
        : undefined;
    let sourceWorkflowSnapshot: AccountScopedCryptoMaterialSnapshotV1 | undefined;
    let targetWorkflowSnapshot: ReturnType<typeof deriveAccountScopedCryptoMaterialSnapshot> | undefined;
    const history = createAccountScopedBlobHistoryReader(params.sourceStorage.readPredecessorHistory);
    const parseStoredEnvelope = (serialized: string) => AutomationStoredContentEnvelopeV1ReadSchema.parse(JSON.parse(serialized));
    type OnUnreadable = () => Promise<never>;
    const openEnvelope = async (envelope: ReturnType<typeof parseStoredEnvelope>, kind: AccountScopedBlobKind, onUnreadable?: OnUnreadable): Promise<unknown> => {
        const unavailable = () => {
            if (onUnreadable) return onUnreadable();
            throw new Error('automation_stored_content_unavailable');
        };
        if (params.fromMode === 'plain') {
            if (envelope.t !== 'plain') return unavailable();
            return envelope.v;
        }
        if (!sourceMaterial) throw new Error('automation_stored_content_unavailable');
        if (envelope.t !== 'encrypted') return unavailable();
        const opened = await history.open({ kind, material: sourceMaterial, ciphertext: envelope.c });
        if (!opened) return unavailable();
        return opened.value;
    };
    const open = async (serialized: string, kind: AccountScopedBlobKind, onUnreadable?: OnUnreadable): Promise<unknown> => {
        let envelope: ReturnType<typeof parseStoredEnvelope>;
        try {
            envelope = parseStoredEnvelope(serialized);
        } catch (error) {
            if (onUnreadable) return onUnreadable();
            throw error;
        }
        return openEnvelope(envelope, kind, onUnreadable);
    };
    const seal = (payload: unknown, kind: AccountScopedBlobKind): string => JSON.stringify(
        target === undefined ? { t: 'plain', v: payload } : { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
            writePolicy: target.writePolicy,
            kind, material: target.material, payload, randomBytes: getRandomBytes,
        }) },
    );
    const convertWorkflowDefinitionPayload = async (serialized: string, onUnreadable?: OnUnreadable) => {
        let payload = await open(serialized, 'automation_template_payload', onUnreadable);
        if (target === undefined && payload !== null && typeof payload === 'object' && !Array.isArray(payload)) {
            const { fixedEnvironmentOwners: _owners, ...plainPayload } = payload as Record<string, unknown>;
            payload = plainPayload;
        }
        return seal(payload, 'automation_template_payload');
    };
    const onUnreadableRun: OnUnreadable = async () => { throw new AccountEncryptionMigrationItemReadError({ kind: 'workflowRun' }); };
    const convertRunContent = async (serialized: string | null, kind: AccountScopedBlobKind) => {
        if (serialized === null) return null;
        const payload = await open(serialized, kind, onUnreadableRun);
        const readable = kind === 'automation_trigger_definition' ? projectAutomationTriggerDefinitionStoredPayloadForReadV1(payload) : payload;
        return seal(readable, kind);
    };
    /** The Run owner reports every Run it can't open as `content_unavailable`; a failed key or file request stays itself. */
    const convertWorkflowRun: typeof convertWorkflowRunAccountEncryptionV1 = async run => {
        let failedRequest: Readonly<{ error: unknown }> | undefined;
        const keepFailure = <Args extends unknown[], Result>(request: ((...args: Args) => Promise<Result>) | undefined) =>
            request && ((...args: Args) => request(...args).catch((error: unknown) => {
                failedRequest ??= { error };
                throw error;
            }));
        const { sourceEncryption } = run;
        try {
            return await convertWorkflowRunAccountEncryptionV1({ ...run, stageFilm: keepFailure(run.stageFilm),
                sourceEncryption: isAvailableE2eeAutomationAccountEncryptionV1(sourceEncryption)
                    ? { ...sourceEncryption, readPredecessorHistory: keepFailure(sourceEncryption.readPredecessorHistory) } : sourceEncryption });
        } catch (error) {
            if (failedRequest) throw failedRequest.error;
            if (error instanceof Error && 'code' in error && error.code === 'content_unavailable') return await onUnreadableRun();
            throw error;
        }
    };
    const convertCurrentDefinition = async (templateCiphertext: string, expectedTemplateVersion: number, onUnreadable: OnUnreadable): Promise<string | null> => {
        const serializeJson = (value: unknown): string => {
            const serialized = JSON.stringify(value);
            if (serialized === undefined) throw new Error('automation_stored_content_unavailable');
            return serialized;
        };
        const replaceRecipeEnvelope = async (field: 'template' | 'workflow'): Promise<string> => {
            let raw: unknown;
            try {
                raw = JSON.parse(templateCiphertext);
            } catch {
                throw new Error('automation_stored_content_unavailable');
            }
            if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
                throw new Error('automation_stored_content_unavailable');
            }
            const recipe = raw as Record<string, unknown>;
            const envelope = serializeJson(recipe[field]);
            const converted = field === 'workflow' ? await convertWorkflowDefinitionPayload(envelope, onUnreadable)
                : seal(await open(envelope, 'automation_template_payload', onUnreadable), 'automation_template_payload');
            return serializeJson({ ...recipe, templateVersion: expectedTemplateVersion + 1, [field]: JSON.parse(converted) });
        };
        const action = parseAutomationStoredDefinitionExecutionRecipeV1(templateCiphertext);
        if (action.kind === 'available') {
            return replaceRecipeEnvelope('template');
        }
        const workflow = parseAutomationStoredWorkflowDefinitionRecipeV2(templateCiphertext);
        if (workflow.kind === 'available') {
            return replaceRecipeEnvelope('workflow');
        }
        return null;
    };
    // A Session deleted since then opens nothing any more, so its schedule or Run keeps the encrypted message as it is.
    const resolveSession: MigrationTemplateSessionResolver = async sessionId =>
        await params.resolveSession?.(sessionId) ?? { sessionId, encryptionMode: 'e2ee' };
    const convertLegacyTemplate = async (id: string, templateCiphertext: string, onUnreadable: OnUnreadable) => {
        // Only an answered key request settles that the template stays closed.
        let closed = false;
        return await convertAccountEncryptionMigrationTemplate({ id, templateCiphertext, toMode: params.toMode,
            decryptRaw: sourceMaterial && params.sourceStorage.readPredecessorHistory ? async ciphertext => {
                const opened = await history.openPredecessor({ kind: 'automation_template_payload',
                    ciphertext, source: 'trusted_stored_field' });
                closed = opened === null;
                return opened?.value ?? null;
            } : undefined,
            target, historicalMaterial: sourceMaterial ?? undefined, resolveSession, onUnreadable,
            ...(params.plainBrokerReviewAuthority ? { brokerReviewMigration: {
                source: params.sourceStorage, plainAuthority: params.plainBrokerReviewAuthority,
            } } : {}),
        }).catch((error: unknown) => {
            if (closed) return onUnreadable();
            throw error;
        });
    };
    /** A Run keeps the input it started with: a Workflow envelope, an Action recipe, or the template of a 0.2 schedule. */
    const convertExecutionInput = async (runId: string, serialized: string | null): Promise<string | null> => {
        if (serialized === null) return null;
        const raw = JSON.parse(serialized);
        const recipe = parseAutomationRunExecutionRecipeV1(serialized);
        if (recipe.kind === 'available') {
            const { template, triggerEvidence } = recipe.recipe;
            return JSON.stringify({ ...raw,
                template: JSON.parse(seal(await open(JSON.stringify(template), 'automation_template_payload', onUnreadableRun), 'automation_template_payload')),
                triggerEvidence: triggerEvidence === null || readPublicHomeMonitorEvidenceV1(triggerEvidence) ? triggerEvidence
                    : JSON.parse(seal(await open(JSON.stringify(triggerEvidence), 'automation_trigger_evidence', onUnreadableRun), 'automation_trigger_evidence')) });
        }
        const retained = createStoredReadSchema(AutomationRunExecutionInputV1Schema).safeParse(raw);
        if (!retained.success) return await convertWorkflowDefinitionPayload(serialized, onUnreadableRun);
        return JSON.stringify({ ...retained.data,
            templateCiphertext: await convertLegacyTemplate(runId, retained.data.templateCiphertext, onUnreadableRun) });
    };
    const convertTemplates = async (rows: AccountEncryptionMigrateAutomationsInventoryResponse['templates']) => {
        const templates: AutomationMigrationPatch['templates'] = [];
        for (const row of rows) {
            const onUnreadable = async (): Promise<never> => {
                const title = await params.readAutomationTitle?.(row.automationId);
                throw new AccountEncryptionMigrationItemReadError({ kind: 'automation', title });
            };
            const templateCiphertext = await convertCurrentDefinition(row.templateCiphertext, row.expectedTemplateVersion, onUnreadable)
                ?? await convertLegacyTemplate(row.automationId, row.templateCiphertext, onUnreadable);
            const triggers: typeof templates[number]['triggerDefinitionEnvelopes'] = [];
            for (const trigger of row.triggerDefinitionEnvelopes) {
                const payload = await open(trigger.envelope, 'automation_trigger_definition', onUnreadable);
                // A saved private verifier would otherwise be published in clear or lose its ability to renew.
                const readable = target === undefined ? projectAutomationTriggerDefinitionStoredPayloadForReadV1(payload) : payload;
                if (readable === null) return await onUnreadable();
                if (readable !== payload) {
                    const label = isRecord(readable) && isRecord(readable.definition) ? readable.definition.displayLabel : undefined;
                    throw new AccountEncryptionMigrationItemReadError({ kind: 'privateTrigger',
                        title: [await params.readAutomationTitle?.(row.automationId), label].filter(Boolean).join(' · ') || 'MCP' });
                }
                triggers.push({ ...trigger, envelope: seal(params.fromMode === 'plain'
                    ? addSavedPreviewEnvironment(row.templateCiphertext, payload) : payload, 'automation_trigger_definition') });
            }
            templates.push({ automationId: row.automationId, expectedTemplateVersion: row.expectedTemplateVersion,
                templateCiphertext, triggerDefinitionEnvelopes: triggers });
        }
        return templates;
    };
    const convertRun = async (row: AutomationMigrationRun): Promise<AutomationMigrationPatch['runs'][number]> => {
        // No supported legacy-summary opener exists in the canonical content owner.
        if (row.summaryCiphertext !== null) return await onUnreadableRun();
        let workflowTarget: Awaited<ReturnType<typeof convertWorkflowRunAccountEncryptionV1>> | undefined;
        if (row.workflow) {
            const witness = row.workflow.keyCensus.ownerAccountCurrentness;
            if (witness.mode !== params.fromMode) throw new Error('automation_stored_content_unavailable');
            if (sourceMaterial && !sourceWorkflowSnapshot) {
                if (sourceMaterial.type === 'dataKey') {
                    if (!params.sourceCredentials) throw new AutomationTemplateEncryptionMaterialUnavailableError();
                    sourceWorkflowSnapshot = deriveAccountScopedCryptoMaterialSnapshot(params.sourceCredentials, null, true);
                } else {
                    sourceWorkflowSnapshot = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material: sourceMaterial });
                }
            }
            const sourceSnapshot = sourceWorkflowSnapshot;
            const predecessorOnly = sourceMaterial?.type === 'dataKey' && sourceMaterial.predecessorReadOnly;
            const sourceFingerprint = sourceSnapshot?.contentPublicKeyFingerprint && !predecessorOnly
                ? convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(sourceSnapshot.contentPublicKeyFingerprint)
                : params.sourceContentKeyFingerprint;
            if (sourceSnapshot && (!sourceFingerprint || witness.contentKeyFingerprint !== sourceFingerprint)) {
                throw new Error('automation_stored_content_unavailable');
            }
            const sourceEncryption: AvailableAutomationAccountEncryptionV1 = sourceSnapshot
                ? { kind: 'available', witness: { ...witness, mode: 'e2ee', contentKeyFingerprint: witness.contentKeyFingerprint! },
                    material: sourceSnapshot, readPredecessorHistory: params.sourceStorage.readPredecessorHistory }
                : { kind: 'available', witness: { ...witness, mode: 'plain', contentKeyFingerprint: null } };
            // Account activation remains owned by the signed V4 transaction.
            const workflowParams = { accountId: params.accountId, run: row, sourceEncryption,
                homeId: params.targetRecipientHomeId, randomBytes: getRandomBytes, stageFilm: params.stageFilm };
            if (params.targetAccountRecipient) {
                const targetContentRoot = target?.material.contentRoot;
                if (!targetContentRoot) throw new AutomationTemplateEncryptionMaterialUnavailableError();
                workflowTarget = await convertWorkflowRun({ ...workflowParams,
                    targetAccountRecipient: params.targetAccountRecipient, targetContentRoot });
            } else {
                if (targetCredentials) targetWorkflowSnapshot ??= deriveAccountScopedCryptoMaterialSnapshot(targetCredentials, null, true);
                const targetEncryption: AvailableAutomationAccountEncryptionV1 = targetWorkflowSnapshot
                    ? { kind: 'available', witness: { mode: 'e2ee', version: witness.version + 1,
                        contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(targetWorkflowSnapshot.contentPublicKeyFingerprint) },
                        material: targetWorkflowSnapshot }
                    : { kind: 'available', witness: { mode: 'plain', version: witness.version + 1, contentKeyFingerprint: null } };
                workflowTarget = await convertWorkflowRun({ ...workflowParams, targetEncryption });
            }
        }
        let triggerEvidenceEnvelope = row.triggerEvidenceEnvelope;
        let occurrenceEvidenceEqualityTag: AutomationOccurrenceEvidenceEqualityTagV1 | null = null;
        if (triggerEvidenceEnvelope !== null) {
            const envelope = parseStoredEnvelope(triggerEvidenceEnvelope);
            const check = readHomeViewCheckRunEvidenceV1(envelope);
            if (check?.homeViewCheck) {
                const locator = HomeViewCheckReachedEvidenceV1Schema.parse(check.payload);
                const homeId = params.targetRecipientHomeId;
                if (!homeId) return onUnreadableRun();
                const scope = { ...locator, homeId };
                const crossing = params.fromMode === 'plain' && check.homeViewCheck.evidence.t === 'plain'
                    ? check.homeViewCheck.evidence.v : params.fromMode === 'e2ee'
                        ? await openHomeViewCheckInvestigationV1(check.homeViewCheck, scope,
                            (kind, c) => openEnvelope({ t: 'encrypted', c }, kind, onUnreadableRun))
                        : null;
                if (!crossing) return onUnreadableRun();
                const converted = parseStoredEnvelope(seal({ scope: locator, crossing }, 'automation_trigger_evidence'));
                const evidence = converted.t === 'encrypted' ? { ...converted, key: { kind: 'account' } }
                    : { t: 'plain', v: crossing };
                triggerEvidenceEnvelope = JSON.stringify({ t: 'plain', v: { ...check, homeViewCheck: { at: locator.at, evidence } } });
            } else if (!readPublicHomeMonitorOccurrenceEvidenceV1(envelope)) {
                const payload = await openEnvelope(envelope, 'automation_trigger_evidence', onUnreadableRun);
                if (target) {
                    if (!row.automationId || !row.occurrenceKey) throw new Error('automation_occurrence_binding_unavailable');
                    const evidence = AutomationOccurrenceEvidenceV1ReadSchema.parse(payload);
                    const material = target.material;
                    const needsCurrentTag = material.type === 'contentRoot' || (material.type === 'dataKey' && material.predecessorReadOnly);
                    const tagKey = needsCurrentTag
                        ? { material, writeRule: 'current' as const }
                        : { material };
                    const binding = { ...tagKey, accountId: params.accountId, automationId: row.automationId,
                        occurrenceKey: AutomationOccurrenceKeyV1Schema.parse(row.occurrenceKey) };
                    if (evidence.kind === 'conversation') occurrenceEvidenceEqualityTag = deriveAutomationOccurrenceTriggerEvidenceEqualityTagV1({ ...binding, evidence });
                    else {
                        if (!row.triggerId) throw new Error('automation_occurrence_binding_unavailable');
                        occurrenceEvidenceEqualityTag = deriveAutomationOccurrenceTriggerEvidenceEqualityTagV1({ ...binding, triggerId: row.triggerId, evidence });
                    }
                }
                triggerEvidenceEnvelope = seal(payload, 'automation_trigger_evidence');
            }
        }
        return { runId: row.runId, expectedRunRevision: row.expectedRunRevision,
            ...(row.triggerDefinitionEnvelope === undefined ? {}
                : { triggerDefinitionEnvelope: (await convertRunContent(row.triggerDefinitionEnvelope, 'automation_trigger_definition'))! }),
            triggerEvidenceEnvelope, occurrenceEvidenceEqualityTag,
            executionInputEnvelope: await convertExecutionInput(row.runId, row.executionInputEnvelope),
            resultEnvelope: workflowTarget ? workflowTarget.resultEnvelope : await convertRunContent(row.resultEnvelope, 'automation_run_result'),
            replyContextEnvelope: await convertRunContent(row.replyContextEnvelope, 'automation_conversation_reply_context'),
            failureDetailEnvelope: await convertRunContent(row.failureDetailEnvelope, 'automation_run_failure_detail'),
            ...(workflowTarget ? { workflow: workflowTarget.workflow } : {}),
        };
    };
    return { convertRun, convertTemplates, dispose: () => history.dispose() };
}
