import { describe, expect, it } from 'vitest';
import { DatabaseStatementReadSavedQueryInputV1Schema } from '@happier-dev/database-protocol/v1';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1, DatabaseStatementRunInputV1Schema } from '@happier-dev/plugin-sdk/database';
import { defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';
import { normalizePluginActionInputHintsV2 } from '@happier-dev/protocol';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows';
import { createWorkflowLeafBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { parseWorkflowDocumentJsonV1, serializeWorkflowDocumentJsonV1 } from '@happier-dev/protocol/workflows/workflowDocumentV1';
import type { WorkflowActionLeafV1 } from '@happier-dev/protocol/workflows/workflowLeafV1';
import { buildWorkflowEditorDraftFromDefinition, validateWorkflowEditorDraft } from '@/sync/domains/workflows/workflowAuthoring';
import { createWorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { completeWorkflowActionInputs } from './completeWorkflowActionInputs';

const actionId = DATABASE_STATEMENT_RUN_ACTION_ID_V1;
const { jsonSchema } = defineProtocolUnion([DatabaseStatementRunInputV1Schema, DatabaseStatementReadSavedQueryInputV1Schema]);
const hints = normalizePluginActionInputHintsV2(undefined, jsonSchema);
const readHints = (id: string) => id === actionId ? hints : undefined;
const context = {
    source: { kind: 'inline' as const }, inputs: {}, machineId: 'machine', executionTarget: { kind: 'session' as const },
    workspaceTarget: { project: { machineId: 'machine', directory: '/project', checkoutRootPath: '/project' } },
    origin: { kind: 'direct' as const }, authorization: { principal: { kind: 'host' as const } },
};
const start = (definition: unknown, inputs: Record<string, string> = {}) => materializeWorkflowAcceptedSnapshotV1({
    definition, context: { ...context, inputs }, admission: { kind: 'user' },
    effects: { resolveTargetAvailability: async () => true,
        readActionContract: async (id) => id === actionId ? { inputSchema: jsonSchema, outputSchema: {} } : null },
});

const target = { kind: 'literal' as const, value: { kind: 'connection', ownerAccountId: 'owner', connectionId: 'fixture' } };
const directRead = { mode: { kind: 'literal' as const, value: 'read' }, target,
    statement: { kind: 'literal' as const, value: { sql: 'SELECT 97', parameters: [] } } };
const write = { mode: { kind: 'literal' as const, value: 'write' }, target,
    statements: { kind: 'literal' as const, value: [{ sql: 'DELETE FROM fixture', parameters: [] }] } };
const savedRead = { mode: { kind: 'literal' as const, value: 'read' },
    savedQuery: { kind: 'literal' as const, value: { ownerAccountId: 'owner', rowId: 'fixture-query', revision: 1 } },
    parameters: { kind: 'literal' as const, value: [] } };

function visibleBindings(block: WorkflowActionLeafV1, fields: WorkflowActionLeafV1['input']): WorkflowActionLeafV1 {
    const { operation, executionMode } = block.input;
    return { ...block, input: { ...(operation ? { operation } : {}), ...(executionMode ? { executionMode } : {}), ...fields } };
}

describe('Workflow Action input completion', () => {
    it('admits a SQL write selected by a Workflow input regardless of edit order', async () => {
        const chosen = createWorkflowLeafBlock({ kind: 'action', actionId }, new Set());
        if (chosen.kind !== 'action') throw new Error('Expected the chosen Action');
        const draft = { ...createWorkflowEditorDraft({ draftId: 'bound-sql', blocks: [chosen] }),
            inputs: [{ name: 'sqlMode', valueType: 'string' as const, required: true }] };
        const literalFirst = completeWorkflowActionInputs({
            ...draft, blocks: [visibleBindings(chosen, write)],
        }, readHints);
        const literalBlock = literalFirst.blocks[0];
        if (literalBlock?.kind !== 'action') throw new Error('Expected the literal SQL Action');
        const boundWrite = { ...write, mode: { kind: 'input' as const, name: 'sqlMode' } };
        for (const [previous, block] of [[draft, chosen], [literalFirst, literalBlock]] as const) {
            const boundDraft = completeWorkflowActionInputs({
                ...previous, blocks: [visibleBindings(block, boundWrite)],
            }, readHints, previous);
            const saved = validateWorkflowEditorDraft(boundDraft).normalizedDefinition;
            if (!saved) throw new Error('Expected a saved definition');
            const admitted = await start(saved, { sqlMode: 'write' });
            expect(admitted, admitted.ok ? undefined : JSON.stringify(admitted.error)).toMatchObject({
                ok: true, snapshot: { materializedLeaves: [{ actionInput: { mode: 'write', executionMode: 'transaction' } }] },
            });
        }
    });

    it('saves and exports Run SQL from visible bindings through real Run admission, including switches and reopening', async () => {
        const chosen = createWorkflowLeafBlock({ kind: 'action', actionId }, new Set());
        if (chosen.kind !== 'action') throw new Error('Expected the chosen Action');
        let draft = createWorkflowEditorDraft({ draftId: 'sql', blocks: [chosen] });
        draft = completeWorkflowActionInputs(draft, readHints);
        expect(draft.blocks[0]).toMatchObject({ input: { operation: { kind: 'literal', value: 'statement.run' } } });

        for (const fields of [directRead, write, savedRead, directRead]) {
            const previous = draft;
            const block = draft.blocks[0];
            if (block?.kind !== 'action') throw new Error('Expected a SQL Action');
            draft = completeWorkflowActionInputs({ ...draft, blocks: [visibleBindings(block, fields)] }, readHints, previous);
            const saved = validateWorkflowEditorDraft(draft).normalizedDefinition;
            if (!saved) throw new Error('Expected a saved definition');
            const exported = parseWorkflowDocumentJsonV1(serializeWorkflowDocumentJsonV1({ kind: 'happier.workflow', version: 1, definition: saved })).definition;
            const admitted = await start(exported);
            if (!admitted.ok) throw new Error(JSON.stringify(admitted.error));
            const input = admitted.snapshot.materializedLeaves[0]?.actionInput;
            expect(input?.operation).toBe('statement.run');
            if (fields === write) expect(input?.executionMode).toBe('transaction');
            else expect(input).not.toHaveProperty('executionMode');
        }

        const legacy = { version: 1 as const, inputs: [], defaults: {}, blocks: [{ ...chosen, input: directRead }] };
        expect(await start(legacy)).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
        const reopened = buildWorkflowEditorDraftFromDefinition({ draftId: 'reopened', name: 'SQL', definition: legacy });
        const repaired = completeWorkflowActionInputs(reopened, readHints);
        expect(await start(validateWorkflowEditorDraft(repaired).normalizedDefinition)).toMatchObject({ ok: true });
    });
});
