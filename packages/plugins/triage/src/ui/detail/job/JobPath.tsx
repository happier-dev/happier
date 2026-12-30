import * as React from 'react';
import { useDetailPlace, usePluginHostApi } from '@happier-dev/plugin-ui';
import { openTriageLinkedEntry } from '../../navigation/openLinkedEntry.js';
import type { TriageJobTask } from './jobModel.js';

/**
 * Names the Tasks the open one stands inside, outermost first and each opening its page, in the page's bar or title
 * line. Where neither draws a path, the facts under the title already say and open the job.
 */
export function TriageJobPath({ path, job }: Readonly<{ path: readonly TriageJobTask[]; /** The opened one has Tasks of its own. */ job: boolean }>): null {
  const host = usePluginHostApi();
  const place = React.useMemo(() => path.map(task => ({
    key: task.key, label: task.title, onPress: () => { void openTriageLinkedEntry(host, task.ref); },
  })), [host, path]);
  useDetailPlace(place, { ruled: job || place.length > 0 });
  return null;
}
