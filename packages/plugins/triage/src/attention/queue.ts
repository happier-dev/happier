import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { readTriageConfiguredSourceDisplayLabelV1, triageTaskStatusCategoryV1, type TriageConfiguredSourceInstanceV1 } from '@happier-dev/triage-protocol/v1';

import { assembleTriageListPass, createTriageListEntriesDeps, type TriageListEntriesDepsV1 } from '../actions/listEntries.js';
import { renderSourceQualifiedId } from '../corpus/identity/components.js';
import { TRIAGE_LIST_DEFAULT_LENS_V1 } from '../projection/listWindow.js';
import { planTriageTaskViewInventoryV1 } from '../ui/list/viewInventory.js';

type NoticeActivity = NonNullable<Parameters<PluginInvocationContext['services']['notifications']['send']>[0]['noticeActivity']>;
type TriageQueue = Omit<Extract<NoticeActivity, { kind: 'triage' }>, 'kind' | 'sourceLabel'>;

/** Read a bounded Tasks window through the same aggregate reader and fold as the Latest · Tasks widget. */
export async function readTriageAttentionQueue(
  context: Pick<PluginInvocationContext, 'services' | 'signal' | 'requestId'>,
  readSourceSnapshot?: TriageListEntriesDepsV1['readSourceSnapshot'],
): Promise<TriageQueue | undefined> {
  try {
    const { order, limit } = TRIAGE_LIST_DEFAULT_LENS_V1;
    const { window, admittedSources } = await assembleTriageListPass(
      { v: 1, sources: { kind: 'allConfigured' }, order, limit, includeConfiguredScope: false },
      { ...createTriageListEntriesDeps(context, { taskOnly: true }), ...(readSourceSnapshot && { readSourceSnapshot }) },
    );
    const tasks = planTriageTaskViewInventoryV1(source => admittedSources.get(renderSourceQualifiedId(source))?.descriptor.kinds);
    let outstanding = 0;
    const titles: string[] = [];
    for (const { content, entryRef } of window.rows) {
      if (!content || !content.outcome.viewer.involvement.includes('assignee') || !tasks.includesKind(entryRef)) continue;
      const { state, title } = content.outcome.snapshot;
      const category = triageTaskStatusCategoryV1(state);
      if (category === 'completed' || category === 'canceled') continue;
      outstanding += 1;
      // The head and two visible tail lines are all the system surfaces show.
      if (titles.length < 3 && title.length > 0) titles.push(title);
    }
    const [headTitle, ...tailTitles] = titles;
    return {
      outstanding,
      ...(window.coverage === 'partial' && { partial: true }),
      ...(headTitle && { headTitle }),
      ...(tailTitles.length > 0 && { tailTitles }),
    };
  } catch (error) {
    if (context.signal.aborted) throw error;
    // Queue availability is independent of delivery of the source's notice.
    context.services.logger.warn('Triage task queue unavailable');
    return undefined;
  }
}

export async function buildTriageQueueNoticeActivity(
  instance: TriageConfiguredSourceInstanceV1,
  resolved: boolean,
  readQueue: () => Promise<TriageQueue | undefined>,
  activity?: NoticeActivity,
): Promise<NoticeActivity> {
  if (activity?.kind === 'review') return activity;
  return {
    kind: 'triage',
    sourceLabel: activity?.sourceLabel ?? readTriageConfiguredSourceDisplayLabelV1(instance),
    ...(resolved ? undefined : await readQueue()),
  };
}
