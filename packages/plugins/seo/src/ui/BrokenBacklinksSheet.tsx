import { useState } from 'react';
import { Button, Action, ContentInset, ErrorState, FlowSheet, Item, ItemGroup, ModalCardFooterActions, Stack, Text,
  useExecutePluginAction, usePluginTranslation,
} from '@happier-dev/plugin-ui';
import {
  dataForSeoAccountRef, dataForSeoBrokenBacklinksConfirmation, dataForSeoBrokenBacklinksRef, dataForSeoBrokenBacklinksResult,
} from '@happier-dev/seo-protocol/v1';
import type { Site } from '../sites.js';
import { DataForSeoAccountPicker } from './DataForSeoAccountPicker.js';
import { missingNote } from './MarketFields.js';
import { useDataForSeoAccount, useDataForSeoResearch } from './useDataForSeoResearch.js';
import type { SeoFailure } from './useSeoRead.js';

function decodeBacklinks(value: unknown) {
  const parsed = dataForSeoBrokenBacklinksResult.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function BrokenBacklinksSheet({ site, onClose }: Readonly<{
  site: Site;
  onClose: () => void;
}>) {
  const text = usePluginTranslation();
  const translate = usePluginTranslation();
  const research = useExecutePluginAction(dataForSeoBrokenBacklinksRef);
  const [accountId, setAccountId] = useDataForSeoAccount();
  const [accountFailure, setAccountFailure] = useState<SeoFailure | null>(null);
  const { result, run: runResearch } = useDataForSeoResearch(
    [accountId, site.id, site.baseUrl],
    decodeBacklinks,
    text('plugins.seo.ui.theBacklinkResearchResultCould', 'The backlink research result could not be read.'),
  );
  const { body } = dataForSeoBrokenBacklinksConfirmation;
  const review = result?.status === 'success' ? result.data : null;
  const failure = accountFailure ?? (result?.status === 'failed' ? result.failure : null);
  const pending = research.execution.status === 'pending';

  async function run() {
    if (!accountId) return;
    setAccountFailure(null);
    await runResearch(() => research.execute({
      credentialRef: { service: dataForSeoAccountRef, accountId },
      target: site.baseUrl, siteId: site.id,
    }));
  }

  return (
    <FlowSheet open onOpenChange={open => { if (!open && !pending) onClose(); }}
      title={text('plugins.seo.ui.brokenBacklinks', 'Broken backlinks')} subtitle={site.baseUrl}
      footer={
        <ModalCardFooterActions cancel={{ onPress: onClose, disabled: pending }}
          note={accountId ? null : missingNote(text, [text('plugins.seo.ui.dataforseoAccount', 'DataForSEO account')])}>
          <Button title={text('plugins.seo.ui.findBrokenBacklinks', 'Find broken backlinks')} disabled={!accountId || pending} busy={pending} onPress={run} />
        </ModalCardFooterActions>
      }>
      <Stack gap="medium">
        <DataForSeoAccountPicker accountId={accountId} disabled={pending}
          onSelect={selected => { setAccountFailure(null); setAccountId(selected); }}
          onFailure={setAccountFailure} />
        <Text value={translate(body.key, body.fallback)} tone="secondary" />
        {failure ? <Action.Failure layout="centered" execution={failure} /> : null}
        {review?.redirectEvidenceError ? <ErrorState title={text('plugins.seo.ui.crawlEvidenceForRedirectSuggestions', 'Crawl evidence for redirect suggestions could not be read')}
          details={review.redirectEvidenceError} /> : null}
        {review?.redirects.length ? (
          <ItemGroup title={text('plugins.seo.ui.suggested301Redirects', 'Suggested 301 redirects')}>
            {review.redirects.map(row => (
              <Stack key={row.source} gap="small">
                <Item title={row.source} subtitle={row.destination ?? text('plugins.seo.ui.noDestinationSuggested', 'No destination suggested')} />
                <ContentInset>
                  <Stack gap="small">
                    <Text value={text('plugins.seo.ui.referringPages', 'Referring pages')} tone="secondary" />
                    {row.referringUrls.map(url => <Text key={url} value={url} />)}
                  </Stack>
                </ContentInset>
              </Stack>
            ))}
          </ItemGroup>
        ) : review ? <Text value={text('plugins.seo.ui.noBrokenBacklinksFound', 'No broken backlinks found.')} tone="secondary" /> : null}
      </Stack>
    </FlowSheet>
  );
}
