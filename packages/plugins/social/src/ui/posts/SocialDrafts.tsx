import { useState, type ReactElement } from 'react';
import { Button, ContentInset, Item, ItemGroup, Row, Text, usePluginTheme, usePluginTranslation } from '@happier-dev/plugin-ui';
import { accountKey, type SocialAccountFacts } from '../model.js';
import type { SocialDraftEntry } from '../surfaceData.js';
import type { SocialDraftStore } from './draftAutosave.js';
import { accountTitle, type SocialTranslate } from './postWords.js';

function draftTitle(t: SocialTranslate, { draft }: SocialDraftEntry) {
  return draft.text.trim().split('\n', 1)[0] || t('plugins.social.drafts.untitled', 'No text yet');
}

/** Posts someone started and has not sent. Pressing one opens it in the Composer. */
export function SocialDrafts(props: Readonly<{
  drafts: readonly SocialDraftEntry[];
  accounts: readonly SocialAccountFacts[];
  onOpen: (draft: SocialDraftEntry) => void;
  write: SocialDraftStore['write'];
}>): ReactElement | null {
  const t = usePluginTranslation();
  const theme = usePluginTheme();
  const [busy, setBusy] = useState(false);
  const [removed, setRemoved] = useState<SocialDraftEntry | null>(null);
  const names = new Map(props.accounts.map(account =>
    [accountKey(account.id, account.service?.localId ?? account.network, account.service?.pluginId), accountTitle(account)]));
  const run = async (work: () => Promise<boolean>, next: SocialDraftEntry | null) => {
    setBusy(true);
    try { if (await work()) setRemoved(next); } finally { setBusy(false); }
  };
  const drafts = props.drafts.filter(({ work }) => work !== 'deleting');
  if (drafts.length === 0 && removed === null) return null;
  return (
    <ItemGroup title={t('plugins.social.drafts', 'Drafts')} testID="social.drafts">
      {drafts.map(entry => {
        const { slot, draft, work } = entry;
        const title = draftTitle(t, entry);
        const images = draft.media?.length ?? 0;
        const failed = work === 'saveFailed' ? t('plugins.social.drafts.notSaved', 'Not saved')
          : work === 'deleteFailed' ? t('plugins.social.drafts.notDeleted', 'Not deleted') : null;
        return (
          <Item
            key={slot.id}
            title={title}
            titleNumberOfLines={1}
            subtitle={[
              failed,
              draft.proposed && t('plugins.social.drafts.proposed', 'Proposed'),
              ...draft.accounts.flatMap(({ accountId, service }) => names.get(accountKey(accountId, service.localId, service.pluginId)) ?? []),
              draft.campaign,
              images === 0 ? undefined : images === 1 ? t('plugins.social.compose.oneImage', '1 image')
                : t('plugins.social.compose.images', '{count} images', { count: images }),
            ].filter(Boolean).join(' · ')}
            subtitleNumberOfLines={1}
            onPress={() => props.onOpen(entry)}
            accessoryOutsidePressable
            accessory={<Row gap="small" align="center">
              {failed ? <Button title={t('plugins.social.drafts.retry', 'Retry')} variant="secondary" size="small" disabled={busy}
                onPress={() => run(() => props.write(slot, work === 'saveFailed' ? draft : null), null)}
                testID={`social.draft.${slot.id}.retry`} /> : null}
              <Button title={'\u00D7'} variant="plain" size="small" disabled={busy}
                accessibilityLabel={t('plugins.social.drafts.delete', 'Delete draft: {title}', { title })}
                onPress={() => run(() => props.write(slot, null), entry)}
                testID={`social.draft.${slot.id}.delete`} />
            </Row>}
            testID={`social.draft.${slot.id}`}
          />
        );
      })}
      {removed ? (
        <ContentInset>
        <Row gap="small" align="center" testID="social.drafts.deleted" style={{ paddingVertical: theme.spacing.medium }}>
          <Text variant="meta" tone="secondary" value={t('plugins.social.drafts.deleted', 'Draft deleted.')} />
          <Button title={t('plugins.social.compose.undoRemove', 'Undo')} variant="plain" size="small" disabled={busy}
            onPress={() => run(() => props.write(removed.slot, removed.draft), null)} testID="social.drafts.undo" />
        </Row>
        </ContentInset>
      ) : null}
    </ItemGroup>
  );
}
