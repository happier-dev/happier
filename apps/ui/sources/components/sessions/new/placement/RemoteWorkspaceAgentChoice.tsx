import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { AgentControllerWorkspaceSupport } from '@/agents/backendCatalog/currentAgentCapabilities';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

type AgentLocation = 'workspace' | 'controller';

/**
 * "Run the agent: In the workspace · On <controller>" (lab remote-ws-agent-1209): the in-place outcome line's lead.
 * Two short options, so both stay visible as a compact segmented value choice.
 */
export function RemoteWorkspaceAgentChoice(
  props: Readonly<{
    testID: string;
    controllerName: string;
    agent: AgentLocation;
    onSelect: (agent: AgentLocation) => void;
    controllerAgent: AgentControllerWorkspaceSupport;
  }>,
) {
  const label = t('newSession.remoteWorkspaceWhere.runTheAgent');
  const tabs = React.useMemo(
    () => [
      {
        id: 'workspace' as const,
        label: t('newSession.remoteWorkspaceWhere.agentInWorkspace'),
      },
      {
        id: 'controller' as const,
        label: t('newSession.remoteWorkspaceWhere.agentOnController', {
          machine: props.controllerName,
        }),
        ...(props.controllerAgent !== 'available' ? {
          disabled: true,
          unavailableReason: props.controllerAgent === 'unavailable'
            ? t('newSession.remoteWorkspaceWhere.agentControllerUnavailable')
            : t('common.unavailable'),
        } : {}),
      },
    ],
    [props.controllerName, props.controllerAgent],
  );
  return (
    <View testID={props.testID} style={styles.row}>
      <Text style={styles.label} importantForAccessibility="no">
        {label}
      </Text>
      <SegmentedTabBar<AgentLocation>
        tabs={tabs}
        activeTabId={props.agent}
        onSelectTab={(next) => {
          if (next !== props.agent) props.onSelect(next);
        }}
        compact
        // Inline in a sentence there is no row width to share: each option hugs its words.
        segmentSizing="content"
        role="radiogroup"
        accessibilityLabel={label}
        testIDPrefix={props.testID}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // On a phone the choice drops under "Run the agent" and a long Machine name wraps inside its option (a value
  // choice never cuts a name), so the line never runs past the field.
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: theme.space.s8,
    rowGap: theme.space.s4,
    flexShrink: 1,
    minWidth: 0,
    maxWidth: '100%',
  },
  label: { ...Typography.variant('meta'), color: theme.colors.text.secondary, flexShrink: 0 },
}));
