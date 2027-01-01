import * as React from 'react';
import { Button, Icon, Row, Stack, Surface, Text, usePluginHostApi } from '@happier-dev/plugin-ui';
import { PieceMark } from '@happier-dev/plugin-ui/components';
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
  const { made = 0 } = copy;
  // A source that is no longer there has no name.
  const place = copy.place || text('plugins.triage.surface.detail.sourceFallback', 'the source');
  const sends = news.kind === 'refused' || news.kind === 'unknown' ? news : undefined;
  const sending = sends?.sending === true;
  const url = news.kind === 'unknown' ? news.url : undefined;
  const said = noticeWords(place, made, news, words);
  return (
    <Surface tone="inset" padding="small" announce="status" testID={`${TRIAGE_JOB_TRACKER_TEST_ID_V1}-${news.kind}`}>
      <Row gap="small" align="center" justify="space-between" wrap>
        <Row gap="small" align="flex-start" style={WORDS_STYLE}>
          <Stack style={MARK_STYLE}>{sending ? <PieceMark state="working" size={16} />
            : <Icon size="small" name={news.kind === 'waiting' ? 'waiting' : 'failure'} tone={news.kind === 'refused' ? 'danger' : 'secondary'} />}</Stack>
          <Stack grow gap="none" style={TEXT_STYLE}>
            <Text variant="body" emphasis="medium" value={said.title} />
            <Text variant="meta" tone="secondary" value={said.detail} />
          </Stack>
        </Row>
        {sends === undefined ? null : (
          <Row gap="xsmall" align="center" wrap style={ACTIONS_STYLE}>
            {url === undefined ? null : <Button size="small" variant="plain" title={text('plugins.triage.tasks.job.tracker.open', 'Open {place}', { place })}
              onPress={() => { void host.openExternalLink(url); }} />}
            {sends.onSend === undefined ? null : <Button size="small" variant="secondary" disabled={sending} onPress={sends.onSend}
              title={news.kind === 'refused' ? text('plugins.triage.tasks.job.tryAgain', 'Try again') : text('plugins.triage.tasks.job.tracker.send', 'Send again')} />}
          </Row>
        )}
      </Row>
    </Surface>
  );
}

function noticeWords(place: string, made: number, news: TriageJobTrackerNews, { text, count }: TriageJobWords): Readonly<{ title: string; detail: string }> {
  if (news.kind === 'waiting') return {
    title: text('plugins.triage.tasks.job.tracker.waiting', 'Waiting for your yes'),
    detail: text('plugins.triage.tasks.job.tracker.waitingDetail', 'No issue is made in {place} before that.', { place }),
  };
  const [title] = news.titles;
  const one = news.titles.length === 1 && title !== undefined;
  const many = { count: news.titles.length };
  if (news.kind === 'alreadyCopying') {
    const to = news.place;
    if (to !== undefined) return {
      title: one ? text('plugins.triage.tasks.job.tracker.sentTo', '“{title}” was already sent to {place}', { title, place: to })
        : text('plugins.triage.tasks.job.tracker.sentPartsTo', '{count} parts were already sent to {place}', { ...many, place: to }),
      detail: text('plugins.triage.tasks.job.tracker.sentDetail', 'No answer came yet, so no second issue is made.'),
    };
    return {
      title: one ? text('plugins.triage.tasks.job.tracker.elsewhere', '“{title}” was already sent elsewhere', { title })
        : text('plugins.triage.tasks.job.tracker.elsewhereParts', '{count} parts were already sent elsewhere', many),
      detail: text('plugins.triage.tasks.job.tracker.elsewhereDetail', 'No answer came from there yet, so no second issue is made.'),
    };
  }
  const making = one ? text('plugins.triage.tasks.job.tracker.making', 'Making the issue for “{title}”', { title })
    : text('plugins.triage.tasks.job.tracker.makingParts', 'Making {count} issues', many);
  if (news.kind === 'unknown') return {
    title: news.sending === true ? making : one ? text('plugins.triage.tasks.job.tracker.unsure', '“{title}” may already have an issue', { title })
      : text('plugins.triage.tasks.job.tracker.unsureParts', '{count} parts may already have an issue', many),
    detail: text('plugins.triage.tasks.job.tracker.unsureDetail', '{place} didn’t answer. Look there first, and send it again only if it’s missing.', { place }),
  };
  const refused = news.reason === 'computer' ? text('plugins.triage.tasks.job.tracker.refused.computer', '{place} wasn’t asked: your computer isn’t connected.', { place })
    : news.reason === 'authentication' ? text('plugins.triage.tasks.job.tracker.refused.authentication', '{place} refused it: sign in there again.', { place })
    : news.reason === 'permission' ? text('plugins.triage.tasks.job.tracker.refused.permission', '{place} refused it: your account may not make issues there.', { place })
      : news.reason === 'rateLimit' ? text('plugins.triage.tasks.job.tracker.refused.rateLimit', '{place} refused it: too many at once.', { place })
        : text('plugins.triage.tasks.job.tracker.refused', '{place} refused it.', { place });
  return {
    title: news.sending === true ? making : one ? text('plugins.triage.tasks.job.tracker.missing', '“{title}” has no issue yet', { title })
      : text('plugins.triage.tasks.job.tracker.missingParts', '{count} parts have no issue yet', many),
    detail: made === 0 ? refused : `${refused} ${count('tasks.job.tracker.others', made, { one: 'The other one is there.', other: 'The other {count} are there.' })}`,
  };
}

const WORDS_STYLE = Object.freeze({ flexGrow: 1, flexShrink: 1, flexBasis: 200, minWidth: 0 });
const TEXT_STYLE = Object.freeze({ minWidth: 0 });
const MARK_STYLE = Object.freeze({ width: 16, minHeight: 20, alignItems: 'center' as const, justifyContent: 'center' as const });
const ACTIONS_STYLE = Object.freeze({ marginLeft: 'auto' as const, flexShrink: 1, justifyContent: 'flex-end' as const });
