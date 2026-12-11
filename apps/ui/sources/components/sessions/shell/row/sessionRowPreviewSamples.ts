import type { SessionRowLayoutSlot } from '@happier-dev/protocol/account/settings/accountSettings';
import type { IconName } from '@/components/ui/icons/Icon';
import type { WorkStatusPresentation } from '@/components/work/status/resolveWorkStatusTone';
import { t } from '@/text';
import { formatShortRelativeTimeAt } from '@/utils/time/formatShortRelativeTime';

export type SessionRowSamplePartSlot = Exclude<
  SessionRowLayoutSlot,
  'title' | 'spacer' | 'status'
>;

/** What one slot of a sample Session says: a value as a real row would show it, with its glyph where the real row has one. */
export type SessionRowSamplePart = Readonly<{ text: string; icon?: IconName }>;

/**
 * A static, realistic Session for the layout editor to draw the draft with (no subscriptions, no RPCs). A slot the
 * sample has nothing for draws nothing, exactly as a real row does, so the samples differ in what each line holds.
 */
export type SessionRowPreviewSample = Readonly<{
  title: string;
  status: WorkStatusPresentation;
  /** A calm row's age takes the status slot, as on the real list. */
  age?: string;
  parts: Readonly<
    Partial<Record<SessionRowSamplePartSlot, SessionRowSamplePart>>
  >;
}>;

const SAMPLE_NOW_MS = 1_800_000_000_000;
const HOUR_MS = 3_600_000;

/**
 * Three Sessions that carry the states a row must hold: working, needing the person with a pull request and changes,
 * and finished with its age. Values that are names, counts or diffs read the same in every language; the prose is
 * translated.
 */
export function resolveSessionRowPreviewSamples(): readonly SessionRowPreviewSample[] {
  return [
    {
      title: t('sessionRowLayout.sampleWorkingTitle'),
      status: {
        state: 'thinking',
        bucket: 'working',
        tone: 'neutral',
        word: t('workStatus.buckets.working'),
        attentionType: null,
        glyph: 'refresh',
      },
      parts: {
        currentWork: { text: t('sessionRowLayout.sampleWorkingNow') },
        progress: { text: '3/7' },
        project: { text: 'happier' },
        machine: { text: 'MacBook Pro' },
        branch: { text: 'fix/settings-remount', icon: 'git-branch' },
        engine: { text: 'opus-5.5' },
        changes: { text: '+118 −21' },
        latestMessage: { text: t('sessionRowLayout.sampleWorkingMessage') },
      },
    },
    {
      title: t('sessionRowLayout.sampleApprovalTitle'),
      status: {
        state: 'waiting_for_approval',
        bucket: 'needs_you',
        tone: 'attention',
        word: t('workStatus.buckets.needs_you'),
        attentionType: 'approval',
        glyph: 'refresh',
      },
      parts: {
        currentWork: { text: t('sessionRowLayout.sampleApprovalNow') },
        progress: { text: '9/24' },
        project: { text: 'happier' },
        machine: { text: 'dev-box' },
        branch: { text: 'fix/reconnect-backoff', icon: 'git-branch' },
        engine: { text: 'codex-5' },
        pullRequest: { text: '#2481', icon: 'git-pull-request' },
        changes: { text: '+64 −12' },
      },
    },
    {
      title: t('sessionRowLayout.sampleFinishedTitle'),
      status: {
        state: 'finished',
        bucket: 'finished',
        tone: 'neutral',
        word: t('workStatus.buckets.finished'),
        attentionType: null,
      },
      age: formatShortRelativeTimeAt(
        SAMPLE_NOW_MS - 2 * HOUR_MS,
        SAMPLE_NOW_MS,
      ),
      parts: {
        project: { text: 'happier' },
        machine: { text: 'MacBook Pro' },
        branch: { text: 'release/0.3', icon: 'git-branch' },
        pullRequest: { text: '#2476', icon: 'git-pull-request' },
        changes: { text: '+412 −96' },
        latestMessage: { text: t('sessionRowLayout.sampleFinishedMessage') },
      },
    },
  ];
}
