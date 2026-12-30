import * as React from 'react';
import type { PluginJsonSchemaV2 } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import type { AutomationEventFilterV1 } from '@happier-dev/protocol/automations/automationEventFilterV1';
import { validateAutomationEventFilterAgainstPayloadSchemaV1 } from '@happier-dev/protocol/automations/event';
import { formatPluginEventAutomationFilterValue, readPluginEventAutomationFilterClauses, readPluginEventAutomationFilterDraft,
    type PluginEventAutomationFilterClauseDraft } from './pluginEventAutomationFilterBuilder';
import { buildPluginEventAutomationPayloadBrowser } from './pluginEventAutomationPayloadBrowser';

/** A field without a declared example starts empty, for the person to fill. */
const sampleText = (value: null | boolean | number | string) => value === '' ? '' : formatPluginEventAutomationFilterValue(value);

/** Transient editor state for the one Event filter grammar and payload-schema validator. */
export function useAutomationEventFilterDraft(params: Readonly<{
    payloadSchema: PluginJsonSchemaV2 | null | undefined;
    initialFilter?: AutomationEventFilterV1 | null;
    initialClauses?: readonly PluginEventAutomationFilterClauseDraft[];
    onEdit?: () => void;
    /** A field authored by a host's dedicated control. Existing clauses still validate in the full schema. */
    reservedField?: string;
    selectableFieldPointers?: ReadonlySet<string>;
}>) {
    const [filterClauses, setFilterClauses] = React.useState(() =>
        params.initialClauses ?? readPluginEventAutomationFilterClauses(params.initialFilter ?? null));
    const nextId = React.useRef(0);
    const payloadBrowser = React.useMemo(() => buildPluginEventAutomationPayloadBrowser(params.payloadSchema), [params.payloadSchema]);
    const { reservedField, selectableFieldPointers } = params;
    const selectableFields = React.useMemo(() => reservedField === undefined && !selectableFieldPointers ? payloadBrowser.fields
        : payloadBrowser.fields.filter(field => field.pointer !== reservedField
            && (selectableFieldPointers?.has(field.pointer) ?? true)),
    [reservedField, selectableFieldPointers, payloadBrowser.fields]);
    const filter = React.useMemo(() => {
        const drafted = readPluginEventAutomationFilterDraft(filterClauses,
            pointer => payloadBrowser.fields.find(field => field.pointer === pointer)?.scalarKind);
        if (!drafted.valid) return { value: null, valid: false } as const;
        const validation = validateAutomationEventFilterAgainstPayloadSchemaV1({ filter: drafted.filter, payloadSchema: params.payloadSchema });
        return validation.kind === 'valid' ? { value: drafted.filter, valid: true } as const : { value: null, valid: false } as const;
    }, [filterClauses, params.payloadSchema, payloadBrowser.fields]);
    const update = React.useCallback((apply: (current: readonly PluginEventAutomationFilterClauseDraft[]) => readonly PluginEventAutomationFilterClauseDraft[]) => {
        setFilterClauses(apply);
        params.onEdit?.();
    }, [params.onEdit]);
    const addFilterClause = React.useCallback(() => {
        const first = selectableFields[0];
        if (!first) return;
        const startId = nextId.current++;
        update(current => {
            let index = startId;
            while (current.some(clause => clause.id === `draft-${index}`)) index++;
            return [...current, { id: `draft-${index}`, field: first.pointer, op: first.collection ? 'contains' : 'eq', valueText: sampleText(first.sampleValue) }];
        });
    }, [selectableFields, update]);
    const removeFilterClause = React.useCallback((id: string) => update(current => current.filter(clause => clause.id !== id)), [update]);
    const setFilterClauseField = React.useCallback((id: string, field: string) => {
        const selected = selectableFields.find(candidate => candidate.pointer === field);
        if (!selected) return;
        update(current => current.map(clause => {
            if (clause.id !== id || clause.field === field) return clause;
            if (selected.collection) return { ...clause, field, op: 'contains', valueText: sampleText(selected.sampleValue) };
            if (clause.op === 'contains') return { ...clause, field, op: 'eq', valueText: sampleText(selected.sampleValue) };
            // A yes/no field takes neither another field's words nor its comparison, and leaves none behind.
            if (selected.scalarKind === 'boolean') return { ...clause, field, op: 'eq', valueText: sampleText(selected.sampleValue) };
            if (payloadBrowser.fields.find(candidate => candidate.pointer === clause.field)?.scalarKind === 'boolean') {
                return { ...clause, field, valueText: sampleText(selected.sampleValue) };
            }
            return { ...clause, field };
        }));
    }, [payloadBrowser.fields, selectableFields, update]);
    const setFilterClauseOperator = React.useCallback((id: string, op: PluginEventAutomationFilterClauseDraft['op']) => {
        update(current => current.map(clause => clause.id === id ? { ...clause, op } : clause));
    }, [update]);
    const setFilterClauseValueText = React.useCallback((id: string, valueText: string) => {
        update(current => current.map(clause => clause.id === id ? { ...clause, valueText } : clause));
    }, [update]);
    return { payloadBrowser, selectableFields, filter, filterValid: filter.valid, filterClauses, setFilterClauses, addFilterClause,
        removeFilterClause, setFilterClauseField, setFilterClauseOperator, setFilterClauseValueText };
}
