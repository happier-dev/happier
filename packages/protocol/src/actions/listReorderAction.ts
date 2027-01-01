import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { lazyActionSpecArray } from './lazyActionSpecValue.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { EntityDragScopeV1Schema } from '../plugins/ui/entityDragDrop.js';
import { ParticipantExecutionRunRecipientRoutingIdentityV1Schema } from '../messages/structured/participantMessageV1.js';
import { AnchoredListPositionV1Schema } from './anchoredListOrderV1.js';
import type { PreNormalizedActionSpec } from './actionSpecs.js';

const id = z.string().check(z.trim(), z.minLength(1));
// V1 mutation envelopes, including routing, scope and anchors, are closed.
export const TodoReorderInputV1Schema = lazyZodSchema(() => z.strictObject({
  scope: EntityDragScopeV1Schema, sourceId: id, position: AnchoredListPositionV1Schema,
}));
export const PendingReorderInputV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(TodoReorderInputV1Schema, {
  sessionId: id,
  // Main is explicit null; a selected Run never supplies a missing recipient.
  recipient: z.nullable(ParticipantExecutionRunRecipientRoutingIdentityV1Schema),
})));
export const ListReorderOutputV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('applied') }),
  z.strictObject({ status: z.literal('unavailable') }),
  z.strictObject({ status: z.literal('refused'), reason: id }),
  z.strictObject({ status: z.literal('unknown'), reason: id }),
])));
export type TodoReorderInputV1 = z.infer<typeof TodoReorderInputV1Schema>;
export type PendingReorderInputV1 = z.infer<typeof PendingReorderInputV1Schema>;
export type ListReorderOutputV1 = z.infer<typeof ListReorderOutputV1Schema>;

const shared = {
  safety: 'safe', sideEffectClass: 'write', requiredAuthority: 'account_automation', executionPlacement: 'client',
  placements: [], surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: false },
  outputSchema: ListReorderOutputV1Schema,
  inputHints: { fields: [
    { path: 'scope', title: 'Home and Account', widget: 'json', required: true },
    { path: 'sourceId', title: 'Item', widget: 'text', required: true },
    { path: 'position', title: 'Current anchor', widget: 'json', required: true },
  ] },
} as const;
function createListReorderActionSpecs() {
  return [
  { ...shared, id: 'session.pending.reorder', approval: {result: 'required'}, title: 'Reorder pending input',
    cli: { commands: [{ path: ['session', 'pending', 'reorder'], visibility: 'canonical' }] },
    description: 'Move pending input relative to current membership of an exact Session and recipient queue. Does not transfer input custody or recipients.',
    inputHints: { description: 'Change the order of pending input in the selected Session.', fields: [
      ...shared.inputHints.fields,
      { path: 'sessionId', title: 'Session', prompt: 'Which session?', widget: 'text', required: true },
      { path: 'recipient', title: 'Recipient (null for Main)', widget: 'json', required: true },
    ] },
    bindings: { mcpToolName: 'session_pending_reorder' }, inputSchema: PendingReorderInputV1Schema },
  { ...shared, id: 'tasks.internal.reorder', changesAccount: true, executionPlacement: 'account', approval: {result: 'required'}, titleKey: "actionPresentation.titles.todos_reorder", title: 'Reorder unfinished task',
    originalExecution: { accountRoot: 'allowed' },
    cli: { acceptsServerId: true, commands: [{ path: ['tasks', 'internal', 'reorder'], visibility: 'canonical' }] },
    description: 'Move an undone todo relative to current undone membership. Does not change completion status.',
    inputHints: { ...shared.inputHints, description: 'Move an unfinished task in your personal order while keeping its completion state.', },
    bindings: { mcpToolName: 'tasks_internal_reorder' }, inputSchema: TodoReorderInputV1Schema },
] as const satisfies readonly PreNormalizedActionSpec[];
}

export const LIST_REORDER_ACTION_SPECS: ReturnType<typeof createListReorderActionSpecs> = lazyActionSpecArray(createListReorderActionSpecs);
