import * as React from 'react';
import { Button, Icon, Row, Spinner, Stack, Surface, Text, usePluginHostApi } from '@happier-dev/plugin-ui';
import type { TriageJobWords } from './jobWords.js';
import type { useTriageJobTracker } from './useTriageJobTracker.js';

export const TRIAGE_JOB_TRACKER_TEST_ID_V1 = 'triage-job-tracker';

/** The tracker the whole job goes to: the issue of each of its Tasks, and what didn't arrive there. */
export type TriageJobTracker = NonNullable<ReturnType<typeof useTriageJobTracker>>;
type TriageJobTrackerNews = NonNullable<TriageJobTracker['copy']['news']>[number];

export function TriageJobTrackerNotices({ tracker, words }: Readonly<{ tracker: TriageJobTracker; words: TriageJobWords }>): React.ReactElement | null {
  const { news: all } = tracker.copy;
  return all === undefined ? null
    : <Stack gap="small">{all.map((news, index) => <Notice key={`${news.kind}:${index}`} tracker={tracker} news={news} words={words} />)}</Stack>;
}

function Notice({ tracker: { copy }, news, words }: Readonly<{ tracker: TriageJobTracker; news: TriageJobTrackerNews; words: TriageJobWords }>): React.ReactElement {
  const { text } = words;
  const host = usePluginHostApi();
  const { made = 0, total } = copy;
  // A source that is no longer there has no name.
  const place = copy.place || text('plugins.triage.surface.detail.sourceFallback', 'the source');
  const sends = news.kind === 'refused' || news.kind === 'unsent' || news.kind === 'unknown' ? news : undefined;
  const sending = sends?.sending === true;
  const url = news.kind === 'unknown' ? news.url : undefined;
  const said = noticeWords(place, { made, total }, news, words);
  return (
    <Surface tone="inset" padding="small" announce="status" testID={`${TRIAGE_JOB_TRACKER_TEST_ID_V1}-${news.kind}`}>
      <Row gap="small" align="center" justify="space-between" wrap>
        <Row gap="small" align="flex-start" style={WORDS_STYLE}>
          <Stack style={MARK_STYLE}>{sending ? <Spinner size={16} variant="work" />
            : <Icon size="small" name={news.kind === 'waiting' ? 'waiting' : 'failure'} tone={news.kind === 'refused' || news.kind === 'unsent' ? 'danger' : 'secondary'} />}</Stack>
          <Stack grow gap="none" style={TEXT_STYLE}>
            <Text variant="body" emphasis="medium" value={said.title} />
            {said.names === undefined ? null : <Text variant="meta" tone="secondary" value={said.names} />}
            {said.detail === undefined ? null : <Text variant="meta" tone="secondary" value={said.detail} />}
          </Stack>
        </Row>
        {sends === undefined ? null : (
          <Row gap="xsmall" align="center" wrap style={ACTIONS_STYLE}>
            {url === undefined ? null : <Button size="small" variant="plain" title={text('plugins.triage.tasks.job.tracker.open', 'Open {place}', { place })}
              onPress={() => { void host.openExternalLink(url); }} />}
            {sends.onSend === undefined ? null : <Button size="small" variant="secondary" disabled={sending} onPress={sends.onSend}
              title={news.kind === 'unknown' ? text('plugins.triage.tasks.job.tracker.send', 'Send again') : text('plugins.triage.tasks.job.tryAgain', 'Try again')} />}
          </Row>
        )}
      </Row>
    </Surface>
  );
}

