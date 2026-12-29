import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import type { PromptStackEntryV1 } from '../../prompts/library/promptStacksV1.js';
import { PromptStackPreparationError } from '../../prompts/library/promptStackArtifactHeaderV1.js';
import type { PromptStackSystemAppendInputV1, PromptStackSystemAppendResultV1 } from '../../prompts/library/resolvePromptStackSystemAppendBlocksV1.js';

/** The text of the prompts this person's Session starts with, in the order of a start on their own Machine: their own and then
 *  their Project's, and after them this Session's and then the Project's design system. */
export const RestrictedStartPromptsV1Schema = lazyZodSchema(() => z.strictObject({
  inheritedBlocks: z.array(z.string()),
  sessionBlocks: z.array(z.string()),
  /** One of them is gone, or the person's or the Project's list couldn't be read. */
  incomplete: z.optional(z.literal(true)),
}));
export type RestrictedStartPromptsV1 = Readonly<z.infer<typeof RestrictedStartPromptsV1Schema>>;

/** The start's folder on the addressed Machine, which is a Project of this person. */
export type RestrictedStartProjectFolderV1 = Readonly<{ machineId: string; path: string }>;
export type RestrictedStartProjectPromptsV1 = Readonly<{ entries: readonly PromptStackEntryV1[]; designPrompt: string | null }>;

export type RestrictedStartPromptPortsV1 = Readonly<{
  /** The saved prompts for the surface bound to these ports. */
  readAccountPrompts(): Promise<readonly PromptStackEntryV1[]>;
  /** What the Project gives every Session started in it, as far as this person may open it. A design system that can't be read throws
   *  `PromptStackPreparationError`. */
  readProjectPrompts(folder: RestrictedStartProjectFolderV1): Promise<RestrictedStartProjectPromptsV1>;
  renderPrompts(layers: Pick<PromptStackSystemAppendInputV1, 'surface' | 'accountEntries' | 'projectEntries' | 'sessionEntries' | 'memoryEnabled'>):
    Promise<PromptStackSystemAppendResultV1>;
}>;

/** Undefined when there are no prompts. A chosen prompt that can't be read stops the start, as on their own Machine. */
export async function prepareRestrictedStartPromptsV1(input: RestrictedStartPromptPortsV1 & Readonly<{
  surface?: PromptStackSystemAppendInputV1['surface'];
  promptStack?: readonly PromptStackEntryV1[] | undefined;
  memoryEnabled?: boolean | undefined;
  projectFolder?: RestrictedStartProjectFolderV1 | undefined;
}>): Promise<RestrictedStartPromptsV1 | undefined> {
  let accountEntries: readonly PromptStackEntryV1[] | null = null;
  try {
    accountEntries = await input.readAccountPrompts();
  } catch {
    // A list that can't be read doesn't stop the Session, which says so.
  }
  let project: RestrictedStartProjectPromptsV1 | null = { entries: [], designPrompt: null };
  try {
    if (input.projectFolder) project = await input.readProjectPrompts(input.projectFolder);
  } catch (error) {
    if (error instanceof PromptStackPreparationError) throw error;
    project = null;
  }
  const render = (layers: Readonly<Record<'accountEntries' | 'projectEntries' | 'sessionEntries', readonly PromptStackEntryV1[]>>) =>
    Object.values(layers).every(entries => entries.length === 0) ? { blocks: [], admittedEntries: [] }
      : input.renderPrompts({ surface: input.surface ?? 'coding', ...layers, ...(input.memoryEnabled === undefined ? {} : { memoryEnabled: input.memoryEnabled }) });
  const [inherited, session] = await Promise.all([
    render({ accountEntries: accountEntries ?? [], projectEntries: project?.entries ?? [], sessionEntries: [] }),
    render({ accountEntries: [], projectEntries: [], sessionEntries: input.promptStack ?? [] })]);
  const sessionBlocks = [...session.blocks, ...(project?.designPrompt ? [project.designPrompt] : [])];
  const incomplete = accountEntries === null || project === null
    || [...inherited.admittedEntries, ...session.admittedEntries].some(entry => entry.outcome === 'unavailable');
  return incomplete || inherited.blocks.length + sessionBlocks.length > 0
    ? { inheritedBlocks: [...inherited.blocks], sessionBlocks, ...(incomplete ? { incomplete } : {}) } : undefined;
}
