import * as React from 'react';

import { useCurrentUiContextCommandBridge } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { openNewBotChooser } from '@/components/sessions/bots/newBot/openNewBotChooser';
import { AGENT_INPUT_QUIET_ICON_SIZE_PX } from '@/components/sessions/agentInput/components/agentInputChromeStyles';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { t } from '@/text';

/** Back from a Bot's draft to the window it was chosen in; the draft keeps what was written. */
export function AllBotsAction() {
  const Bridge = useCurrentUiContextCommandBridge();
  return (
    <IconButton testID="bot-draft-all-bots" iconName="arrow-left" variant="plain" tooltipPlacement="top" size={AGENT_INPUT_QUIET_ICON_SIZE_PX}
      accessibilityLabel={t('botTemplates.allBots')} tooltip={t('botTemplates.allBots')} onPress={() => openNewBotChooser(Bridge)} />
  );
}
