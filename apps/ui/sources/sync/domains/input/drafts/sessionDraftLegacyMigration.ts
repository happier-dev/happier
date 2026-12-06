import { whenLaunchUsable } from '@/boot/launchCurtain';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { MENTION_KIND_V1, buildMentionRefForKindV1, type MentionRefV1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import type { StrictJsonValue } from '@happier-dev/protocol/drafts/sessionDrafts';
import {
    composerReferencesFromStructuredMentions,
    composerStructuredMentionsFromReferences,
    placePositionlessComposerReferences,
    normalizeComposerDraftReferenceTokens,
} from '@/components/sessions/composer/composerScopeAdapters';

import { randomUUID } from '@/platform/randomUUID';
import {
    clearNewSessionDraft,
    hasRetainedLegacySessionDraftSources,
    loadNewSessionDraft,
    loadSessionDrafts,
    saveSessionDrafts,
    type NewSessionDraft,
} from '@/sync/domains/state/persistence';
import {
    loadRawSessionDraftValues,
    saveRawSessionDraftValues,
    type RawSessionDraftValuesBySessionId,
} from '@/sync/domains/state/sessionDraftValuesPersistence';
import { legacySessionDraftMigrationCompleteKey } from '@/sync/domains/state/sessionLocalStateKeys';
import { getPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import { serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import {
    flushSessionDraft,
    getSessionComposerDraftSnapshot,
    getSessionDraftSnapshot,
    isSessionDraftRemoteAcknowledged,
    listNewSessionDraftProjections,
    writeExistingSessionDraft,
    writeNewSessionDraft,
    writeSessionDraftLocalSupplement,
    type ExistingSessionDraftPatch,
} from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import {
    parseComposerStructuredInputMentionsForText,
    ComposerStructuredInputMentionSchema,
    SESSION_DRAFT_VALUE_SCHEMAS,
    type ComposerStructuredInputMention,
    type ComposerStructuredInputMentionsForText,
} from '@/sync/domains/input/draftValues/sessionDraftValueTypes';
import { buildNewSessionDraftLocalState } from '@/sync/ops/sessionDrafts/newSessionDraftLocalState';

import { projectNewSessionDraftSyncedAuthoringFields } from './sessionAuthoringDraftProjection';
import { importSessionActionDrafts } from './sessionActionDraftImport';

function asStrictJsonValue(value: unknown): StrictJsonValue {
    return value as StrictJsonValue;
}

/** Only the predecessor storage seam places absent ranges. Live draft reads remain exact. */
export function parseLegacySessionDraftMentions(value: unknown, text: string): ComposerStructuredInputMentionsForText {
    if (!Array.isArray(value)) return { mentions: [], fullyDecoded: false };
    const currentEntries: unknown[] = [];
    const legacyMentionsByReference = new Map<string, ComposerStructuredInputMention[]>();
    const legacyReferences: MentionRefV1[] = [];
    const referenceKey = (reference: MentionRefV1) => JSON.stringify([reference.kind, reference.ref, reference.token]);
    let fullyDecoded = true;
    for (const entry of value) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) { fullyDecoded = false; continue; }
        const record: Record<string, unknown> = entry;
        if ('start' in record || 'end' in record) { currentEntries.push(entry); continue; }
        if (typeof record.tokenText !== 'string' || record.tokenText.length === 0) { fullyDecoded = false; continue; }
        let candidate = record;
        if (record.kind === 'session') {
            if (typeof record.sessionId !== 'string' || record.sessionId.length === 0) { fullyDecoded = false; continue; }
            candidate = { ...record, kind: MENTION_KIND_V1.session,
                ref: buildMentionRefForKindV1(MENTION_KIND_V1.session, record.sessionId) };
        }
        const parsed = ComposerStructuredInputMentionSchema.safeParse({ ...candidate, start: 0, end: record.tokenText.length });
        if (!parsed.success) { fullyDecoded = false; continue; }
        const reference = composerReferencesFromStructuredMentions({ text: parsed.data.tokenText, mentions: [parsed.data] })[0];
        if (!reference) { fullyDecoded = false; continue; }
        const key = referenceKey(reference);
        const occurrences = legacyMentionsByReference.get(key) ?? [];
        occurrences.push(parsed.data);
        legacyMentionsByReference.set(key, occurrences);
        legacyReferences.push(reference);
    }
    const current = parseComposerStructuredInputMentionsForText(currentEntries, text);
    const placed = placePositionlessComposerReferences({ text, references: legacyReferences, occupied: current.mentions });
    // Keep each saved leaf's richer catalog fields: the general document adapter
    // groups by identity, but predecessor duplicate occurrences can have distinct context.
    const migrated = placed.flatMap(reference => {
        const existing = legacyMentionsByReference.get(referenceKey(reference))?.shift();
        return existing ? composerStructuredMentionsFromReferences({ references: [reference], existing: [existing] }) : [];
    });
    const mentions = [...current.mentions, ...migrated]
        .sort((left, right) => left.start - right.start || left.end - right.end);
    return { mentions, fullyDecoded: fullyDecoded && current.fullyDecoded && migrated.length === legacyReferences.length };
}

function buildExistingPatch(
    text: string | undefined,
    values: RawSessionDraftValuesBySessionId[string] | undefined,
): Readonly<{ patch: ExistingSessionDraftPatch; fullyProjected: boolean }> {
    const patch: {
        text?: string;
        mentions?: readonly StrictJsonValue[];
        attachments?: readonly StrictJsonValue[];
        routing?: {
            recipient?: StrictJsonValue;
            agentContinuation?: StrictJsonValue;
            executionRunRequestedAction?: StrictJsonValue;
        };
    } = {};
    if (text !== undefined) patch.text = text;
    let fullyProjected = true;
    const routing: NonNullable<typeof patch.routing> = {};
    for (const [fieldId, envelope] of Object.entries(values ?? {})) {
        if (!Object.hasOwn(SESSION_DRAFT_VALUE_SCHEMAS, fieldId)) {
            fullyProjected = false;
            continue;
        }
        const typedFieldId = fieldId as keyof typeof SESSION_DRAFT_VALUE_SCHEMAS;
        if (typedFieldId === 'structuredInput.mentions') {
            if (text === undefined || !Array.isArray(envelope.value)) {
                fullyProjected = false;
                continue;
            }
            const mentions = parseLegacySessionDraftMentions(envelope.value, text);
            const normalized = normalizeComposerDraftReferenceTokens({ text, mentions: mentions.mentions });
            patch.text = normalized.text;
            patch.mentions = normalized.mentions.map(asStrictJsonValue);
            if (!mentions.fullyDecoded) fullyProjected = false;
            continue;
        }
        const parsed = createStoredReadSchema(SESSION_DRAFT_VALUE_SCHEMAS[typedFieldId]).safeParse(envelope.value);
        if (!parsed.success) {
            fullyProjected = false;
            continue;
        }
        if (typedFieldId === 'structuredInput.composerAttachments') {
            patch.attachments = (parsed.data as readonly unknown[]).map(asStrictJsonValue);
        } else if (typedFieldId === 'routing.recipient') {
            routing.recipient = asStrictJsonValue({ mode: 'manual', recipient: parsed.data });
        } else if (typedFieldId === 'routing.agentContinuation') {
            routing.agentContinuation = asStrictJsonValue(parsed.data);
        } else {
            routing.executionRunRequestedAction = asStrictJsonValue(parsed.data);
        }
    }
    if (Object.keys(routing).length > 0) patch.routing = routing;
    return { patch, fullyProjected };
}

function buildNewPatch(draft: NewSessionDraft, scopeServerId: string): Readonly<{
    text: string;
    attachments?: readonly StrictJsonValue[];
    authoring: ReturnType<typeof projectNewSessionDraftSyncedAuthoringFields>;
}> {
    return {
        text: draft.input,
        ...(draft.composerAttachments !== undefined
            ? { attachments: draft.composerAttachments.map(asStrictJsonValue) }
            : {}),
        authoring: projectNewSessionDraftSyncedAuthoringFields({ draft, scopeServerId }),
    };
}

type LegacyDraftMigration = Readonly<{ settlement: Promise<void> }>;
const migrations = new Map<string, { isCurrent: () => boolean; projection: Promise<LegacyDraftMigration> }>();

/** Project drafts locally before admitting their remote outbox and source retirement. */
export function migrateLegacySessionDrafts(scope: ServerAccountScope, isCurrent = () => true): Promise<LegacyDraftMigration> {
    const key = serverAccountScopeKeySuffix(scope);
    const completeKey = legacySessionDraftMigrationCompleteKey(scope);
    if (!isCurrent() || getPersistenceStorage().getString(completeKey) === 'complete') {
        return Promise.resolve({ settlement: Promise.resolve() });
    }
    const incumbent = migrations.get(key);
    if (incumbent?.isCurrent()) return incumbent.projection;
    const release = () => { if (migrations.get(key)?.projection === projection) migrations.delete(key); };
    const projection = projectLegacySessionDrafts(scope, isCurrent).then(result => {
        const settlement = result.settlement.then(() => {
            if (isCurrent() && !hasRetainedLegacySessionDraftSources(scope)) {
                getPersistenceStorage().set(completeKey, 'complete');
            }
        }).finally(release);
        fireAndForget(settlement, { tag: 'SessionDrafts.finishLegacyMigration' });
        return { settlement };
    }, error => { release(); throw error; });
    migrations.set(key, { isCurrent, projection });
    return projection;
}

async function projectLegacySessionDrafts(scope: ServerAccountScope, isCurrent: () => boolean): Promise<LegacyDraftMigration> {
    if (!isCurrent()) return { settlement: Promise.resolve() };
    // Retired action cards use local durable custody only.
    await importSessionActionDrafts(scope);
    if (!isCurrent()) return { settlement: Promise.resolve() };
    const legacyTexts = { ...loadSessionDrafts(scope) };
    const legacyValues = { ...loadRawSessionDraftValues(scope) };
    const sessionIds = new Set([...Object.keys(legacyTexts), ...Object.keys(legacyValues)]);
    const existing = [...sessionIds].map(sessionId => {
        const address = { kind: 'session', sessionId } as const;
        const captured = getSessionDraftSnapshot(scope, address);
        const capturedComposer = getSessionComposerDraftSnapshot(scope, address);
        const alreadyCaptured = captured?.localSupplement.legacyExistingSessionDraftV1 === true;
        const { patch, fullyProjected } = buildExistingPatch(legacyTexts[sessionId], legacyValues[sessionId]);
        if (!alreadyCaptured && Object.keys(patch).length > 0) {
            writeExistingSessionDraft({ scope, sessionId, patch, materializationIntent: 'seeded' });
            writeSessionDraftLocalSupplement({ scope, address, patch: { legacyExistingSessionDraftV1: true } });
        }
        // An older capture may have acknowledged an empty projection after dropping
        // positionless references. Keep its source without overwriting edited documents.
        const capturedMentions = capturedComposer ? parseComposerStructuredInputMentionsForText(
            capturedComposer.composer.mentions?.value ?? [], capturedComposer.composer.text.value,
        ).mentions : [];
        const referencesCaptured = !alreadyCaptured || (patch.mentions ?? []).every(mention => (
            capturedMentions.some(current => pluginJsonValuesEqual(current, mention))
        ));
        return { address, canRetire: fullyProjected && referencesCaptured };
    });

    const legacyNewDraft = loadNewSessionDraft(scope);
    const existingLegacyProjection = legacyNewDraft ? listNewSessionDraftProjections(scope)
        .find(projection => projection.localSupplement.legacyNewSessionDraftV1 === true) : undefined;
    const newAddress = legacyNewDraft ? { kind: 'newSession', draftId: existingLegacyProjection?.draftId ?? randomUUID() } as const : null;
    if (legacyNewDraft && newAddress && !existingLegacyProjection) {
        writeNewSessionDraft({ scope, draftId: newAddress.draftId, patch: buildNewPatch(legacyNewDraft, scope.serverId), materializationIntent: 'seeded' });
        writeSessionDraftLocalSupplement({ scope, address: newAddress, patch: {
            ...(legacyNewDraft.launchUserAttemptId ? { launchUserAttemptId: legacyNewDraft.launchUserAttemptId } : {}),
            newSessionLocalState: buildNewSessionDraftLocalState(legacyNewDraft),
            legacyNewSessionDraftV1: true,
        } });
    }
    if (!existing.length && !newAddress) return { settlement: Promise.resolve() };

    const settlement = whenLaunchUsable().then(async () => {
        let textsChanged = false;
        let valuesChanged = false;
        for (const { address, canRetire } of existing) {
            if (!isCurrent()) return;
            const flushResult = await flushSessionDraft({ scope, address });
            if (!isCurrent()) return;
            const remotelyAcknowledged = isSessionDraftRemoteAcknowledged(scope, address)
                || (flushResult.status === 'clean' && getSessionDraftSnapshot(scope, address) === null);
            if (canRetire && remotelyAcknowledged) {
                if (Object.hasOwn(legacyTexts, address.sessionId)) {
                    delete legacyTexts[address.sessionId];
                    textsChanged = true;
                }
                if (Object.hasOwn(legacyValues, address.sessionId)) {
                    delete legacyValues[address.sessionId];
                    valuesChanged = true;
                }
            }
        }
        if (textsChanged) saveSessionDrafts(legacyTexts, scope);
        if (valuesChanged) saveRawSessionDraftValues(legacyValues, scope);
        if (!newAddress || !isCurrent()) return;
        await flushSessionDraft({ scope, address: newAddress });
        if (isCurrent() && isSessionDraftRemoteAcknowledged(scope, newAddress)) clearNewSessionDraft(scope);
    });
    return { settlement };
}
