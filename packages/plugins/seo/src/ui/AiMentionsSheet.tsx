import { useState } from 'react';
import {
  Action, Button, ContentInset, FlowSheet, Item, ItemGroup, ModalCardFooterActions, Select, Stack, Text, TextField,
  useExecutePluginAction, usePluginHostApi,
} from '@happier-dev/plugin-ui';
import {
  DATAFORSEO_GOOGLE_OVERVIEW_QUERY_USD, dataForSeoAccountRef, dataForSeoAiVisibilityConfirmation, dataForSeoAiVisibilityRef, dataForSeoAiVisibilityResult,
  dataForSeoGoogleOverviewsConfirmation, dataForSeoGoogleOverviewsRef, dataForSeoGoogleOverviewsResult,
} from '@happier-dev/seo-protocol/v1';
import { DataForSeoAccountPicker } from './DataForSeoAccountPicker.js';
import { formatSeoNumber } from './seoIntlCache.js';
import { GoogleOverviewHistory, GoogleOverviewResults } from './GoogleOverviewResults.js';
import { distinctLines } from './keywordModel.js';
import { MarketFields, missingNote, useResearchMarket } from './MarketFields.js';
import { useDataForSeoAccount, useDataForSeoResearch } from './useDataForSeoResearch.js';
import { seoFailure, type SeoFailure } from './useSeoRead.js';
import { useSeoWords } from './useSeoWords.js';

const GOOGLE_OVERVIEW = 'google_overview';

