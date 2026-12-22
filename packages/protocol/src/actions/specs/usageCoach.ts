import { USAGE_COACH_APPLY_ACTION_ID, USAGE_COACH_UNDO_ACTION_ID, USAGE_COACH_DISMISS_ACTION_ID, USAGE_COACH_SNOOZE_ACTION_ID } from '../../usage/usageActionIdsV1.js';
import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { reachRulesToDraftsV1, ReachRulesChangeV1Schema } from '../../reach/reachRulesChangeV1.js';
import { UsageCoachApplyInputSchema, UsageCoachApplyResultSchema, UsageCoachUndoInputSchema, UsageCoachUndoResultSchema,
    UsageCoachDismissInputSchema, UsageCoachSnoozeInputSchema, UsageCoachPreferenceResultSchema } from '../../usage/coach/coachActions.js';
import type { ActionSpecProjectionMetadata, PreNormalizedActionSpec } from '../actionSpecs.js';

export { USAGE_COACH_ACTION_IDS, type UsageCoachActionId } from '../../usage/usageActionIdsV1.js';
const common = { approvalPolicy: { uiConfirmation: 'direct' }, approval: { result: 'required' }, safety: 'danger', sideEffectClass: 'write', requiredAuthority: 'account_automation', executionPlacement: 'client',
    placements: [], surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: false },
    cli: { commands: [], acceptsServerId: true },
    inputHints: { fields: [{ path: 'query', title: 'Usage query', widget: 'json', required: true, inputType: { hostType: 'usageQuery' } },
        { path: 'evidenceKey', title: 'Finding evidence', widget: 'text', required: true }] },
} satisfies Pick<PreNormalizedActionSpec, 'approvalPolicy' | 'approval' | 'safety' | 'sideEffectClass' | 'requiredAuthority' | 'executionPlacement' | 'placements' | 'surfaces' | 'cli' | 'inputHints'>;

const identity = lazyZodSchema(() => z.string().check(z.minLength(1)));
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
    [Id in keyof UsageCoachActionSchemas]: ActionSpecProjectionMetadata & typeof common & Readonly<UsageCoachActionSchemas[Id]>
        & Pick<PreNormalizedActionSpec, 'requesterAccountContentDemandForInput' | 'approvalPresentation' | 'executionPlacements' | 'executionPlacementForInput'> & Readonly<{
        id: Id;
    }>;
}[keyof UsageCoachActionSchemas];
export const USAGE_COACH_ACTION_SPECS: readonly UsageCoachActionSpec[] = lazyActionSpecArray(() => [
    { ...common, ...apiAccountPlacement, id: USAGE_COACH_APPLY_ACTION_ID, title: 'Apply a Coach remedy',
        description: 'Re-read the exact authorized query and apply its current supported finding remedy through the canonical owner. Caller-supplied effects and confirmation flags are refused.',
        requesterAccountContentDemandForInput: () => true,
        approvalPresentation: { technicalInputPaths, projectInput: raw => UsageCoachApplyInputSchema.parse(raw), retainInputOnSettlement: true },
        inputHints: { ...common.inputHints, description: 'Apply the supported fix for a Usage Coach finding after checking that it is still current.', },
        bindings: { mcpToolName: 'usage_coach_apply' }, inputSchema: UsageCoachApplyInputSchema, outputSchema: UsageCoachApplyResultSchema },
    { ...common, ...apiAccountPlacement, id: USAGE_COACH_UNDO_ACTION_ID, title: 'Undo a Coach remedy',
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
            referenceForField: (path, value) => typeof value !== 'string' ? undefined
                : path === 'serverId' ? { kind: 'mcpServer', id: value }
                : path === 'anchor' ? { kind: 'setting', id: value } : undefined },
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
