import { useState } from 'react';
import {
  Action, Button, ContentInset, FlowSheet, Item, ItemGroup, ModalCardFooterActions, Select, Stack, Text, TextField,
  useExecutePluginAction, usePluginHostApi, usePluginTranslation,
} from '@happier-dev/plugin-ui';
import {
  dataForSeoAccountRef, dataForSeoAiVisibilityConfirmation, dataForSeoAiVisibilityRef, dataForSeoAiVisibilityResult,
} from '@happier-dev/seo-protocol/v1';
import { DataForSeoAccountPicker } from './DataForSeoAccountPicker.js';
import { distinctLines } from './keywordModel.js';
import { useDataForSeoResearch } from './useDataForSeoResearch.js';
import { seoFailure, type SeoFailure } from './useSeoRead.js';

const PLATFORMS = [{ value: 'google', label: 'Google' }, { value: 'chat_gpt', label: 'ChatGPT' }];

export function AiMentionsSheet({ domain, onClose }: Readonly<{
  domain: string;
  onClose: () => void;
}>) {
  const text = usePluginTranslation();
  const translate = usePluginTranslation();
  const host = usePluginHostApi();
  const { body } = dataForSeoAiVisibilityConfirmation;
  const research = useExecutePluginAction(dataForSeoAiVisibilityRef);
  const [accountId, setAccountId] = useState<string | null>(null);
  const [questions, setQuestions] = useState('');
  const [platform, setPlatform] = useState('google');
  const [location, setLocation] = useState('');
  const [language, setLanguage] = useState('');
  const [controlFailure, setControlFailure] = useState<SeoFailure | null>(null);
  const queries = distinctLines(questions);
  const locationCode = Number(location);
  const languageCode = language.trim();
  const pending = research.execution.status === 'pending';

  function decodeMentions(value: unknown) {
    const parsed = dataForSeoAiVisibilityResult.safeParse(value);
    if (!parsed.success) return null;
    const { runs, successfulRuns, saved } = parsed.data;
    return {
      successfulRuns,
      mentionedRuns: runs.filter(run => run.status === 'measured' && run.mentions > 0).length,
      runs: runs.map(run => run.status === 'measured' ? run : { ...run, failure: seoFailure({ code: run.code }, text) }),
      saved: 'artifactId' in saved ? saved : { failure: seoFailure({ code: saved.error }, text) },
    };
  }

  const { result, run: runResearch } = useDataForSeoResearch(
    [accountId, domain, platform, locationCode, languageCode, ...queries],
    decodeMentions,
    text('plugins.seo.ui.theAiMentionResultCould', 'The AI mention result could not be read.'),
  );
  const measured = result?.status === 'success' ? result.data : null;
  const failure = controlFailure ?? (result?.status === 'failed' ? result.failure : null);

  async function run() {
    if (!accountId) return;
    setControlFailure(null);
    await runResearch(() => research.execute({
      credentialRef: { service: dataForSeoAccountRef, accountId },
      domain, queries, platform, locationCode, languageCode,
    }));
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
        <ModalCardFooterActions cancel={{ onPress: onClose, disabled: pending }}>
          <Button title={text('plugins.seo.ui.measureAiMentions', 'Measure AI mentions')} onPress={run} busy={pending}
            disabled={pending || !accountId || !queries.length || !Number.isSafeInteger(locationCode) || locationCode < 1 || !languageCode} />
        </ModalCardFooterActions>
      }>
      <Stack gap="medium">
        <DataForSeoAccountPicker accountId={accountId} disabled={pending}
          onSelect={setAccountId} onFailure={setControlFailure} />
        <TextField label={text('plugins.seo.ui.questions', 'Questions')} placeholder={text('plugins.seo.ui.oneQuestionPerLine', 'One question per line')}
          value={questions} onChange={setQuestions} multiline required />
        <Select label={text('plugins.seo.ui.platform', 'Platform')} presentation="segmented" options={PLATFORMS}
          value={platform} disabled={pending} onChange={value => setPlatform(String(value))} />
        <TextField label={text('plugins.seo.ui.locationCode', 'Location code')} value={location} onChange={setLocation} placeholder="2840" keyboardType="numeric" required />
        <TextField label={text('plugins.seo.ui.languageCode', 'Language code')} value={language} onChange={setLanguage} placeholder="en"
          autoCapitalize="none" autoCorrect={false} required />
        <Text value={translate(body.key, body.fallback)} tone="secondary" />
        {failure ? <Action.Failure layout="centered" execution={failure} /> : null}
        {measured ? (
          <ItemGroup title={text('plugins.seo.ui.aiMentions', 'AI mentions')}
            description={measured.successfulRuns
              ? text('plugins.seo.ui.mentionedForMeasuredQuestions', 'Mentioned for {mentioned} of {measured} measured questions.',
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
            {'artifactId' in measured.saved ? (
              <Item title={text('plugins.seo.ui.savedAsAnArtifact', 'Saved as an Artifact')}
                accessory={<Button title={text('plugins.seo.ui.open2', 'Open')} variant="secondary" size="small"
                  onPress={openSaved.bind(null, measured.saved.artifactId)} />} />
            ) : (
              <ContentInset>
                <Action.Failure title={text('plugins.seo.ui.theResultWasNotSaved', 'The result was not saved as an Artifact')}
                  execution={measured.saved.failure} />
              </ContentInset>
            )}
          </ItemGroup>
        ) : null}
      </Stack>
    </FlowSheet>
  );
}
