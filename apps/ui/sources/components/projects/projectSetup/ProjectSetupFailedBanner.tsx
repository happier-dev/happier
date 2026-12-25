import * as React from 'react';

import { useProjectCommandOutputOpener } from '@/components/inbox/actionOperations/projectCommandOutputHost';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import type { ActionOperationProjection } from '@/sync/domains/actionOperations/actionOperationSelectors';
import { t } from '@/text';

/** A setup that failed, with its output one press away (lab `s-scripts` STATES 6), in Scripts and in the Session that answered it. */
export function ProjectSetupFailedBanner(props: Readonly<{ operation: ActionOperationProjection; machineName: string; testID: string }>) {
  const output = useProjectCommandOutputOpener(props.operation);
  const name = t('projects.scripts.setup.title');
  return (
    <AttentionBanner
      testID={`${props.testID}.failed`}
      tone="danger"
      title={t('projects.scripts.setup.failed')}
      action={{ label: t('projects.scripts.setup.openOutput'), testID: `${props.testID}.openOutput`,
        onPress: () => { void output.open(props.operation, { title: `${name} · ${props.machineName}`, name }); } }}
    />
  );
}
