import * as React from 'react';
import { HappierBreadcrumb, Text, useDetailPlace, usePluginHostApi, usePluginTranslation } from '@happier-dev/plugin-ui';
import { openTriageLinkedEntry } from '../../navigation/openLinkedEntry.js';
import type { TriageJobTask } from './jobModel.js';

export const TRIAGE_JOB_PATH_TEST_ID_V1 = 'triage-job-path';

/**
 * The Tasks the open one stands inside, outermost first, each opening its page: after Back in a phone's bar, else above
 * the open one's own title.
 */
export function TriageJobPath({ path }: Readonly<{ path: readonly TriageJobTask[] }>): React.ReactElement | null {
  const host = usePluginHostApi();
  const text = usePluginTranslation();
  const place = React.useMemo(() => path.map(task => ({
    key: task.key, label: task.title, onPress: () => { void openTriageLinkedEntry(host, task.ref); },
  })), [host, path]);
  const inBar = useDetailPlace(place);
  return path.length === 0 || inBar ? null : (
    <HappierBreadcrumb testID={TRIAGE_JOB_PATH_TEST_ID_V1} accessibilityLabel={text('plugins.triage.tasks.job.path', 'Stands inside')}
      items={place}
      separator={<Text variant="body" tone="muted" value="/" />}
      renderLabel={item => <Text variant="body" emphasis="medium" tone="secondary" value={item.label} numberOfLines={1} />} />
  );
}
