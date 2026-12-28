import { useMemo } from 'react';
import { parsePermissionIntentAlias } from '@happier-dev/agents';
import type { JsonValue as StrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { ComposerAttachmentDraftV1Schema } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import { INLINE_REFERENCE_ATTACHMENT_SCHEME_V1, scanInlineReferenceTokensV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import { WORKFLOW_SESSION_AUTHORING_SELECTION_FIELD_IDS } from '@happier-dev/protocol/workflows/workflowV1';

import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { resolveBundledAgentIdFromContributionIdentity } from '@/agents/catalog/catalog';
import type { AgentInputDocumentPreviewReference } from '@/components/sessions/agentInput/components/agentInputDocumentPreviewTypes';
import { resolveComposerReferenceChipLabel } from '@/components/sessions/agentInput/composerReferenceChipLabel';
import {
    formatSessionAuthoringToolList,
    resolveSessionAuthoringFieldTitle,
} from '@/components/sessions/authoring/controls/sessionAuthoringFieldControls';
import { resolveRunNativeModelLabel } from '@/components/sessions/runs/resolveExecutionRunSelectionLabel';
import { resolveReferenceKindLabel } from '@/components/ui/referenceChip/referenceKindLabel';
import { readSyncedSessionAuthoringFields } from '@/sync/domains/input/drafts/sessionAuthoringDraftProjection';
import { getPermissionModeLabel } from '@/sync/domains/permissions/permissionModeOptions';
import type { SessionDraftConflictField } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { getServerProfileById, readServerProfileHomeName, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { useServerScopedMachineRecordSelection } from '@/sync/domains/state/storage';
import { isMachineDisplayHydrating, getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';
import { t } from '@/text';

/** One version of a conflicting draft field, as a person reads it. */
export type SessionDraftConflictReading = Readonly<{
    text: string;
    /** Chips inside `text`, drawn as the composer draws them. */
    references: readonly AgentInputDocumentPreviewReference[];
    /** What stands there is a word about the version (it is empty, or can't be shown), not its content. */
    note?: true;
}>;

const plain = (text: string): SessionDraftConflictReading => ({ text, references: [] });
const empty = (): SessionDraftConflictReading => ({ ...plain(t('sessionDrafts.conflict.empty')), note: true });
const unreadable = (): SessionDraftConflictReading => ({ ...plain(t('sessionDrafts.conflict.unreadable')), note: true });

function readText(text: string): SessionDraftConflictReading {
    return { text, references: scanInlineReferenceTokensV1(text).map((token) => ({
        start: token.start, end: token.end, ref: token.ref,
        label: resolveComposerReferenceChipLabel({ ref: token.ref, token: text.slice(token.start, token.end) }),
    })) };
}

/** Each entry on its own line: its kind, then its name. */
function readList(values: readonly StrictJsonValue[], read: (value: StrictJsonValue) => string | null): SessionDraftConflictReading {
    return plain(values.map((value) => read(value) ?? t('sessionDrafts.conflict.unreadable')).join('\n'));
}

function readMention(value: StrictJsonValue): string | null {
    if (value === null || typeof value !== 'object' || !('ref' in value) || typeof value.ref !== 'string') return null;
    const kind = resolveReferenceKindLabel(value.ref);
    const token = 'tokenText' in value && typeof value.tokenText === 'string' ? value.tokenText : '';
    const label = 'label' in value && typeof value.label === 'string' && value.label.trim() ? value.label : undefined;
    // An attachment's identity is an opaque id: without a name only its kind is said.
    if (!label && scanInlineReferenceTokensV1(token).length === 0
        && value.ref.startsWith(`${INLINE_REFERENCE_ATTACHMENT_SCHEME_V1}:`)) return kind;
    return [kind, resolveComposerReferenceChipLabel({ ref: value.ref, token, label })].filter(Boolean).join(' · ');
}

function readAttachment(value: StrictJsonValue): string | null {
    const parsed = ComposerAttachmentDraftV1Schema.safeParse(value);
    if (!parsed.success) return null;
    const { typeLabel, label } = parsed.data.presentation;
    return [typeLabel, label].filter(Boolean).join(' · ');
}

function readPermissionMode(value: StrictJsonValue): SessionDraftConflictReading {
    const mode = typeof value === 'string' ? parsePermissionIntentAlias(value) : null;
    return mode ? plain(getPermissionModeLabel(mode)) : unreadable();
}

function readAuthoring(authored: ReturnType<typeof readSyncedSessionAuthoringFields>): SessionDraftConflictReading {
    if (authored.permissionMode) return readPermissionMode(authored.permissionMode);
    if (authored.agentTarget) {
        const { identity } = authored.agentTarget;
        return plain(resolveAgentCatalogTitle(resolveBundledAgentIdFromContributionIdentity(identity) ?? identity.localId));
    }
    if (authored.modelSelection) {
        const { agentTargetKey, modelId } = authored.modelSelection.ref;
        return plain(resolveRunNativeModelLabel(agentTargetKey)(modelId) ?? modelId);
    }
    if (authored.allowedTools) return plain(formatSessionAuthoringToolList(authored.allowedTools));
    // Text a person wrote or picked by that very name. Every other string here is an id.
    const written = authored.sessionName ?? authored.directory ?? authored.windowsTerminalWindowName;
    return typeof written === 'string' ? plain(written) : unreadable();
}

export function useSessionDraftConflictValue(
    path: SessionDraftConflictField['path'],
    value: StrictJsonValue | null,
): SessionDraftConflictReading {
    const authored = path.kind === 'authoring' && value !== null
        ? readSyncedSessionAuthoringFields({ [path.fieldId]: value })
        : null;
    const target = authored?.executionTarget?.kind === 'machine' ? authored.executionTarget.target : null;
    const serverId = target?.serverId;
    const machineId = target?.machineId;
    const targets = useMemo(() => serverId && machineId ? [{ serverId, machineId }] : [], [serverId, machineId]);
    const machineLabel = useServerScopedMachineRecordSelection(targets, state => {
        if (!serverId || !machineId) return null;
        const machine = resolveServerScopedMachine(state, serverId, machineId);
        if (!machine || isMachineDisplayHydrating(machine)) return null;
        const scopeId = resolveServerProfileScopeIdForIdentifier(serverId);
        return getMachineDisplayName(machine, state.machineListByServerId[scopeId] ?? []);
    }, true);
    if (serverId && machineId) {
        const profile = getServerProfileById(serverId);
        const home = (profile && readServerProfileHomeName(profile)) || serverId;
        return plain(`${machineLabel ?? machineId} · ${home}`);
    }
    if (value === null || (typeof value === 'string' && value.trim().length === 0)
        || (Array.isArray(value) && value.length === 0)) return empty();
    // A Run composer kept beside the Session's stores the same three fields under its own key.
    const field = path.kind === 'composer' ? path.field
        : path.kind === 'title' ? 'text'
            : path.kind === 'extension' && path.pluginId === 'happier' ? path.fieldId.split(':').at(-1) : undefined;
    if (field === 'nextPromptPermissionModeV1') return readPermissionMode(value);
    if ((field === 'text' || field === 'scmCommitMessageV1') && typeof value === 'string') return readText(value);
    if (field === 'mentions' && Array.isArray(value)) return readList(value, readMention);
    if (field === 'attachments' && Array.isArray(value)) return readList(value, readAttachment);
    if (authored) return readAuthoring(authored);
    return unreadable();
}

/** Shared text kept before the first difference: about two lines of the narrowest version column. */
const SHARED_LEAD_LENGTH = 40;

/** The length a stretch of the text takes on screen, where a chip shows its label and not its token. */
function shownLength(reading: SessionDraftConflictReading, start: number, end: number): number {
    return reading.references.reduce((length, reference) => reference.start >= start && reference.end <= end
        ? length - (reference.end - reference.start) + reference.label.length : length, end - start);
}

function startAt(reading: SessionDraftConflictReading, start: number): SessionDraftConflictReading {
    const lead = '… ';
    const shift = lead.length - start;
    return { text: lead + reading.text.slice(start), references: reading.references.flatMap((reference) => reference.start < start ? []
        : [{ ...reference, start: reference.start + shift, end: reference.end + shift }]) };
}

/**
 * Both versions from the same point, shortly before they first differ. A version shows only its first
 * lines, and two long ones that differ further down would look the same.
 */
export function showSessionDraftConflictDifference(
    mine: SessionDraftConflictReading,
    synced: SessionDraftConflictReading,
): readonly [SessionDraftConflictReading, SessionDraftConflictReading] {
    if (mine.note || synced.note) return [mine, synced];
    const shorter = Math.min(mine.text.length, synced.text.length);
    let difference = 0;
    while (difference < shorter && mine.text[difference] === synced.text[difference]) difference += 1;
    // Go back over whole words, chips and at most one line break.
    let start = difference;
    let breaks = 0;
    for (let at = difference; at > 0;) {
        const chip = mine.references.find((reference) => reference.start < at && reference.end >= at);
        const next = chip ? chip.start : at - 1;
        if (mine.text[next] === '\n' && (breaks += 1) > 1) break;
        if (shownLength(mine, next, difference) > SHARED_LEAD_LENGTH) break;
        at = next;
        if (chip || at === 0 || /\s/u.test(mine.text[at - 1]!)) start = at;
    }
    return start === 0 ? [mine, synced] : [startAt(mine, start), startAt(synced, start)];
}

/** Which part of the draft the two versions differ in; null when that part has no name people know. */
export function readSessionDraftConflictFieldName(path: SessionDraftConflictField['path']): string | null {
    switch (path.kind) {
        case 'composer': return t(`sessionDrafts.conflict.field.${path.field}`);
        case 'authoring': {
            if (path.fieldId === 'executionTarget') return t('common.machine');
            const fieldId = WORKFLOW_SESSION_AUTHORING_SELECTION_FIELD_IDS.find((candidate) => candidate === path.fieldId);
            return fieldId ? resolveSessionAuthoringFieldTitle(fieldId) : null;
        }
        case 'routing': return t(`sessionDrafts.conflict.field.${path.field === 'executionRunDelivery' ? 'executionRunRequestedAction' : path.field}`);
        default: return null;
    }
}
