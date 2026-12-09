import type { AutomationDefinitionPatchRequest } from '@happier-dev/protocol/automations/automationApiV3';
import { projectAutomationSessionLifecycleStructuralTrigger } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { openAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { storageSql } from '@/storage/storageSql';
import type { Prisma } from '@prisma/client';
import type { AutomationListItem } from './automationTypes';
import { reconstructAutomationSessionLifecycleLegacySelection } from './automationSessionLifecycleConfigurationCodec';
import { AutomationValidationError } from './automationValidation';
import { AutomationStoredContentReadError, validateAutomationTriggerDefinitionEnvelopeOuterForMode } from './automationStoredContentRead';

export const legacyAutomationSessionSelectionWhere = {
    kind: 'sessionLifecycle', deletedAt: null, definitionEnvelope: null,
} as const satisfies Prisma.AutomationTriggerWhereInput;

export const legacyAutomationSessionSelectionSelect = {
    id: true, revision: true, sessionLifecycleEventsJson: true, sessionLifecyclePolicyKind: true,
    sessionLifecycleMatchCount: true, remainingOccurrences: true, sourceSessionId: true, sourceTurnId: true,
} as const satisfies Prisma.AutomationTriggerSelect;

/** Reconstruct only the old stored selection, never an ordinary reader fallback. */
export function readLegacyAutomationSessionSelection(
    trigger: Parameters<typeof reconstructAutomationSessionLifecycleLegacySelection>[0], serverId: string,
) {
    try {
        return reconstructAutomationSessionLifecycleLegacySelection(trigger, serverId);
    } catch {
        throw new AutomationStoredContentReadError('contentInvalid');
    }
}

/** One-time retained 0.3 format rewrite; registration and runtime state stay intact. */
export async function migrateLegacyAutomationSessionSelectionsTx(tx: Tx, params: Readonly<{
    automation: AutomationListItem;
    migrations: NonNullable<AutomationDefinitionPatchRequest['sessionLifecycleMigrations']>;
    serverId: string;
    mode: 'plain' | 'e2ee';
}>): Promise<AutomationListItem> {
    const legacy = params.automation.triggers.filter(trigger => trigger.kind === 'sessionLifecycle'
        && trigger.definitionEnvelope === null && trigger.deletedAt === null);
    const submitted = new Map(params.migrations.map(item => [item.triggerId, item]));
    if (legacy.length === 0 || submitted.size !== params.migrations.length || submitted.size !== legacy.length) {
        throw new AutomationValidationError('Session selection repair requires the complete retained registration set');
    }
    const migrated = new Map<string, { definitionEnvelope: string; subjectKind: string | null; subjectKey: string | null; sourceSessionId: string | null }>();
    const updates: Array<{
        id: string;
        expectedRevision: number;
        definitionEnvelope: string;
        subjectKind: string | null;
        subjectKey: string | null;
        sourceSessionId: string | null;
        updatedAt: Date;
    }> = [];
    for (const trigger of legacy) {
        const migration = submitted.get(trigger.id);
        if (!migration || migration.expectedRevision !== trigger.revision) {
            throw new AutomationValidationError('Session selection repair revision no longer matches');
        }
        const definition = { kind: 'sessionLifecycle' as const,
            ...readLegacyAutomationSessionSelection(trigger, params.serverId) };
        const structural = projectAutomationSessionLifecycleStructuralTrigger(definition);
        const binding = { v: 1 as const, automationId: params.automation.id, triggerId: trigger.id,
            triggerRevision: trigger.revision, triggerKind: 'sessionLifecycle' as const };
        const raw = JSON.stringify(migration.triggerDefinitionEnvelope);
        const outer = validateAutomationTriggerDefinitionEnvelopeOuterForMode({ raw, mode: params.mode, binding });
        if (outer.kind !== 'available') {
            throw new AutomationStoredContentReadError(outer.kind === 'modeMismatch' ? 'modeMismatch' : 'contentInvalid');
        }
        if (params.mode === 'plain') {
            const opened = openAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain', binding,
                envelope: migration.triggerDefinitionEnvelope });
            if (opened.kind !== 'available' || !pluginJsonValuesEqual(opened.definition, definition)) {
                throw new AutomationValidationError('Session selection repair must preserve the retained selection');
            }
        }
        const projection = { definitionEnvelope: raw, subjectKind: structural.subjectKind ?? null,
            subjectKey: structural.subjectKey ?? null, sourceSessionId: structural.sourceSessionId ?? null };
        updates.push({ id: trigger.id, expectedRevision: migration.expectedRevision, ...projection, updatedAt: trigger.updatedAt });
        migrated.set(trigger.id, projection);
    }
    const { sql, identifier } = storageSql();
    const idCol = identifier('id');
    const revisionCol = identifier('revision');
    const defEnvCol = identifier('definitionEnvelope');
    const subjectKindCol = identifier('subjectKind');
    const subjectKeyCol = identifier('subjectKey');
    const sourceSessionIdCol = identifier('sourceSessionId');
    const updatedAtCol = identifier('updatedAt');
    for (const chunk of portableQueryChunks({ values: updates, bindingsPerValue: 12, fixedBindings: 3 })) {
        const defEnvCases = sql.join(chunk.map(entry => sql.sql`WHEN ${entry.id} THEN ${entry.definitionEnvelope}`), ' ');
        const subjectKindCases = sql.join(chunk.map(entry => sql.sql`WHEN ${entry.id} THEN ${entry.subjectKind}`), ' ');
        const subjectKeyCases = sql.join(chunk.map(entry => sql.sql`WHEN ${entry.id} THEN ${entry.subjectKey}`), ' ');
        const sourceSessionIdCases = sql.join(chunk.map(entry => sql.sql`WHEN ${entry.id} THEN ${entry.sourceSessionId}`), ' ');
        const updatedAtCases = sql.join(chunk.map(entry => sql.sql`WHEN ${entry.id} THEN ${entry.updatedAt}`), ' ');
        const predicates = sql.join(chunk.map(entry => sql.sql`(${idCol} = ${entry.id} AND ${revisionCol} = ${entry.expectedRevision})`), ' OR ');
        const updated = await tx.$executeRaw(sql.sql`
            UPDATE ${identifier('AutomationTrigger')}
            SET ${defEnvCol} = CASE ${idCol} ${defEnvCases} ELSE ${defEnvCol} END,
                ${subjectKindCol} = CASE ${idCol} ${subjectKindCases} ELSE ${subjectKindCol} END,
                ${subjectKeyCol} = CASE ${idCol} ${subjectKeyCases} ELSE ${subjectKeyCol} END,
                ${sourceSessionIdCol} = CASE ${idCol} ${sourceSessionIdCases} ELSE ${sourceSessionIdCol} END,
                ${updatedAtCol} = CASE ${idCol} ${updatedAtCases} ELSE ${updatedAtCol} END
            WHERE ${identifier('automationId')} = ${params.automation.id}
                AND ${identifier('kind')} = 'sessionLifecycle'
                AND ${identifier('deletedAt')} IS NULL
                AND ${defEnvCol} IS NULL
                AND (${predicates})
                AND EXISTS (
                    SELECT 1 FROM ${identifier('Automation')}
                    WHERE ${identifier('Automation')}.${idCol} = ${identifier('AutomationTrigger')}.${identifier('automationId')}
                        AND ${identifier('Automation')}.${identifier('accountId')} = ${params.automation.accountId}
                        AND ${identifier('Automation')}.${identifier('templateVersion')} = ${params.automation.templateVersion}
                )
        `);
        if (updated !== chunk.length) throw new AutomationValidationError('Session selection repair revision no longer matches');
    }
    return { ...params.automation, triggers: params.automation.triggers.map(trigger => ({ ...trigger, ...migrated.get(trigger.id) })) };
}
