import * as React from 'react';
import type { TaskList } from '../../../internalTasks/source.js';
import type { TriageDetailRefresh } from '../useTriagePostMutationRow.js';
import { useTriageJobEditing } from './JobEditing.js';
import type { TriageJobModel } from './jobModel.js';
import { useTriageJobWords } from './jobWords.js';
import type { TriageJobYes } from './jobYes.js';
import type { TriageJobRead } from './useTriageJob.js';
import { useTriageJobEdits } from './useTriageJobEdits.js';

/** The job page's card on the Task's own page after its Accept; it stands in the page's seat, so nothing is drawn here. */
export function TriageTaskYesNotice(props: Readonly<{
  job: TriageJobModel; activity: TriageJobRead['activity']; yes: TriageJobYes | null; entryKey: string; lastRead: TaskList | undefined; sourceInstanceId: string; onApplied: TriageDetailRefresh;
}>): null {
  const { yes } = props;
  const { accepted } = useTriageJobEditing(useTriageJobEdits(props.job, props.sourceInstanceId, props.onApplied), useTriageJobWords(props.job), props.job,
    { entryKey: props.entryKey, lastRead: props.lastRead, setRemoved: LEAVES_NOTHING_OUT, activity: props.activity });
  const show = React.useRef(accepted);
  show.current = accepted;
  React.useEffect(() => { if (yes !== null) show.current(yes); }, [yes]);
  return null;
}

/** Nothing is deleted from here. */
const LEAVES_NOTHING_OUT = () => undefined;
