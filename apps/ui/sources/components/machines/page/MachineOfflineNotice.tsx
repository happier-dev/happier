import * as React from 'react';
import type { HappierBannerPoint } from '@happier-dev/plugin-ui/presentation';

import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import type { IconName } from '@/components/ui/icons/Icon';
import { t } from '@/text';

/** The CLI commands the machine page's recovery lines name; commands are never translated, so they are matched literally. */
export const MACHINE_OFFLINE_HELP_COMMANDS = ['happier daemon status', 'happier self update'] as const;

/**
 * What an offline Machine means on one tab of its page, in the one form every tab uses (lab `rv` OS 3: a quiet
 * banner above what the machine last reported). The page header's presence already says the machine is offline
 * ("Offline · Oct 13"), so this never says it again: its title is what that means here ("Its storage shows here
 * when it's back."), and Try again, when the tab can retry, sits at its end.
 */
export function MachineOfflineNotice(
  props: Readonly<{
    testID: string;
    title: string;
    /** What it means here; a line naming commands keeps them apart so they read as code (the Overview's way back). */
    description?: string | HappierBannerPoint;
    /** The Overview's banner names the machine as offline and leads with the warning glyph (lab b6). */
    iconName?: IconName;
    retry?: Readonly<{
      onPress: () => void;
      loading?: boolean;
      testID?: string;
    }> | null;
  }>,
) {
  const { retry } = props;
  return (
    <AttentionBanner
      testID={props.testID}
      tone="neutral"
      title={props.title}
      {...(props.iconName ? { iconName: props.iconName } : {})}
      {...(props.description ? { description: props.description } : {})}
      action={
        retry
          ? {
              label: t('machineVitals.states.tryAgain'),
              ...(retry.testID ? { testID: retry.testID } : {}),
              onPress: retry.onPress,
              loading: retry.loading === true,
              disabled: retry.loading === true,
            }
          : null
      }
    />
  );
}
