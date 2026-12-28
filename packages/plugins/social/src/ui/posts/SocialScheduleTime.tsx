import { useState } from 'react';
import { Button, LocalDateTimeField, Stack, usePluginTranslation } from '@happier-dev/plugin-ui';
import { formatHappierLocalTimeInput, parseHappierLocalDateTime, resolveHappierFutureLocalDateTime, toHappierLocalDateTimeDraft } from '@happier-dev/plugin-ui/components';

/** Finds the next free slot at a local time, from the start of a later day the person chose. */
export type ReadSocialSlot = (localTime: string, notBefore?: number) => Promise<number | null>;

export function useSocialScheduleTime(initialInstant: number, proposedLocalDay?: string) {
  type Draft = { fields: ReturnType<typeof toHappierLocalDateTimeDraft>; suggestedInstant?: number; chosenDay?: string };
  const [draft, setDraft] = useState<Draft>(() => {
    const fields = toHappierLocalDateTimeDraft(new Date(initialInstant));
    return proposedLocalDay ? { fields: { ...fields, date: proposedLocalDay }, chosenDay: proposedLocalDay } : { fields };
  });
  const [finding, setFinding] = useState(false);
  const now = Date.now();
  const instant = draft.suggestedInstant === undefined ? resolveHappierFutureLocalDateTime(draft.fields, now)
    : draft.suggestedInstant > now ? draft.suggestedInstant : null;
  return {
    fields: draft.fields,
    instant,
    finding,
    edit: (fields: Draft['fields']) => setDraft(current => {
      const chosenDay = fields.date === current.fields.date ? current.chosenDay : fields.date;
      return { fields, ...(chosenDay === undefined ? {} : { chosenDay }) };
    }),
    async suggest(read: ReadSocialSlot) {
      setFinding(true);
      try {
        const parsed = parseHappierLocalDateTime(draft.fields);
        const localTime = parsed === null ? draft.fields.time : formatHappierLocalTimeInput(new Date(parsed));
        const dayStart = draft.chosenDay === undefined ? null
          : parseHappierLocalDateTime({ date: draft.chosenDay, time: '00:00' });
        const suggestedInstant = await (dayStart !== null && dayStart > Date.now() ? read(localTime, dayStart) : read(localTime));
        if (suggestedInstant !== null) {
          setDraft(current => current === draft
            ? { ...current, fields: toHappierLocalDateTimeDraft(new Date(suggestedInstant)), suggestedInstant }
            : current);
        }
      } finally { setFinding(false); }
    },
  };
}

export function SocialScheduleTime({ draft, nextSlot, testIDPrefix, disabled }: {
  draft: ReturnType<typeof useSocialScheduleTime>;
  nextSlot?: ReadSocialSlot;
  testIDPrefix: string;
  disabled?: boolean;
}) {
  const t = usePluginTranslation();
  return <Stack gap="small">
    <LocalDateTimeField value={draft.fields} onChange={draft.edit} nowMs={Date.now()} testIDPrefix={testIDPrefix} disabled={disabled}
      labels={{ date: t('plugins.social.edit.date', 'Date'), time: t('plugins.social.edit.clockTime', 'Time'),
        pastInstant: t('plugins.social.edit.future', 'Choose a future time.') }} />
    {nextSlot ? <Button title={t('plugins.social.edit.nextSlot', 'Next available slot')} variant="secondary"
      disabled={disabled} busy={draft.finding} onPress={() => draft.suggest(nextSlot)} /> : null}
  </Stack>;
}
