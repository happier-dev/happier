import * as React from 'react';
import type { CustomModalInjectedProps } from '@/modal/types';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { t } from '@/text';
import { presentShareSheet, type ShareSheetAnchor } from '../presentShareSheet';
import type { TaskShareSheetProps } from './TaskShareSheet';

const LazyTaskShareSheet = retryableLazy(async () => ({
  default: (await import('./TaskShareSheet')).TaskShareSheet,
}));

type TaskShareModalProps = CustomModalInjectedProps &
  Omit<TaskShareSheetProps, 'onRequestClose' | 'presentation'>;

function TaskShareModal(props: TaskShareModalProps): React.ReactElement {
  const { onClose, setChrome: _setChrome, ...sheet } = props;
  return (
    <React.Suspense fallback={null}>
      <LazyTaskShareSheet {...sheet} presentation="full" onRequestClose={onClose} />
    </React.Suspense>
  );
}

/** The one share action for a task: popover from its Share control on wide layouts, a sheet on a phone. */
export function showTaskShareSheet(
  params: Omit<TaskShareSheetProps, 'onRequestClose' | 'presentation'> &
    Readonly<{
      title: string;
      anchor?: ShareSheetAnchor;
    }>,
): void {
  const { title, anchor, ...sheet } = params;
  presentShareSheet({
    component: TaskShareModal,
    props: sheet,
    testID: 'task-share-modal',
    title: t('shareSheet.tasks.shareTitle', { name: title }),
    ...(anchor ? { anchor } : {}),
  });
}
