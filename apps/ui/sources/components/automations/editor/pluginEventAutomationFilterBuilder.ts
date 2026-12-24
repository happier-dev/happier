import {
    AutomationEventFilterV1Schema,
    type AutomationEventFilterClauseV1,
    type AutomationEventFilterV1,
    type AutomationJsonScalarV1,
} from '@happier-dev/protocol/automations/automationEventFilterV1';
import type { PluginEventAutomationPayloadScalarKind } from './pluginEventAutomationPayloadBrowser';

/** One transient bounded-control clause; never a persisted Event filter shape. */
export type PluginEventAutomationFilterClauseDraft = Readonly<{
    id: string;
    field: string;
    op: AutomationEventFilterClauseV1['op'];
    /** What the person types: plain words for a text field (commas part several), else the JSON of the value. */
    valueText: string;
}>;

export type PluginEventAutomationFilterDraftRead = Readonly<{
    filter: AutomationEventFilterV1 | null;
    valid: boolean;
}>;

function isJsonScalar(value: unknown): value is AutomationJsonScalarV1 {
    return value === null
        || typeof value === 'string'
        || typeof value === 'boolean'
        || (typeof value === 'number' && Number.isFinite(value));
}

function parseJson(value: string): unknown {
    const normalized = value.trim();
    if (!normalized) return undefined;
    try {
        return JSON.parse(normalized) as unknown;
    } catch {
        return undefined;
    }
}

/** A text field takes the words as typed; quoted text and `null` keep their JSON meaning. */
function readText(text: string): unknown {
    const parsed = parseJson(text);
    return text.trim() && (parsed === undefined || typeof parsed === 'number' || typeof parsed === 'boolean')
        ? text.trim() : parsed;
}

function readValue(draft: PluginEventAutomationFilterClauseDraft, text: boolean): unknown {
    const parsed = parseJson(draft.valueText);
    if (!text) return parsed;
    if (draft.op !== 'in') return readText(draft.valueText);
    return Array.isArray(parsed) ? parsed : draft.valueText.split(',').filter(part => part.trim()).map(readText);
}

/** The shortest text that reads back as the same value: plain words unless only JSON says it exactly. */
export function formatPluginEventAutomationFilterValue(
    value: AutomationJsonScalarV1 | readonly AutomationJsonScalarV1[],
): string {
    return typeof value === 'string' && value && value === value.trim() && !value.startsWith('"') && parseJson(value) === undefined
        ? value : JSON.stringify(value);
}

function readClause(draft: PluginEventAutomationFilterClauseDraft, text: boolean): unknown | null {
    const field = draft.field.trim();
    if (!field) return null;
    const parsed = readValue(draft, text);
    if (draft.op !== 'in') {
        return isJsonScalar(parsed)
            ? { op: draft.op, field, value: parsed }
            : null;
    }
    if (!Array.isArray(parsed) || parsed.length === 0 || !parsed.every(isJsonScalar)) return null;
    return { op: 'in', field, values: parsed };
}

/**
 * Builds only the shared AUTO-17 grammar from bounded controls. It validates
 * syntax/bounds through the Protocol schema; payload-leaf and value semantics
 * remain exclusively with `validateAutomationEventFilterAgainstPayloadSchemaV1`.
 */
export function readPluginEventAutomationFilterDraft(
    drafts: readonly PluginEventAutomationFilterClauseDraft[],
    scalarKindOf?: (field: string) => PluginEventAutomationPayloadScalarKind | undefined,
): PluginEventAutomationFilterDraftRead {
    if (drafts.length === 0) return Object.freeze({ valid: true, filter: null });
    const clauses: unknown[] = [];
    for (const draft of drafts) {
        const clause = readClause(draft, scalarKindOf?.(draft.field.trim()) === 'string');
        if (!clause) return Object.freeze({ valid: false, filter: null });
        clauses.push(clause);
    }
    const parsed = AutomationEventFilterV1Schema.safeParse({ v: 1, all: clauses });
    return parsed.success
        ? Object.freeze({ valid: true, filter: parsed.data })
        : Object.freeze({ valid: false, filter: null });
}

/** Converts an already-stored Protocol filter into its bounded editor controls. */
export function readPluginEventAutomationFilterClauses(
    filter: AutomationEventFilterV1 | null,
): readonly PluginEventAutomationFilterClauseDraft[] {
    if (filter === null) return Object.freeze([]);
    const parsed = AutomationEventFilterV1Schema.safeParse(filter);
    if (!parsed.success) return Object.freeze([]);
    return Object.freeze(parsed.data.all.map((clause, index) => Object.freeze({
        id: `persisted-${index}`,
        field: clause.field,
        op: clause.op,
        valueText: formatPluginEventAutomationFilterValue(clause.op === 'in' ? clause.values : clause.value),
    })));
}
