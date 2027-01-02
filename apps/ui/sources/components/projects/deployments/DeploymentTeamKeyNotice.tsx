import * as React from 'react';

import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { t } from '@/text';

/** Tells the owner of a Team Environment's deploy key that so far only they can deploy, and leads to letting the Team use it. */
export function DeploymentTeamKeyNotice(props: Readonly<{
  testID: string;
  /** `inline` inside a sheet's section. */
  placement?: 'inline';
  disabled?: boolean;
  onLetTeamUse: () => void;
}>) {
  return <AttentionBanner testID={props.testID} tone="neutral" placement={props.placement}
    title={t('projects.deployments.platformLink.teamKeyOnlyYou')}
    description={t('projects.deployments.platformLink.teamKeyOnlyYouBody')}
    action={{ label: t('shareSheet.credentials.levels.canUse'), disabled: props.disabled, onPress: props.onLetTeamUse }} />;
}

/** The share came after linking, and a link keeps the key as it was linked. */
export function DeploymentTeamKeyRelinkNotice(props: Readonly<{ testID: string; platform: string; onUnlink: (() => void) | null }>) {
  return <AttentionBanner testID={props.testID} tone="neutral"
    title={t('projects.deployments.platformLink.teamKeyRelink', { platform: props.platform })}
    description={t('projects.deployments.platformLink.teamKeyRelinkBody', { platform: props.platform })}
    action={props.onUnlink ? { label: t('projects.deployments.unlinkAction'), onPress: props.onUnlink } : null} />;
}
