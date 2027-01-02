import { USAGE_COACH_APPLY_ACTION_ID, USAGE_COACH_UNDO_ACTION_ID, USAGE_COACH_DISMISS_ACTION_ID, USAGE_COACH_SNOOZE_ACTION_ID } from '../../usage/usageActionIdsV1.js';
import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { readRecord } from '../../inputs/inputRecords.js';
import type { UsageCoachRemedy } from '../../usage/coach/coachRemedy.js';
import { reachRulesToDraftsV1, ReachRulesChangeV1Schema } from '../../reach/reachRulesChangeV1.js';
import { UsageCoachApplyInputSchema, UsageCoachApplyResultSchema, UsageCoachUndoInputSchema, UsageCoachUndoResultSchema,
    UsageCoachDismissInputSchema, UsageCoachSnoozeInputSchema, UsageCoachPreferenceResultSchema } from '../../usage/coach/coachActions.js';
import type { ActionSpecProjectionMetadata, PreNormalizedActionSpec } from '../actionSpecs.js';

export { USAGE_COACH_ACTION_IDS, type UsageCoachActionId } from '../../usage/usageActionIdsV1.js';
const common = { approvalPolicy: { uiConfirmation: 'direct' }, approval: { result: 'required' }, safety: 'safe', sideEffectClass: 'write', changesAccount: true, requiredAuthority: 'account_automation', executionPlacement: 'client',
    placements: [], surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: false },
    cli: { commands: [], acceptsServerId: true },
    inputHints: { fields: [{ path: 'query', title: 'Usage query', widget: 'json', required: true, inputType: { hostType: 'usageQuery' } },
        { path: 'evidenceKey', title: 'Finding evidence', widget: 'text', required: true }] },
} satisfies Pick<PreNormalizedActionSpec, 'approvalPolicy' | 'approval' | 'safety' | 'sideEffectClass' | 'changesAccount' | 'requiredAuthority' | 'executionPlacement' | 'placements' | 'surfaces' | 'cli' | 'inputHints'>;

const identity = lazyZodSchema(() => z.string().check(z.minLength(1)));
/** The admitted reference plus what the recorded remedy changes, in the terms the owning Action's review uses. */
const applyReviewSchema = lazyZodSchema(() => z.extend(UsageCoachApplyInputSchema, {
    serverId: z.optional(identity), where: z.optional(ReachRulesChangeV1Schema), sessionId: z.optional(identity),
    currentModelId: z.optional(identity), modelId: z.optional(identity), anchor: z.optional(identity), value: z.optional(z.unknown()),
    agentTarget: z.optional(z.unknown()), machineId: z.optional(identity), folder: z.optional(identity), message: z.optional(identity),
}));
function projectApplyReview(raw: unknown, remedy: UsageCoachRemedy | undefined) {
    const input = UsageCoachApplyInputSchema.parse(raw);
    switch (remedy?.kind) {
        case undefined: return input;
        case 'mcp_binding': return { ...input, serverId: remedy.serverId, where: { kind: 'write' as const,
            write: { place: remedy.target, state: remedy.enabled ? 'on' as const : 'off' as const,
                ...(remedy.agentId ? { agentId: remedy.agentId } : {}) } } };
        case 'model': return { ...input, sessionId: remedy.sessionId, modelId: remedy.modelId,
            ...(remedy.expected ? { currentModelId: remedy.expected.selection.modelId } : {}) };
        case 'setting': return { ...input, anchor: remedy.anchor, value: remedy.value };
        case 'recovery': return { ...input, sessionId: remedy.sessionId };
        case 'prepared_session': return { ...input, agentTarget: remedy.input.agentTarget, machineId: remedy.input.executionTarget?.machineId,
            ...(remedy.input.directory?.kind === 'path' ? { folder: remedy.input.directory.path } : {}), message: remedy.input.initialInput.text };
    }
}
/** The admitted Undo plus what its captured reversal restores, in the terms the owning Action's review uses. */
const undoReviewSchema = lazyZodSchema(() => z.extend(UsageCoachUndoInputSchema, {
    serverId: z.optional(identity), where: z.optional(ReachRulesChangeV1Schema),
    sessionId: z.optional(identity), modelId: z.optional(identity), anchor: z.optional(identity),
}));
function projectUndoReview(raw: unknown) {
    const input = UsageCoachUndoInputSchema.parse(raw);
    const { reversal } = input;
    switch (reversal.kind) {
        case 'mcp_binding': return { ...input, serverId: reversal.owner.serverId,
            where: { kind: 'replace' as const, rules: reachRulesToDraftsV1(reversal.owner.previous) } };
        case 'model': return { ...input, sessionId: reversal.sessionId, modelId: reversal.owner.before.modelId };
        case 'setting': return { ...input, anchor: reversal.anchor };
    }
}
const referenceForField: NonNullable<NonNullable<PreNormalizedActionSpec['approvalPresentation']>['referenceForField']> = (path, value) =>
    typeof value !== 'string' ? undefined
        : path === 'serverId' ? { kind: 'mcpServer', id: value }
        : path === 'where.write.agentId' ? { kind: 'agent', id: value }
        : path === 'anchor' ? { kind: 'setting', id: value } : undefined;
