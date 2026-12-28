import { useState } from 'react';
import { Button, LocalDateTimeField, Stack, usePluginTranslation } from '@happier-dev/plugin-ui';
import { formatHappierLocalTimeInput, parseHappierLocalDateTime, resolveHappierFutureLocalDateTime, toHappierLocalDateTimeDraft } from '@happier-dev/plugin-ui/components';

export function useSocialScheduleTime(initialInstant: number, proposedLocalDay?: string) {
  type Draft = { fields: ReturnType<typeof toHappierLocalDateTimeDraft>; suggestedInstant?: number };
  const [draft, setDraft] = useState<Draft>(() => {
    const fields = toHappierLocalDateTimeDraft(new Date(initialInstant));
    return { fields: proposedLocalDay ? { ...fields, date: proposedLocalDay } : fields };
  });
  const [finding, setFinding] = useState(false);
  const now = Date.now();
  const instant = draft.suggestedInstant === undefined ? resolveHappierFutureLocalDateTime(draft.fields, now)
    : draft.suggestedInstant > now ? draft.suggestedInstant : null;
  return {
    fields: draft.fields,
    instant,
    finding,
    edit: (fields: Draft['fields']) => setDraft({ fields }),
    async suggest(read: (localTime: string) => Promise<number | null>) {
      setFinding(true);
      try {
        const parsed = parseHappierLocalDateTime(draft.fields);
        const localTime = parsed === null ? draft.fields.time : formatHappierLocalTimeInput(new Date(parsed));
        const suggestedInstant = await read(localTime);
        if (suggestedInstant !== null) {
          setDraft(current => current === draft
            ? { fields: toHappierLocalDateTimeDraft(new Date(suggestedInstant)), suggestedInstant }
            : current);
        }
      } finally { setFinding(false); }
    },
  };
}

export function SocialScheduleTime({ draft, nextSlot, testIDPrefix, disabled }: {
  draft: ReturnType<typeof useSocialScheduleTime>;
  nextSlot?: (localTime: string) => Promise<number | null>;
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