/** One issue is named by its Task. Several are counted, the job's own among them, and their Tasks stand under the count. */
function noticeWords(place: string, { made, total }: Readonly<{ made: number; total: number }>, news: TriageJobTrackerNews,
  { text, count }: TriageJobWords): Readonly<{ title: string; names?: string; detail?: string }> {
  if (news.kind === 'waiting') return {
    title: text('plugins.triage.tasks.job.tracker.waiting', 'Waiting for your yes'),
    detail: text('plugins.triage.tasks.job.tracker.waitingDetail', 'No issue is made in {place} before that.', { place }),
  };
  const [title] = news.titles;
  const one = news.titles.length === 1 && title !== undefined;
  const many = { count: news.titles.length };
  const names = one ? {} : { names: news.titles.join(' · ') };
  if (news.kind === 'alreadyCopying') {
    const to = news.place;
    if (to !== undefined) return {
      ...names, title: one ? text('plugins.triage.tasks.job.tracker.sentTo', '“{title}” was already sent to {place}', { title, place: to })
        : text('plugins.triage.tasks.job.tracker.sentPartsTo', '{count} issues were already sent to {place}', { ...many, place: to }),
      detail: text('plugins.triage.tasks.job.tracker.sentDetail', 'No answer came yet, so no second issue is made.'),
    };
    return {
      ...names, title: one ? text('plugins.triage.tasks.job.tracker.elsewhere', '“{title}” was already sent elsewhere', { title })
        : text('plugins.triage.tasks.job.tracker.elsewhereParts', '{count} issues were already sent elsewhere', many),
      detail: text('plugins.triage.tasks.job.tracker.elsewhereDetail', 'No answer came from there yet, so no second issue is made.'),
    };
  }
  const making = one ? text('plugins.triage.tasks.job.tracker.making', 'Making the issue for “{title}”', { title })
    : text('plugins.triage.tasks.job.tracker.makingParts', 'Making {count} issues', many);
  if (news.kind === 'unknown') return {
    ...names, title: news.sending === true ? making : one ? text('plugins.triage.tasks.job.tracker.unsure', '“{title}” may already have an issue', { title })
      : text('plugins.triage.tasks.job.tracker.unsureParts', '{count} issues may already be there', many),
    detail: text('plugins.triage.tasks.job.tracker.unsureDetail', '{place} didn’t answer. Look there first, and send it again only if it’s missing.', { place }),
  };
  const missing = news.sending === true ? making : one ? text('plugins.triage.tasks.job.tracker.missing', '“{title}” has no issue yet', { title })
    : text('plugins.triage.tasks.job.tracker.madeOf', '{made} of {total} issues in {place}.', { made, total, place });
  const others = one && made > 0 ? count('tasks.job.tracker.others', made, { one: 'The other one is there.', other: 'The other {count} are there.' }) : undefined;
  if (news.kind === 'unsent') return { ...names, title: missing, ...(others === undefined ? {} : { detail: others }) };
  const refused = news.reason === 'computer' ? text('plugins.triage.tasks.job.tracker.refused.computer', '{place} wasn’t asked: your computer isn’t connected.', { place })
    : news.reason === 'authentication' ? text('plugins.triage.tasks.job.tracker.refused.authentication', '{place} refused it: sign in there again.', { place })
    : news.reason === 'permission' ? text('plugins.triage.tasks.job.tracker.refused.permission', '{place} refused it: your account may not make issues there.', { place })
      : news.reason === 'rateLimit' ? text('plugins.triage.tasks.job.tracker.refused.rateLimit', '{place} refused it: too many at once.', { place })
        : text('plugins.triage.tasks.job.tracker.refused', '{place} refused it.', { place });
  return {
    ...names, title: missing, detail: others === undefined ? refused : `${refused} ${others}`,
  };
}

const WORDS_STYLE = Object.freeze({ flexGrow: 1, flexShrink: 1, flexBasis: 200, minWidth: 0 });
const TEXT_STYLE = Object.freeze({ minWidth: 0 });
const MARK_STYLE = Object.freeze({ width: 16, minHeight: 20, alignItems: 'center' as const, justifyContent: 'center' as const });
const ACTIONS_STYLE = Object.freeze({ marginLeft: 'auto' as const, flexShrink: 1, justifyContent: 'flex-end' as const });
