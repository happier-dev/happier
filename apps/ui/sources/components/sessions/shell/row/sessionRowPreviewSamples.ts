import type { SessionRowLayoutSlot } from '@happier-dev/protocol/account/settings/accountSettings';
import type { IconName } from '@/components/ui/icons/Icon';
import type { WorkStatusPresentation } from '@/components/work/status/resolveWorkStatusTone';
import { t } from '@/text';
import type { SessionListRowContextPresentation } from '../sessionListRowViewModels';
import type { SessionRowProgress } from './SessionRowReportsChip';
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
  progress?: SessionRowProgress;
  pullRequest?: NonNullable<SessionListRowContextPresentation['pullRequest']>;
  changes?: NonNullable<SessionListRowContextPresentation['changes']>;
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
      progress: { done: 3, total: 7, dim: false, complete: false },
      changes: { changedFiles: 4, linesAdded: 118, linesRemoved: 21 },
      parts: {
        currentWork: { text: t('sessionRowLayout.sampleWorkingNow') },
        project: { text: 'happier' },
        machine: { text: 'MacBook Pro' },
        branch: { text: 'fix/settings-remount', icon: 'git-branch' },
        engine: { text: 'opus-5.5' },
        agents: { text: t('sessionCompanion.sections.agentsCount', { count: 3 }), icon: 'robot' },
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
      progress: { done: 9, total: 24, label: 'QA', dim: true, complete: false },
      pullRequest: { number: 2481, state: 'open', checks: 'failure' },
      changes: { changedFiles: 3, linesAdded: 64, linesRemoved: 12 },
      parts: {
        currentWork: { text: t('sessionRowLayout.sampleApprovalNow') },
        project: { text: 'happier' },
        machine: { text: 'dev-box' },
        branch: { text: 'fix/reconnect-backoff', icon: 'git-branch' },
        engine: { text: 'codex-5' },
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
      pullRequest: { number: 2476, state: 'merged', checks: 'success' },
      changes: { changedFiles: 9, linesAdded: 412, linesRemoved: 96 },
      parts: {
        project: { text: 'happier' },
        machine: { text: 'MacBook Pro' },
        branch: { text: 'release/0.3', icon: 'git-branch' },
        latestMessage: { text: t('sessionRowLayout.sampleFinishedMessage') },
      },
    },
  ];
}