export function AiMentionsSheet({ domain, onClose }: Readonly<{
  domain: string;
  onClose: () => void;
}>) {
  const { text, locale } = useSeoWords();
  const host = usePluginHostApi();
  const research = useExecutePluginAction(dataForSeoAiVisibilityRef);
  const overviewResearch = useExecutePluginAction(dataForSeoGoogleOverviewsRef);
  const [accountId, setAccountId] = useDataForSeoAccount();
  const [questions, setQuestions] = useState('');
  const [platform, setPlatform] = useState('google');
  const market = useResearchMarket(domain);
  const { locationCode, languageCode } = market;
  const [latestArtifactId, setLatestArtifactId] = useState<string | null>(null);
  const [controlFailure, setControlFailure] = useState<SeoFailure | null>(null);
  const queries = distinctLines(questions);
  const overviews = platform === GOOGLE_OVERVIEW;
  const { body, title } = overviews ? dataForSeoGoogleOverviewsConfirmation : dataForSeoAiVisibilityConfirmation;
  const missing = missingNote(text, [
    accountId ? null : text('plugins.seo.ui.dataforseoAccount', 'DataForSEO account'),
    queries.length ? null : text('plugins.seo.ui.questions', 'Questions'),
    ...market.missing,
  ]);
  const pending = research.execution.status === 'pending' || overviewResearch.execution.status === 'pending';

  function decodeMentions(value: unknown) {
    const parsed = dataForSeoAiVisibilityResult.safeParse(value);
    if (!parsed.success) return null;
    const { runs, successfulRuns, saved } = parsed.data;
    return {
      kind: 'mentions' as const,
      successfulRuns,
      mentionedRuns: runs.filter(run => run.status === 'measured' && run.mentions > 0).length,
      runs: runs.map(run => run.status === 'measured' ? run : { ...run, failure: seoFailure({ code: run.code }, text) }),
      saved,
    };
  }

  const { result, run: runResearch } = useDataForSeoResearch(
    [accountId, domain, platform, locationCode, languageCode, ...queries],
    value => {
      if (!overviews) return decodeMentions(value);
      const parsed = dataForSeoGoogleOverviewsResult.safeParse(value);
      return parsed.success ? { kind: 'overviews' as const, measured: parsed.data, saved: parsed.data.saved } : null;
    },
    overviews ? text('plugins.seo.ui.unreadableOverviewResult', 'The Overview result could not be read.')
      : text('plugins.seo.ui.theAiMentionResultCould', 'The AI mention result could not be read.'),
  );
  const measured = result?.status === 'success' ? result.data : null;
  const failure = controlFailure ?? (result?.status === 'failed' ? result.failure : null);

  async function run() {
    if (!accountId) return;
    setControlFailure(null);
    const input = {
      credentialRef: { service: dataForSeoAccountRef, accountId },
      domain, queries, locationCode, languageCode,
    };
    const completed = await runResearch(() =>
      overviews ? overviewResearch.execute(input) : research.execute({ ...input, platform }));
    if (completed?.kind === 'overviews' && 'artifactId' in completed.saved) {
      setLatestArtifactId(completed.saved.artifactId);
    }
  }

  async function openSaved(artifactId: string) {
    setControlFailure(null);
    try {
      await host.openResource({ kind: 'artifact', artifactId });
      onClose();
    } catch (error) {
      setControlFailure(seoFailure(error, text));
    }
  }

  return (
    <FlowSheet open onOpenChange={open => { if (!open && !pending) onClose(); }}
      title={text('plugins.seo.ui.aiMentions', 'AI mentions')} subtitle={domain}
      footer={
        <ModalCardFooterActions cancel={{ onPress: onClose, disabled: pending }} note={missing}>
          <Button title={overviews ? text(title.key, title.fallback) : text('plugins.seo.ui.measureAiMentions', 'Measure AI mentions')}
            onPress={run} busy={pending}
            disabled={pending || missing !== null} />
        </ModalCardFooterActions>
      }>
      <Stack gap="medium">
        <DataForSeoAccountPicker accountId={accountId} disabled={pending}
          onSelect={setAccountId} onFailure={setControlFailure} />
        <TextField label={text('plugins.seo.ui.questions', 'Questions')} placeholder={text('plugins.seo.ui.oneQuestionPerLine', 'One question per line')}
          value={questions} onChange={setQuestions} multiline required />
        <Select label={text('plugins.seo.ui.platform', 'Platform')} presentation="segmented"
          options={[{ value: 'google', label: 'Google' }, { value: 'chat_gpt', label: 'ChatGPT' },
            { value: GOOGLE_OVERVIEW, label: text('plugins.seo.ui.googleAiOverviews', 'Google AI Overviews') }]}
          value={platform} disabled={pending} onChange={value => setPlatform(String(value))} />
        <MarketFields market={market} />
        <Stack gap="small">
          {overviews && queries.length ? <Text variant="label" value={text('plugins.seo.ui.overviewTotalPrice', 'Queries: {count} · up to {price} in total', {
            count: formatSeoNumber(queries.length, locale),
            price: new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 3 })
              .format(queries.length * DATAFORSEO_GOOGLE_OVERVIEW_QUERY_USD),
          })} /> : null}
          <Text value={text(body.key, body.fallback)} tone="secondary" />
        </Stack>
        {failure ? <Action.Failure layout="centered" execution={failure} /> : null}
        {measured?.kind === 'mentions' ? (
          <ItemGroup title={text('plugins.seo.ui.aiMentions', 'AI mentions')}
            description={measured.successfulRuns
              ? measured.successfulRuns === 1
                ? text('plugins.seo.ui.mentionedFor1MeasuredQuestion', 'Mentioned for {mentioned} of 1 measured question.', { mentioned: measured.mentionedRuns })
                : text('plugins.seo.ui.mentionedForMeasuredQuestions', 'Mentioned for {mentioned} of {measured} measured questions.',
                { mentioned: measured.mentionedRuns, measured: measured.successfulRuns })
              : text('plugins.seo.ui.noQuestionCouldBeMeasured', 'No question could be measured.')}>
            {measured.runs.map(row => row.status === 'measured' ? (
              <Item key={row.query} title={row.query} subtitle={text('plugins.seo.ui.mentionsCount', 'Mentions: {count}', { count: row.mentions })} />
            ) : (
              <Stack key={row.query} gap="small">
                <Item title={row.query} />
                <ContentInset>
                  <Action.Failure title={text('plugins.seo.ui.notMeasured', 'Not measured')} execution={row.failure} />
                </ContentInset>
              </Stack>
            ))}
          </ItemGroup>
        ) : null}
        {measured?.kind === 'overviews' ? <GoogleOverviewResults measured={measured.measured} /> : null}
        {measured && ('artifactId' in measured.saved ? (
          <Item title={text('plugins.seo.ui.savedAsAnArtifact', 'Saved as an Artifact')}
            accessory={<Button title={text('plugins.seo.ui.open2', 'Open')} variant="secondary" size="small"
              onPress={openSaved.bind(null, measured.saved.artifactId)} />} />
        ) : (
          <ContentInset>
            <Action.Failure title={text('plugins.seo.ui.theResultWasNotSaved', 'The result was not saved as an Artifact')}
              execution={seoFailure({ code: measured.saved.error }, text)} />
          </ContentInset>
        ))}
        {overviews ? <GoogleOverviewHistory site={domain} latestArtifactId={latestArtifactId} onOpen={openSaved} /> : null}
      </Stack>
    </FlowSheet>
  );
}
