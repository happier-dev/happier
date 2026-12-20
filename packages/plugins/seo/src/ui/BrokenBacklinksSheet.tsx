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
type BacklinkFailure = { code?: string; message: string };
type BacklinkResult = { queryKey: string; review: BacklinkReview; failure?: never }
  | { queryKey: string; failure: BacklinkFailure; review?: never };

export function BrokenBacklinksSheet({ site, onClose }: Readonly<{
  site: Site;
  onClose: () => void;
}>) {
  const research = useExecutePluginAction(dataForSeoBrokenBacklinksRef);
  const [accountId, setAccountId] = useState<string | null>(null);
  const [result, setResult] = useState<BacklinkResult | null>(null);
  const [accountFailure, setAccountFailure] = useState<BacklinkFailure | null>(null);
  const queryKey = JSON.stringify([accountId, site.id, site.baseUrl]);
  const current = result?.queryKey === queryKey ? result : null;
  const review = current?.review;
  const failure = accountFailure ?? current?.failure;
  const pending = research.execution.status === 'pending';

  async function run() {
    if (!accountId) return;
    setResult(null);
    setAccountFailure(null);
    const outcome = await research.execute({
      credentialRef: { service: dataForSeoAccountRef, accountId },
      target: site.baseUrl, siteId: site.id,
    });
    if (outcome.status === 'success') {
      const result = dataForSeoBrokenBacklinksResult.safeParse(outcome.result);
      setResult(result.success ? { queryKey, review: result.data } : {
        queryKey, failure: { message: 'The backlink research result could not be read.' },
      });
    } else if (outcome.status === 'outcomeUnknown' ||
      (outcome.status === 'error' && !isPluginActionConfirmationDeclined(outcome))) {
      setResult({ queryKey, failure: outcome });
    }
  }

  return (
    <FlowSheet open onOpenChange={open => { if (!open && !pending) onClose(); }}
      title="Broken backlinks" subtitle={site.baseUrl}>
      <Stack gap="medium">
        <DataForSeoAccountPicker accountId={accountId} disabled={pending}
          onSelect={selected => { setAccountFailure(null); setAccountId(selected); }}
          onFailure={setAccountFailure} />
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
