import * as React from 'react';
import { HappierBreadcrumb, Text, usePluginHostApi, usePluginTranslation } from '@happier-dev/plugin-ui';
import { openTriageLinkedEntry } from '../../navigation/openLinkedEntry.js';
import type { TriageJobTask } from './jobModel.js';

export const TRIAGE_JOB_PATH_TEST_ID_V1 = 'triage-job-path';

/** The Tasks the open one stands inside, outermost first, each opening its page; it stands beside the open one's own title. */
export function TriageJobPath({ path }: Readonly<{ path: readonly TriageJobTask[] }>): React.ReactElement | null {
  const host = usePluginHostApi();
  const text = usePluginTranslation();
  return path.length === 0 ? null : (
    <HappierBreadcrumb testID={TRIAGE_JOB_PATH_TEST_ID_V1} accessibilityLabel={text('plugins.triage.tasks.job.path', 'Stands inside')}
      items={path.map(task => ({ key: task.key, label: task.title, onPress: () => { void openTriageLinkedEntry(host, task.ref); } }))}
      separator={<Text variant="body" tone="muted" value="/" />}
      renderLabel={item => <Text variant="body" emphasis="medium" tone="secondary" value={item.label} numberOfLines={1} />} />
  );
}
