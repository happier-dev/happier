import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { defineStoredReadProjection } from '../../json/storedReadSchema.js';
import { PromptPlacementV1StoredSchema } from '../library/promptPlacementV1.js';
import { PromptStackEntryV1Schema, type PromptStackEntryV1 } from '../library/promptStacksV1.js';

const RoleInstructionV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('inline'), id: PromptStackEntryV1Schema.shape.id, text: z.string(), scope: z.literal('session') }),
  z.strictObject({
    kind: z.literal('reference'),
    scope: z.literal('user_prompt'),
    retainedPlacement: z.optional(PromptPlacementV1StoredSchema),
    ...z.pick(PromptStackEntryV1Schema, { id: true, ref: true, enabled: true, required: true, maxChars: true, skillMigrationV1: true }).shape,
  }),
]));

export const RoleInstructionsV1Schema = lazyZodSchema(() => z.array(RoleInstructionV1Schema));
export type RoleInstructionsV1 = z.infer<typeof RoleInstructionsV1Schema>;

/** Retained Role bodies and inline editor text enter the same instruction owner. */
export function roleInstructionsFromTextV1(text: string): RoleInstructionsV1 {
  return text === '' ? [] : [{ kind: 'inline', id: 'inline', scope: 'session', text }];
}

export function readRoleInlineInstructionsV1(instructions: RoleInstructionsV1): string {
  return instructions.flatMap(entry => entry.kind === 'inline' && entry.scope === 'session' ? [entry.text] : []).join('\n');
}

/** The editor changes the Role's inline text and preserves its ordered references. */
export function replaceRoleInlineInstructionsV1(instructions: RoleInstructionsV1, text: string): RoleInstructionsV1 {
  const inline = roleInstructionsFromTextV1(text);
  const first = instructions.findIndex(entry => entry.kind === 'inline' && entry.scope === 'session');
  if (first === -1) return [...instructions, ...inline];
  return instructions.flatMap((entry, index) => entry.kind === 'inline' && entry.scope === 'session'
    ? index === first ? inline : []
    : [entry]);
}

/** Only the read seam accepts the prior inline string. */
defineStoredReadProjection(RoleInstructionsV1Schema, () => z.pipe(z.transform((raw: unknown) => (
  typeof raw === 'string' ? roleInstructionsFromTextV1(raw) : raw
)), z.array(RoleInstructionV1Schema)));

/** Preserve the reference identity, ordering, and scope from the released Profile renderer. */
export function convertProfilePromptStackToRoleInstructionsV1(entries: readonly PromptStackEntryV1[]): RoleInstructionsV1 {
  return entries.map(({ placement, ...entry }) => ({
    ...entry, kind: 'reference', scope: 'user_prompt',
    ...(placement !== 'system_append' ? { retainedPlacement: placement } : {}),
  }));
}

/** Preserve the stack reader's entry identity, requiredness, and prompt position. */
export function projectRoleInstructionStackV1(instructions: RoleInstructionsV1): readonly PromptStackEntryV1[] {
  return instructions.flatMap(entry => {
    if (entry.kind === 'inline') return [];
    const { kind: _kind, scope: _scope, retainedPlacement, ...reference } = entry;
    return [{ ...reference, placement: retainedPlacement ?? 'system_append' }];
  });
}
