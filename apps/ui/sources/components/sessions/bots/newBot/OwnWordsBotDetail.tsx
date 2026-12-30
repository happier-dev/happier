import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { SessionBotFaceV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';

import { SessionBotFace } from '@/components/sessions/bots/face/SessionBotFace';
import { BotTemplatePinnedFooter, BotTemplateWhatItDoes } from '@/components/sessions/bots/templates/BotTemplatePageLayout';
import { BotTemplateExampleRequest, BotTemplateExampleWell } from '@/components/sessions/bots/templates/BotTemplateExample';
import { BotTemplateFirstTask } from '@/components/sessions/bots/templates/BotTemplatePreview';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { PAGE_HEADER_MARK_SLOT_SIZE_PX, PageHeaderMarkSlot } from '@/components/ui/layout/PageHeaderMarkSlot';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

/** The Bot the typed words describe when no template does that job, on a template's own page anatomy: what it is, and the message it will start from. */
export function OwnWordsBotDetail(props: Readonly<{ words: string; name: string; face: SessionBotFaceV1; onMake: () => void }>) {
  const phone = useDeviceType() === 'phone';
  const make = <RoundButton testID="new-bot.own-words.make" title={t('botTemplates.makeOwnEllipsis')} onPress={props.onMake} />;
  const page = (
    <ItemList pageColumn="wide" containerStyle={styles.end} testID="new-bot.own-words.page">
      <PageHeader
        title={props.name}
        kicker={t('botTemplates.ownWordsKind')}
        alwaysShowTitle
        leading={<PageHeaderMarkSlot>
          <SessionBotFace facts={{ seed: props.face.seed ?? 'own-words', face: props.face }} size={PAGE_HEADER_MARK_SLOT_SIZE_PX.page} />
        </PageHeaderMarkSlot>}
        details={<Text variant="body" style={styles.byline}>{t('botTemplates.ownWordsMade')}</Text>}
        actions={phone ? undefined : make}
        actionsPlacement="page"
      />
      <BotTemplateWhatItDoes description={props.words} />
      <ItemGroup title={t('botTemplateRecipient.workedExample')} surface="none"
        titleAccessory={<Text variant="meta" style={styles.byline}>{t('botTemplates.nothingRunYet')}</Text>}>
        <BotTemplateExampleWell>
          <BotTemplateExampleRequest caption={t('botTemplates.whatYouWrote')} request={props.words} requestLabel={t('botTemplates.whatYouWrote')} />
        </BotTemplateExampleWell>
      </ItemGroup>
      <ItemGroup title={t('botTemplates.tryItWith')}><BotTemplateFirstTask task={props.words} /></ItemGroup>
    </ItemList>
  );
  return <View style={styles.fill}>
    {page}
    {phone ? <BotTemplatePinnedFooter column="wide">{make}</BotTemplatePinnedFooter> : null}
  </View>;
}

const styles = StyleSheet.create((theme) => ({
  fill: { flex: 1, minHeight: 0 },
  end: { paddingBottom: theme.space.s20 },
  byline: { color: theme.colors.text.secondary },
}));