const technicalInputPaths = ['query', 'evidenceKey', 'reversal'];

// The API's admitting Machine holds the signed requester's content during replay.
// Signed-in clients continue to execute the same effect with their captured Account.
const apiAccountPlacement = {
    executionPlacements: ['client', 'account'],
    executionPlacementForInput: (_input, _caller, surface) => surface === 'api' ? 'account' : 'client',
} satisfies Pick<PreNormalizedActionSpec, 'executionPlacements' | 'executionPlacementForInput'>;

type UsageCoachActionSchemas = {
    [USAGE_COACH_APPLY_ACTION_ID]: { inputSchema: typeof UsageCoachApplyInputSchema; outputSchema: typeof UsageCoachApplyResultSchema };
    [USAGE_COACH_UNDO_ACTION_ID]: { inputSchema: typeof UsageCoachUndoInputSchema; outputSchema: typeof UsageCoachUndoResultSchema };
    [USAGE_COACH_DISMISS_ACTION_ID]: { inputSchema: typeof UsageCoachDismissInputSchema; outputSchema: typeof UsageCoachPreferenceResultSchema };
    [USAGE_COACH_SNOOZE_ACTION_ID]: { inputSchema: typeof UsageCoachSnoozeInputSchema; outputSchema: typeof UsageCoachPreferenceResultSchema };
};
type UsageCoachActionSpec = {
    [Id in keyof UsageCoachActionSchemas]: ActionSpecProjectionMetadata & Omit<typeof common, 'safety'> & Pick<PreNormalizedActionSpec, 'safety' | 'safetyForInput'> & Readonly<UsageCoachActionSchemas[Id]>
        & Pick<PreNormalizedActionSpec, 'requesterAccountContentDemandForInput' | 'approvalPresentation' | 'executionPlacements' | 'executionPlacementForInput'> & Readonly<{
        id: Id;
    }>;
}[keyof UsageCoachActionSchemas];
export const USAGE_COACH_ACTION_SPECS: readonly UsageCoachActionSpec[] = lazyActionSpecArray(() => [
    { ...common, ...apiAccountPlacement, id: USAGE_COACH_APPLY_ACTION_ID, title: 'Apply a Coach remedy', safety: 'danger',
        description: 'Re-read the exact authorized query and apply its current supported finding remedy through the canonical owner. Caller-supplied effects and confirmation flags are refused.',
        requesterAccountContentDemandForInput: () => true,
        approvalPresentation: { technicalInputPaths, inputSchema: applyReviewSchema, retainInputOnSettlement: true,
            projectInput: (raw, context) => projectApplyReview(raw, context?.usageCoachRemedy), referenceForField,
            inputHints: { fields: [
                { path: 'serverId', title: 'MCP server', widget: 'text' },
                { path: 'where.write.place', title: 'Where', widget: 'json' },
                { path: 'where.write.state', title: 'Change', widget: 'select', options: [
                    { value: 'on', label: 'Turn on' }, { value: 'off', label: 'Turn off' }] },
                { path: 'where.write.agentId', title: 'Agent', widget: 'text' },
                { path: 'agentTarget', title: 'Agent', widget: 'json' },
                { path: 'machineId', title: 'Machine', widget: 'text' },
                { path: 'folder', title: 'Folder', widget: 'text' },
                { path: 'message', title: 'First message', widget: 'textarea' },
                { path: 'sessionId', title: 'Session', widget: 'text' },
                { path: 'currentModelId', title: 'Current model', widget: 'text' },
                { path: 'modelId', title: 'Model', widget: 'text' },
                { path: 'anchor', title: 'Setting', widget: 'text' },
                { path: 'value', title: 'New value', widget: 'json' },
                ...common.inputHints.fields,
            ] } },
        inputHints: { ...common.inputHints, description: 'Apply the supported fix for a Usage Coach finding after checking that it is still current.', },
        bindings: { mcpToolName: 'usage_coach_apply' }, inputSchema: UsageCoachApplyInputSchema, outputSchema: UsageCoachApplyResultSchema },
    { ...common, ...apiAccountPlacement, id: USAGE_COACH_UNDO_ACTION_ID, title: 'Undo a Coach remedy',
        sessionAllowedOutcome: false,
        // Restore of MCP access asks under the Undo invocation, before the rules Action receives the effect.
        safetyForInput: raw => readRecord(readRecord(raw).reversal).kind === 'mcp_binding' ? 'danger' : undefined,
        description: 'Restore an exact captured owner value under its atomic conditional mutation and captured Home/Account authority. Incompatible intervening writes refuse restoration even when the original finding is no longer reported.',
        requesterAccountContentDemandForInput: () => true,
        approvalPresentation: { technicalInputPaths, inputSchema: undoReviewSchema, projectInput: projectUndoReview, retainInputOnSettlement: true,
            inputHints: { fields: [
                { path: 'serverId', title: 'MCP server', widget: 'text' },
                { path: 'where.rules', title: 'Restores', widget: 'json' },
                { path: 'sessionId', title: 'Session', widget: 'text' },
                { path: 'modelId', title: 'Model', widget: 'text' },
                { path: 'anchor', title: 'Setting', widget: 'text' },
                ...common.inputHints.fields, { path: 'reversal', title: 'Captured values', widget: 'json' },
            ] },
            referenceForField },
        inputHints: { ...common.inputHints, description: 'Restore the setting from before a Usage Coach fix if it has not changed since.', },
        bindings: { mcpToolName: 'usage_coach_undo' }, inputSchema: UsageCoachUndoInputSchema, outputSchema: UsageCoachUndoResultSchema },
    { ...common, id: USAGE_COACH_DISMISS_ACTION_ID, title: 'Dismiss or re-enable a Coach finding',
        description: 'Persist dismissal for this exact finding evidence in Account KV. Materially different evidence remains visible.',
        inputHints: { ...common.inputHints, description: 'Hide the current Usage Coach finding or make it visible again. New evidence can show a new finding.', },
        bindings: { mcpToolName: 'usage_coach_dismiss' }, inputSchema: UsageCoachDismissInputSchema, outputSchema: UsageCoachPreferenceResultSchema },
    { ...common, id: USAGE_COACH_SNOOZE_ACTION_ID, title: 'Snooze a Coach finding',
        description: 'Persist an explicit snooze deadline for this exact finding evidence in Account KV.',
        inputHints: { ...common.inputHints, description: 'Hide this Usage Coach finding until a chosen time.', },
        bindings: { mcpToolName: 'usage_coach_snooze' }, inputSchema: UsageCoachSnoozeInputSchema, outputSchema: UsageCoachPreferenceResultSchema },
] as const satisfies readonly PreNormalizedActionSpec[]);
