import { AutomationTriggerDefinitionInputSchema, type AutomationTriggerDefinitionInput } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import type { SyncedSessionAuthoringValueV2 } from '@happier-dev/protocol/sessions/authoring/index';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import {
    createAutomationEditorAutomationId,
} from './automationEditorDraft';

export type NewSessionAutomationTriggerDraft = Readonly<{
    clientId: string;
    definition: AutomationTriggerDefinitionInput;
}>;

export type NewSessionAutomationDraft = Readonly<{
    /** A schedule authored in the composer, independently of Session birth. */
    creationMode?: 'composer';
    /** Stable definition identity retained with the inline draft across save retries. */
    pendingAutomationId?: string | null;
    enabled: boolean;
    name: string;
    description: string;
    triggers: ReadonlyArray<NewSessionAutomationTriggerDraft>;
}>;

export const DEFAULT_NEW_SESSION_AUTOMATION_DRAFT: NewSessionAutomationDraft = {
    pendingAutomationId: null,
    enabled: false,
    name: '',
    description: '',
    triggers: [],
};

export type ExactTurnAutomationRowsReplacement = Readonly<{
    /** Draft with exact-turn rows advanced to the current turns; identity-stable when unchanged. */
    automation: NewSessionAutomationDraft;
    /** True when at least one exact-turn row's source turn moved. */
    changed: boolean;
    /** False when any exact-turn row's source Session has no current active parent turn. */
    canReplace: boolean;
}>;

/**
 * The one exact-turn row replacement for the Session-inline Automation draft.
 * Each exact-turn row adopts the live current parent turn of its own source
 * Session; every other draft field, trigger row, and edit survives untouched.
 * The current-turn reader is injected so this domain owner never depends on
 * the Session UI layer.
 */
export function replaceExactTurnAutomationRowsWithCurrentTurns(params: Readonly<{
    automation: NewSessionAutomationDraft;
    readExactTurn: (sourceSessionId: string) => Readonly<{ sourceTurnId: string }> | null;
}>): ExactTurnAutomationRowsReplacement {
    let canReplace = true;
    let changed = false;
    const triggers = params.automation.triggers.map((trigger) => {
        const definition = trigger.definition;
        if (definition.kind !== 'sessionLifecycle' || definition.policy.kind !== 'currentTurn') return trigger;
        const exact = 'subject' in definition && definition.subject?.kind === 'session'
            ? params.readExactTurn(definition.subject.sessionId) : null;
        if (!exact) {
            canReplace = false;
            return trigger;
        }
        if (exact.sourceTurnId === definition.policy.sourceTurnId) return trigger;
        changed = true;
        return {
            ...trigger,
            definition: {
                ...definition,
                policy: { ...definition.policy, sourceTurnId: exact.sourceTurnId },
            },
        };
    });
    return {
        automation: changed ? { ...params.automation, triggers } : params.automation,
        changed,
        canReplace,
    };
}

/**
 * The synchronized `automation` field for this draft: its enabled schedule, or `null` (the field's clear) once it is
 * off. The draft's entry intent is stored on the device and stays out of the synchronized row.
 */
export function projectSyncedSessionAutomation(draft: NewSessionAutomationDraft) {
    if (!draft.enabled) return null;
    return {
        enabled: true,
        name: draft.name,
        description: draft.description,
        // The released row keeps `enabled` beside the definition, not in it.
        triggers: draft.triggers.map(({ clientId, definition: { enabled, ...definition } }) => ({
            clientId, kind: definition.kind, persisted: null, enabled, definition,
        })),
    };
}

/**
 * The local entry intent distinguishes schedules added in the Composer from older inline Automation drafts.
 * On the authoring device the first row names the Composer-created definition (`replaceTriggers`).
 */
export function readSyncedSessionAutomationDraft(
    value: NonNullable<SyncedSessionAuthoringValueV2['automation']>,
    fromComposer: boolean,
    keptPendingId?: string,
): NewSessionAutomationDraft {
    const draft = sanitizeNewSessionAutomationDraft({
        ...value,
        triggers: value.triggers.map(({ clientId, enabled, definition }) => ({
            clientId, definition: definition && { ...definition, enabled },
        })),
    });
    const first = draft.triggers[0];
    if (!fromComposer || !draft.enabled || !first) return draft;
    return {
        ...draft,
        creationMode: 'composer',
        pendingAutomationId: typeof keptPendingId === 'string' && keptPendingId.trim() ? keptPendingId : first.clientId,
    };
}

function sanitizeTriggerRows(input: unknown): ReadonlyArray<NewSessionAutomationTriggerDraft> {
    if (!Array.isArray(input)) return [];
    const seen = new Set<string>();
    const rows: NewSessionAutomationTriggerDraft[] = [];
    for (const candidate of input) {
        if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) continue;
        const record = candidate as Record<string, unknown>;
        const clientId = typeof record.clientId === 'string' ? record.clientId.trim() : '';
        if (!clientId || seen.has(clientId)) continue;
        const definition = createStoredReadSchema(AutomationTriggerDefinitionInputSchema).safeParse(record.definition);
        if (!definition.success) continue;
        seen.add(clientId);
        rows.push({ clientId, definition: definition.data });
    }
    return rows;
}

export function sanitizeNewSessionAutomationDraft(input: unknown): NewSessionAutomationDraft {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        return DEFAULT_NEW_SESSION_AUTOMATION_DRAFT;
    }

    const record = input as Record<string, unknown>;
    const enabled = record.enabled === true;
    const pendingAutomationId = typeof record.pendingAutomationId === 'string'
        ? record.pendingAutomationId.trim() || null
        : null;
    return {
        ...(record.creationMode === 'composer' ? { creationMode: 'composer' as const } : {}),
        pendingAutomationId: pendingAutomationId ?? (enabled ? createAutomationEditorAutomationId() : null),
        enabled,
        name: typeof record.name === 'string' ? record.name : '',
        description: typeof record.description === 'string' ? record.description : '',
        triggers: sanitizeTriggerRows(record.triggers),
    };
}
