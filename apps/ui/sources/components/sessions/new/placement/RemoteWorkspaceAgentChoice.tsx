import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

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
      },
    ],
    [props.controllerName],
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
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    columnGap: theme.space.s8,
    flexShrink: 0,
  },
  label: { ...Typography.variant('meta'), color: theme.colors.text.secondary, flexShrink: 0 },
}));
