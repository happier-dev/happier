import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { WorkflowSessionContextV1Schema } from '@happier-dev/protocol/workflows/workflowSessionContextV1';

import { t } from '@/text';
import { formatTokenCountLong } from '@/utils/format/usageNumbers';

/** What a step was told about a Session: its goal, what was said, and in one quiet line how much it used and whether a part is missing. */
export type WorkflowSessionContextReading = Readonly<{ goal: string | null; turns: readonly string[]; note: string | null }>;

const storedContext = createStoredReadSchema(WorkflowSessionContextV1Schema);

/** `null` for any other value. A context in which nothing is known has no goal, no turns and no note. */
export function readWorkflowSessionContext(value: unknown): WorkflowSessionContextReading | null {
  if (value === null || typeof value !== 'object' || !('usage' in value) || !('turns' in value) || !('truncated' in value)) return null;
  const context = storedContext.safeParse(value).data;
  if (context === undefined) return null;
  const { goal, usage, turns, truncated } = context;
  const note = [
    usage.kind === 'accounted' ? `${t('workflows.input.tokensUsed')}: ${formatTokenCountLong(usage.tokensUsed)}` : null,
    truncated ? t('workflows.input.sessionContextCut') : null,
  ].filter((part) => part !== null).join(' · ');
  return { goal: goal?.title ?? null, turns: turns.map(({ text }) => text.trim()).filter((text) => text !== ''), note: note || null };
}

export function isEmptyWorkflowSessionContext({ goal, turns, note }: WorkflowSessionContextReading): boolean {
  return goal === null && turns.length === 0 && note === null;
}
