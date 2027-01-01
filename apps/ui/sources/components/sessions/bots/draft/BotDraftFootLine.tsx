import * as React from 'react';
import { View } from 'react-native';
import { buildBotMemoryUpkeepInitialTriggerV1 } from '@happier-dev/protocol/workflows/builtins/examples';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet } from 'react-native-unistyles';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Switch } from '@/components/ui/forms/Switch';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Text } from '@/components/ui/text/Text';
import { formatCronSentence } from '@/components/workflows/triggers/formatTriggerSummary';
import { t } from '@/text';

import type { BotDraftInstructions, BotDraftUpkeepModel, BotTemplateDraftModel } from './botTemplateDraftModel';

/**
 * Under a Bot's first message: what it was told, one press away, and which template it comes from (lab agents-at-work
 * story 5). The instructions belong to the Bot, not to the message, so they open outside the message's card.
 */
export const BotDraftFootLine = React.memo(function BotDraftFootLine(props: Readonly<{
  instructions?: BotDraftInstructions;
  template?: Pick<BotTemplateDraftModel, 'status' | 'version' | 'authorName' | 'pet' | 'upkeep'>;
  upkeep?: BotDraftUpkeepModel;
}>) {
  const [open, setOpen] = React.useState(false);
  const { instructions, template, upkeep } = props;
  const from = template?.status === 'ready' ? template : undefined;
  if (!instructions && !from) return null;
  // "1.0", as people say it; a repair release keeps its third number.
  const version = from?.version.replace(/^(\d+\.\d+)\.0$/, '$1') ?? '';
  return (
    <View testID="bot-draft-foot" style={styles.root}>
      <View style={styles.line}>
        {/* A text link starts at its line's top; the row centres it with the words at its end. */}
        {instructions ? (
          <View><TextLinkButton testID="bot-draft-instructions-toggle" size="body" icon="book-open" trailingIcon={open ? 'caret-up' : 'caret-down'}
            label={t('botTemplates.itsInstructions')} expanded={open} onPress={() => setOpen((value) => !value)} /></View>
        ) : <View />}
        {from ? (
          <Text variant="body" numberOfLines={1} style={styles.madeBy} testID="bot-draft-made-by">
            {from.authorName ? t('botTemplates.madeByVersion', { author: from.authorName, version })
              : t('botTemplates.madeVersion', { version })}
          </Text>
        ) : null}
      </View>
      {open && instructions ? (
        <FieldTextInput testID="bot-draft-instructions" multiline value={instructions.value} onChangeText={instructions.onChange}
          accessibilityLabel={t('botTemplates.itsInstructions')} placeholder={t('botTemplates.itsInstructionsEmpty')} />
      ) : null}
      {open && from?.pet ? <PetChoice pet={from.pet} /> : null}
      {open && upkeep ? <UpkeepChoice upkeep={upkeep} /> : open && from?.upkeep ? (
        <View testID="bot-draft-upkeep" style={styles.words}>
          <Text variant="body" style={styles.name}>{t('botTemplateRecipient.memoryUpkeep')}</Text>
          <Text variant="meta" style={styles.madeBy}>
            {from.upkeep === 'startsOff' ? `${t('botTemplateRecipient.startsOff')} · ${t('botTemplateRecipient.automationStartsOff')}`
              : t('botTemplateRecipient.usesMemoryUpkeepDefault')}
          </Text>
        </View>
      ) : null}
    </View>
  );
});

/** A pet that travels with the template joins the person's own pets unless they leave it out. */
function PetChoice({ pet }: Readonly<{ pet: NonNullable<BotTemplateDraftModel['pet']> }>) {
  return (
    <Choice testID="bot-draft-pet" title={t('petShare.copyRow', { name: pet.name })} value={pet.included} disabled={pet.disabled} onChange={pet.onChange}
      detail={pet.disabled && pet.disabledReason ? pet.disabledReason : pet.included ? t('petShare.copyRowOn') : t('petShare.copyRowOff')} />
  );
}

/** Every new Bot of this Account tidies its memory once a week; this one can do without. */
function UpkeepChoice({ upkeep }: Readonly<{ upkeep: BotDraftUpkeepModel }>) {
  const { trigger } = buildBotMemoryUpkeepInitialTriggerV1(true);
  const when = trigger.kind === 'schedule' && trigger.schedule.kind === 'cron' ? formatCronSentence(trigger.schedule.scheduleExpr) : null;
  return (
    <Choice testID="bot-draft-skip-upkeep" title={t('botTemplates.upkeepSkip')} value={upkeep.skipped} onChange={upkeep.onChange}
      detail={upkeep.skipped ? t('botTemplates.upkeepSkipped') : [t('botTemplates.upkeepTidies'), when].filter(Boolean).join(' · ')} />
  );
}

function Choice(props: Readonly<{
  testID: string; title: string; detail: string; value: boolean; disabled?: boolean; onChange: (value: boolean) => void;
}>) {
  return (
    <View style={styles.pet}>
      <View style={styles.petWords}>
        <Text variant="body" style={styles.name}>{props.title}</Text>
        <Text variant="meta" style={styles.madeBy}>{props.detail}</Text>
      </View>
      <Switch testID={props.testID} value={props.value} disabled={props.disabled} onValueChange={props.onChange} accessibilityLabel={props.title} />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: { width: '100%', gap: theme.space.s8 },
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.space.s12,
    minHeight: 28,
    paddingHorizontal: HAPPIER_PAGE_METRICS.pageTextInsetPx,
  },
  madeBy: { flexShrink: 1, color: theme.colors.text.secondary },
  pet: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12, paddingHorizontal: HAPPIER_PAGE_METRICS.pageTextInsetPx },
  petWords: { flex: 1, minWidth: 0, gap: theme.space.s2 },
  words: { gap: theme.space.s2, paddingHorizontal: HAPPIER_PAGE_METRICS.pageTextInsetPx },
  name: { color: theme.colors.text.primary },
}));
