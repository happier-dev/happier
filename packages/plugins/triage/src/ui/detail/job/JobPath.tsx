import * as React from 'react';
import { Text, useDetailPlace, usePluginHostApi } from '@happier-dev/plugin-ui';
import { HappierBreadcrumb } from '@happier-dev/plugin-ui/components';
import { openTriageLinkedEntry } from '../../navigation/openLinkedEntry.js';
import type { TriageJobTask } from './jobModel.js';

/**
 * Names the Tasks the open one stands inside, outermost first and each opening its page, in the page's bar or title
 * line. Where neither draws a path, the facts under the title already say and open the job.
 */
export function TriageJobPath({ path, job, fallback = false }: Readonly<{ path: readonly TriageJobTask[]; /** The opened one has Tasks of its own. */ job: boolean; fallback?: boolean }>): React.ReactElement | null {
  const host = usePluginHostApi();
  const place = React.useMemo(() => path.map(task => ({
    key: task.key, label: task.title, onPress: () => { void openTriageLinkedEntry(host, task.ref); },
  })), [host, path]);
  const hosted = useDetailPlace(place, { ruled: job || place.length > 0 });
  return hosted || !fallback || place.length === 0 ? null : (
    <HappierBreadcrumb items={place}
      separator={<Text variant="meta" tone="secondary" value="/" />}
      renderLabel={item => <Text variant="meta" tone="secondary" value={item.label} numberOfLines={1} />} />
  );
}
