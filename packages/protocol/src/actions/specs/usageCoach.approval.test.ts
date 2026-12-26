import { describe, expect, it } from 'vitest';
import { describeApprovalActionFields, type ApprovalActionFieldRow } from '../actionApprovalPresentation.js';
import { settleApprovalRequestActionArgs } from '../../approvals/approvalRequestTransition.js';
import { normalizeUsageQuery } from '../../inputs/usageQuery.js';
import { getActionSpec } from '../actionSpecs.js';
import { resolveActionApprovalRouting } from '../actionApprovalPolicy.js';
import { USAGE_COACH_UNDO_ACTION_ID } from '../../usage/usageActionIdsV1.js';

const query = normalizeUsageQuery({ session: 'session', period: { startMs: 100, endMs: 200 } });
const reference = { query, evidenceKey: 'evidence-key' };
const rule = { id: 'rule', target: { t: 'allMachines' as const }, enabled: true, createdAt: 1, updatedAt: 20 };
const mcpUndo = { ...reference, reversal: { kind: 'mcp_binding', appliedRevision: 41,
    owner: { serverId: 'docs-server', rules: [{ ...rule, enabled: false, updatedAt: 30 }], previous: [rule] } } };
const model = (modelId: string) => ({ agentTargetKey: 'agent:claude', providerConnectionId: null, modelId });
const modelUndo = { ...reference, reversal: { kind: 'model', sessionId: 'session', owner: { owner: 'inactive',
    scope: { serverId: 'home', accountId: 'account', sessionId: 'session' }, before: model('opus'), applied: model('haiku'), updatedAt: 5 } } };

/** What a person reads before opening Technical details. */
function readable(rows: readonly ApprovalActionFieldRow[]) {
    return rows.flatMap(row => row.kind !== 'value' ? [row] : row.technical ? [] : [{ title: row.title,
        ...(row.entries ? { entries: row.entries.filter(entry => !entry.technical).map(entry => `${entry.label}: ${entry.value}`) } : { value: row.value }),
        ...(row.reference ? { reference: row.reference } : {}) }]);
}

function describeRequest(actionId: string, actionArgs: unknown, status: 'open' | 'executed') {
    const stored = status === 'open' ? actionArgs : settleApprovalRequestActionArgs({ v: 1, status: 'open', actionId, actionArgs } as never);
    return describeApprovalActionFields({ actionId, actionArgs: stored, status });
}

describe('Coach approval review', () => {
    it('asks the Agent to review restoration of MCP access and restores a model directly by default', () => {
        const actionId = USAGE_COACH_UNDO_ACTION_ID;
        const spec = getActionSpec(actionId);
        const context = { surface: 'agent', authority: 'account_automation' } as const;
        expect(resolveActionApprovalRouting({ actionId, spec, context, input: mcpUndo }).required).toBe(true);
        expect(resolveActionApprovalRouting({ actionId, spec, context, input: modelUndo }).required).toBe(false);
    });
    it.each(['open', 'executed'] as const)('names the server and the rules an %s MCP Undo restores', status => {
        const described = describeRequest('usage.coach.undo', mcpUndo, status);
        expect(described.unrepresentable).toBeNull();
        expect(readable(described.rows)).toEqual([
            { title: 'MCP server', value: 'docs-server', reference: { kind: 'mcpServer', id: 'docs-server' } },
            { title: 'Restores', entries: ['Where: Everywhere', 'Change: Turn on'] },
        ]);
    });

    it.each(['open', 'executed'] as const)('names the Session and the model an %s model Undo restores', status => {
        const described = describeRequest('usage.coach.undo', modelUndo, status);
        expect(described.unrepresentable).toBeNull();
        expect(readable(described.rows)).toMatchObject([
            { title: 'Session', reference: { kind: 'session', id: 'session' } }, { title: 'Model', value: 'opus' },
        ]);
    });

    it.each([['usage.coach.apply', reference], ['usage.coach.undo', mcpUndo]] as const)(
        'keeps the raw %s operands under Technical details', (actionId, input) => {
            const { rows } = describeRequest(actionId, input, 'open');
            for (const path of Object.keys(input)) expect(rows.find(row => row.path === path), path).toMatchObject({ technical: true });
        });

    it('refuses to describe a malformed reversal', () => {
        expect(getActionSpec('usage.coach.undo').inputSchema.safeParse({ ...reference, reversal: { kind: 'mcp_binding' } }).success).toBe(false);
        expect(describeRequest('usage.coach.undo', { ...reference, reversal: { kind: 'mcp_binding' } }, 'open').unrepresentable).not.toBeNull();
    });
});
