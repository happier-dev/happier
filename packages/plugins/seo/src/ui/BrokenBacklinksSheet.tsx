import { useState } from 'react';
import { Button, ErrorState, FlowSheet, Item, ItemGroup, Stack, Text,
  isPluginActionConfirmationDeclined, useExecutePluginAction,
} from '@happier-dev/plugin-ui';
import {
  dataForSeoAccountRef, dataForSeoBrokenBacklinksConfirmation, dataForSeoBrokenBacklinksRef, dataForSeoBrokenBacklinksResult,
} from '@happier-dev/seo-protocol/v1';
import type { Site } from '../sites.js';
import { DataForSeoAccountPicker } from './DataForSeoAccountPicker.js';

type BacklinkReview = ReturnType<typeof dataForSeoBrokenBacklinksResult.parse>;

export function BrokenBacklinksSheet({ site, onClose }: Readonly<{
  site: Site;
  onClose: () => void;
}>) {
  const research = useExecutePluginAction(dataForSeoBrokenBacklinksRef);
  const [accountId, setAccountId] = useState<string | null>(null);
  const [review, setReview] = useState<BacklinkReview | null>(null);
  const [failure, setFailure] = useState<{ code?: string; message: string } | null>(null);
  const pending = research.execution.status === 'pending';

  async function run() {
    if (!accountId) return;
    setFailure(null);
    const outcome = await research.execute({
      credentialRef: { service: dataForSeoAccountRef, accountId },
      target: site.baseUrl, siteId: site.id,
    });
    if (outcome.status === 'success') {
      const result = dataForSeoBrokenBacklinksResult.safeParse(outcome.result);
      setReview(result.success ? result.data : null);
      if (!result.success) setFailure({ message: 'The backlink research result could not be read.' });
    } else if (outcome.status === 'outcomeUnknown' ||
      (outcome.status === 'error' && !isPluginActionConfirmationDeclined(outcome))) {
      setReview(null);
      setFailure(outcome);
    }
  }

  return (
    <FlowSheet open onOpenChange={open => { if (!open && !pending) onClose(); }}
      title="Broken backlinks" subtitle={site.baseUrl}>
      <Stack gap="medium">
        <DataForSeoAccountPicker accountId={accountId} disabled={pending}
          onSelect={setAccountId} onFailure={setFailure} />
        <Text value={dataForSeoBrokenBacklinksConfirmation.body} tone="secondary" />
        <Button title="Find broken backlinks" disabled={!accountId || pending} busy={pending} onPress={run} />
        {failure ? <ErrorState title={failure.message} details={failure.code} /> : null}
        {review?.redirectEvidenceError ? <ErrorState title="Crawl evidence for redirect suggestions could not be read"
          details={review.redirectEvidenceError} /> : null}
        {review?.redirects.length ? (
          <ItemGroup title="Suggested 301 redirects">
            {review.redirects.map(row => (
              <Stack key={row.source} gap="small">
                <Item title={row.source} subtitle={row.destination ?? 'No destination suggested'} />
                <Text value="Referring pages" tone="secondary" />
                {row.referringUrls.map(url => <Text key={url} value={url} />)}
              </Stack>
            ))}
          </ItemGroup>
        ) : review ? <Text value="No broken backlinks found." tone="secondary" /> : null}
      </Stack>
    </FlowSheet>
  );
}
