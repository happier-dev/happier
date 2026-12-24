import { useState } from 'react';
import { Button, ErrorState, FlowSheet, Item, ItemGroup, Stack, Text,
  useExecutePluginAction, usePluginTranslation,
} from '@happier-dev/plugin-ui';
import {
  dataForSeoAccountRef, dataForSeoBrokenBacklinksConfirmation, dataForSeoBrokenBacklinksRef, dataForSeoBrokenBacklinksResult,
} from '@happier-dev/seo-protocol/v1';
import type { Site } from '../sites.js';
import { DataForSeoAccountPicker } from './DataForSeoAccountPicker.js';
import { useDataForSeoResearch } from './useDataForSeoResearch.js';

function decodeBacklinks(value: unknown) {
  const parsed = dataForSeoBrokenBacklinksResult.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function BrokenBacklinksSheet({ site, onClose }: Readonly<{
  site: Site;
  onClose: () => void;
}>) {
  const translate = usePluginTranslation();
  const research = useExecutePluginAction(dataForSeoBrokenBacklinksRef);
  const [accountId, setAccountId] = useState<string | null>(null);
  const [accountFailure, setAccountFailure] = useState<{ code?: string; message: string } | null>(null);
  const { result, run: runResearch } = useDataForSeoResearch(
    [accountId, site.id, site.baseUrl],
    decodeBacklinks,
    'The backlink research result could not be read.',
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
      title="Broken backlinks" subtitle={site.baseUrl}>
      <Stack gap="medium">
        <DataForSeoAccountPicker accountId={accountId} disabled={pending}
          onSelect={selected => { setAccountFailure(null); setAccountId(selected); }}
          onFailure={setAccountFailure} />
        <Text value={translate(body.key, body.fallback)} tone="secondary" />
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
