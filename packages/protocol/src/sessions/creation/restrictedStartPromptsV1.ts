import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import type { PromptStackEntryV1 } from '../../prompts/library/promptStacksV1.js';
import type { PromptStackSystemAppendInputV1, PromptStackSystemAppendResultV1 } from '../../prompts/library/resolvePromptStackSystemAppendBlocksV1.js';

/** The text of the person's own prompts, in order. A Project's prompts belong between the two lists. */
export const RestrictedStartPromptsV1Schema = lazyZodSchema(() => z.strictObject({
  inheritedBlocks: z.array(z.string()),
  sessionBlocks: z.array(z.string()),
  /** One of them is gone, or the person's list couldn't be read. */
  incomplete: z.optional(z.literal(true)),
}));
export type RestrictedStartPromptsV1 = Readonly<z.infer<typeof RestrictedStartPromptsV1Schema>>;

export type RestrictedStartPromptPortsV1 = Readonly<{
  /** The prompts this person's coding Sessions always start with. */
  readAccountPrompts(): Promise<readonly PromptStackEntryV1[]>;
  renderPrompts(layers: Pick<PromptStackSystemAppendInputV1, 'surface' | 'accountEntries' | 'sessionEntries' | 'memoryEnabled'>):
    Promise<PromptStackSystemAppendResultV1>;
}>;

/** Undefined when the person has no prompts. A chosen prompt that can't be read stops the start, as on their own Machine. */
export async function prepareRestrictedStartPromptsV1(input: RestrictedStartPromptPortsV1 & Readonly<{
  promptStack?: readonly PromptStackEntryV1[] | undefined;
  memoryEnabled?: boolean | undefined;
}>): Promise<RestrictedStartPromptsV1 | undefined> {
  let accountEntries: readonly PromptStackEntryV1[] | null = null;
  try {
    accountEntries = await input.readAccountPrompts();
  } catch {
    // A list that can't be read doesn't stop the Session, which says so.
  }
  const render = (accountLayer: readonly PromptStackEntryV1[], sessionLayer: readonly PromptStackEntryV1[]) => accountLayer.length + sessionLayer.length === 0
    ? { blocks: [], admittedEntries: [] }
    : input.renderPrompts({ surface: 'coding', accountEntries: accountLayer, sessionEntries: sessionLayer,
      ...(input.memoryEnabled === undefined ? {} : { memoryEnabled: input.memoryEnabled }) });
  const [inherited, session] = await Promise.all([render(accountEntries ?? [], []), render([], input.promptStack ?? [])]);
  const incomplete = accountEntries === null
    || [...inherited.admittedEntries, ...session.admittedEntries].some(entry => entry.outcome === 'unavailable');
  return incomplete || inherited.blocks.length + session.blocks.length > 0
    ? { inheritedBlocks: [...inherited.blocks], sessionBlocks: [...session.blocks], ...(incomplete ? { incomplete } : {}) } : undefined;
}
