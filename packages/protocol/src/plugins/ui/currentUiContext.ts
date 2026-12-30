import { lazyDefinition, lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { zodSchemaToJsonSchemaObject } from '../../actions/actionInputJsonSchema.js';
import { normalizePluginJsonSchema } from '../actions/protocolComposableSchema.js';

import { asProtocolZod } from '../actions/internalProtocolZodAdapter.js';
import { PluginContributionLocalIdSchema } from '../contributionIdentity.js';
import { PluginUiJsonValueV1Schema } from '../contributions/ui/json.js';
import { PluginUiSemanticCommandV1Schema } from './semanticCommands.js';
import { SideChatRecordRefV1Schema } from './currentUiContextRoute.js';

/** The standard composer attachment that carries one captured app screen. */
export const CURRENT_UI_CONTEXT_ATTACHMENT_IDENTITY_V1 = Object.freeze({
  pluginId: 'happier.app-context', localId: 'current-screen',
} as const);

/**
 * Explicitly tells a reader that this surface withheld invalid context.
 * It is a data-only detail fragment:
 * it never carries a command payload, identity, or execution authority.
 */
export const CurrentUiContextBoundedIncompletenessV1Schema = lazyZodSchema(() => z.strictObject({
  incomplete: z.literal(true),
}));
export type CurrentUiContextBoundedIncompletenessV1 = Readonly<
  z.infer<typeof CurrentUiContextBoundedIncompletenessV1Schema>
>;
export const CURRENT_UI_CONTEXT_BOUNDED_INCOMPLETENESS_V1:
  CurrentUiContextBoundedIncompletenessV1 = Object.freeze({ incomplete: true });

const PluginContributionLocalIdZodSchema = asProtocolZod(PluginContributionLocalIdSchema);
const CurrentUiTextV1Schema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));

export const CurrentUiContextEntityV1Schema = lazyZodSchema(() => z.strictObject({
  kind: CurrentUiTextV1Schema,
  label: CurrentUiTextV1Schema,
  summary: z.optional(CurrentUiTextV1Schema),
  reference: z.optional(PluginUiJsonValueV1Schema),
}));
export type CurrentUiContextEntityV1 = z.infer<typeof CurrentUiContextEntityV1Schema>;

export const CurrentUiCommandDeclarationV1Schema = lazyZodSchema(() => z.strictObject({
  title: CurrentUiTextV1Schema,
  description: z.optional(CurrentUiTextV1Schema),
  command: PluginUiSemanticCommandV1Schema,
  /** Names supplied by the caller. The mounted command owns every other field. */
  actionInputKeys: z.optional(z.array(CurrentUiTextV1Schema)),
}).check(z.superRefine((entry, ctx) => {
  if (entry.actionInputKeys === undefined) return;
  const boundInput = entry.command.kind === 'executeAction' ? entry.command.input : undefined;
  if (boundInput === null || typeof boundInput !== 'object' || Array.isArray(boundInput)
      || entry.actionInputKeys.some(key => Object.hasOwn(boundInput, key))) {
    ctx.addIssue({ code: 'custom', path: ['actionInputKeys'], message: 'Caller inputs must be separate from bound Action inputs.' });
  }
})));
export type CurrentUiCommandDeclarationV1 = z.infer<typeof CurrentUiCommandDeclarationV1Schema>;

/** A host-generated opaque command handle; semantic payloads never cross it. */
export const CurrentUiCommandDescriptorV1Schema = lazyZodSchema(() => z.strictObject({
  id: CurrentUiTextV1Schema,
  title: CurrentUiTextV1Schema,
  description: z.optional(CurrentUiTextV1Schema),
}));
export type CurrentUiCommandDescriptorV1 = z.infer<typeof CurrentUiCommandDescriptorV1Schema>;

export const PluginUiContextEnrichmentV1Schema = lazyZodSchema(() => z.strictObject({
  recordRef: z.optional(SideChatRecordRefV1Schema),
  entity: z.optional(CurrentUiContextEntityV1Schema),
  detail: z.optional(PluginUiJsonValueV1Schema),
  commands: z.optional(z.array(CurrentUiCommandDeclarationV1Schema)),
  /**
   * The last agent edit observed by this mount, with the call to the same Action that reverses
   * it (`applied`) or puts it back (`undone`). The host offers it only in the Session that made the
   * edit, runs it as the person, and returns the settlement through `watchCurrentUiAction`. The
   * Action's own revision check refuses a stale call. `input` carries a whole inverse, so it has the
   * context-data budget rather than a semantic command's launch-input budget.
   */
  agentEdit: z.optional(z.strictObject({
    title: CurrentUiTextV1Schema,
    detail: z.optional(CurrentUiTextV1Schema),
    state: z.enum(['applied', 'undone']),
    /** Session attributed by the saved record when the mount observed the edit there. */
    observedSessionId: z.optional(CurrentUiTextV1Schema),
    action: PluginContributionLocalIdZodSchema,
    input: PluginUiJsonValueV1Schema,
  })),
}));
export type PluginUiContextEnrichmentV1 = z.infer<typeof PluginUiContextEnrichmentV1Schema>;

/** Successful projected Action settlement, delivered only to the publishing mount. */
export const PluginUiCurrentUiActionResultV1Schema = lazyZodSchema(() => z.strictObject({
  action: CurrentUiTextV1Schema,
  input: PluginUiJsonValueV1Schema,
  result: PluginUiJsonValueV1Schema,
}));
export type PluginUiCurrentUiActionResultV1 = z.infer<typeof PluginUiCurrentUiActionResultV1Schema>;

export const CurrentUiContextSnapshotV1Schema = lazyZodSchema(() => z.strictObject({
  navigation: z.strictObject({
    area: CurrentUiTextV1Schema,
    screen: CurrentUiTextV1Schema,
    title: z.optional(CurrentUiTextV1Schema),
    presentation: z.optional(z.enum(['screen', 'modal', 'pane'])),
  }),
  entity: z.optional(CurrentUiContextEntityV1Schema),
  detail: z.optional(PluginUiJsonValueV1Schema),
  commands: z.array(CurrentUiCommandDescriptorV1Schema),
}));
export type CurrentUiContextSnapshotV1 = z.infer<typeof CurrentUiContextSnapshotV1Schema>;

/** Result of reading the live App. Captured current-screen attachments use the snapshot above. */
export const CurrentUiContextReadResultV1Schema = lazyZodSchema(() => z.strictObject({
  ...CurrentUiContextSnapshotV1Schema.shape,
  revealableTargets: z.optional(z.array(CurrentUiCommandDescriptorV1Schema)),
  // The local App supplies the admitted location to Voice. Captured snapshots omit these ids.
  session: z.optional(z.strictObject({ sessionId: CurrentUiTextV1Schema, title: z.optional(CurrentUiTextV1Schema) })),
  executionRun: z.optional(z.strictObject({ sessionId: CurrentUiTextV1Schema, runId: CurrentUiTextV1Schema })),
}));
export type CurrentUiContextReadResultV1 = z.infer<typeof CurrentUiContextReadResultV1Schema>;

/** Standalone attachment declaration; document-local JSON references stay at this root. */
export const CurrentUiContextSnapshotV1AttachmentSchema = lazyDefinition(() => Object.freeze({
  jsonSchema: normalizePluginJsonSchema(zodSchemaToJsonSchemaObject(CurrentUiContextSnapshotV1Schema, { target: 'draft-7' })),
  parse: (value: unknown) => CurrentUiContextSnapshotV1Schema.parse(value),
  safeParse: (value: unknown) => CurrentUiContextSnapshotV1Schema.safeParse(value),
}));
