import { z } from 'zod/mini';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { TranscriptToolCallsSchema, TranscriptViewPreferencesSchema, type TranscriptToolCalls } from '@happier-dev/protocol/sessions/metadata/transcriptToolCalls';
import type { SessionStateBinding } from '../_types.js';

const storedViewPreferences = createStoredReadSchema(TranscriptViewPreferencesSchema);

export function writeTranscriptToolCallsViewPreferences(previous: unknown, toolCalls: TranscriptToolCalls | null) {
  const current: Record<string, unknown> = previous && typeof previous === 'object' ? { ...previous } : {};
  delete current.toolCalls;
  delete current.showToolCalls;
  return { ...current, ...(toolCalls === null ? {} : { toolCalls }) };
}

/** A private presentation choice, arbitrated only by the Account metadata CAS. */
export const transcriptToolCallsBinding: SessionStateBinding<'view.transcriptToolCalls'> = {
  read: (metadata) => {
    const work = metadata.work;
    const viewPreferences = work && typeof work === 'object' && 'viewPreferences' in work
      ? work.viewPreferences : undefined;
    const parsed = storedViewPreferences.safeParse(viewPreferences);
    return { value: parsed.success ? parsed.data.toolCalls ?? null : null, updatedAt: null };
  },
  write: (metadata, update) => {
    const value = z.nullable(TranscriptToolCallsSchema).parse(update.value);
    const work = metadata.work && typeof metadata.work === 'object' ? metadata.work : {};
    const previous = 'viewPreferences' in work ? work.viewPreferences : undefined;
    return { ...metadata, work: { ...work,
      viewPreferences: writeTranscriptToolCallsViewPreferences(previous, value),
    } };
  },
};
