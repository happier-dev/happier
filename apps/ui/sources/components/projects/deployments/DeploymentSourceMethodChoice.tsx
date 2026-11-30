import * as React from 'react';
import type { DeploymentSourceMethodV1 } from '@happier-dev/deployments/contracts/v1';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { t } from '@/text';

/** A deploy intent's explicit source method, offered by its runtime target descriptor. */
export function DeploymentSourceMethodChoice(props: Readonly<{
  methods: readonly DeploymentSourceMethodV1[];
  value: DeploymentSourceMethodV1;
  onChange: (value: DeploymentSourceMethodV1) => void;
  disabled?: boolean;
  testID: string;
  /** `false` where the host's outcome line already says what the choice does (Deploy an app's Setup card, lab dt12). */
  describe?: boolean;
}>) {
  const describe = props.describe !== false;
  if (props.methods.length < 2) return null;
  return <SegmentedChoiceItem
    testID={props.testID}
    title={t('projects.deployments.platformLink.sourceMethod')}
    value={props.value}
    onChange={props.onChange}
    disabled={props.disabled}
    options={props.methods.map(id => id === 'upload'
      ? { id, label: t('projects.deployments.platformLink.upload'), ...(describe ? { description: t('projects.deployments.platformLink.uploadBody') } : {}) }
      : { id, label: t('projects.deployments.platformLink.gitIntegration'), ...(describe ? { description: t('projects.deployments.platformLink.gitIntegrationBody') } : {}) })}
  />;
}
