import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { AgentGlyphSlotMark, AgentIcon } from '@/agents/registry/AgentIcon';
import { resolvePluginUiIconName } from '@/components/plugins/surfaces/iconToken/resolvePluginUiIconToken';
import type { SectionAndCrewIconToken } from '@/components/sessions/organization/sessionSectionIcons';
import { AvatarStack } from '@/components/ui/avatar/AvatarStack';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';

type CrewMarkProps = Readonly<{
  icon?: SectionAndCrewIconToken | null;
  /** The resolved display mark ids in roster order, with the lead first when known. */
  agentIds: readonly (string | null)[];
  size: number;
  /** The card and page head have room for the full stack. Lists use the default icon slot. `cluster`: up to four in a square. `line`: its
   *  different Agents side by side before the names in it, whatever glyph the Crew has. */
  presentation?: 'slot' | 'stack' | 'cluster' | 'line';
  color?: string;
  testID?: string;
}>;

function selectMarkIds(agentIds: CrewMarkProps['agentIds'], count: number): CrewMarkProps['agentIds'] {
  const distinct = new Set<string | null>();
  for (const agentId of agentIds) {
    distinct.add(agentId);
    if (distinct.size === count) return [...distinct];
  }
  const marks = [...distinct];
  // Prefer visibly different marks, then fill the remaining slots in roster order.
  for (const agentId of agentIds) {
    if (marks.length === count) break;
    if (!distinct.delete(agentId)) marks.push(agentId);
  }
  return marks;
}

/** A Crew's chosen glyph or its agents' marks, in the same leading box as an Agent or icon. */
export function CrewMark({ icon, agentIds, size, presentation = 'slot', color, testID }: CrewMarkProps) {
  if (presentation === 'line') {
    const known = [...new Set(agentIds)].filter(agentId => agentId !== null).slice(0, 3);
    return known.length === 0 ? null : <View testID={testID} aria-hidden style={styles.line}>
      {known.map(agentId => <AgentIcon key={agentId} agentId={agentId} size={size} color={color} />)}
    </View>;
  }
  // Agents nobody can name yet say nothing; one crew glyph does.
  if (icon || agentIds.every(agentId => agentId === null)) {
    return <Icon name={icon ? resolvePluginUiIconName(icon) : 'users'} size={size} color={color} testID={testID} />;
  }

  if (presentation === 'stack') {
    const marks = selectMarkIds(agentIds, 3);
    const overflow = agentIds.length - marks.length;
    return (
      <View testID={testID} aria-hidden style={styles.stack}>
        <AvatarStack size={size} entries={marks.map((agentId, index) => ({
          key: `${agentId ?? 'unknown'}:${index}`,
          content: <View style={[styles.disc, { width: size, height: size, borderRadius: size / 2 }]}>
            <AgentIcon agentId={agentId} size={size * 0.75} color={color} />
          </View>,
        }))} />
        {overflow > 0 ? <Text variant="meta" style={styles.overflow}>{`+${overflow}`}</Text> : null}
      </View>
    );
  }

  if (presentation === 'cluster' && agentIds.length > 1) {
    const disc = Math.round(size * 0.56);
    return (
      <View testID={testID} aria-hidden style={[styles.slot, { width: size, height: size }]}>
        {agentIds.slice(0, 4).map((agentId, index) => (
          <View key={`${agentId ?? 'unknown'}:${index}`} style={[styles.disc, styles.clusterDisc,
            { width: disc, height: disc, borderRadius: disc / 2 }, index < 2 ? { top: 0 } : { bottom: 0 }, index % 2 === 0 ? { start: 0 } : { end: 0 }]}>
            <AgentIcon agentId={agentId} size={Math.round(disc * 0.62)} color={color} />
          </View>
        ))}
      </View>
    );
  }

  const marks = selectMarkIds(agentIds, 2);
  return (
    <View testID={testID} aria-hidden style={[styles.slot, { width: size, height: size }]}>
      {marks.length === 1 ? (
        <AgentGlyphSlotMark agentId={marks[0] ?? null} slotPx={size} color={color} />
      ) : marks.map((agentId, index) => (
        <View key={`${agentId ?? 'unknown'}:${index}`} style={index === 0 ? styles.top : styles.bottom}>
          <AgentIcon agentId={agentId} size={size * 0.56} color={color} />
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  slot: { position: 'relative', flexShrink: 0 },
  top: { position: 'absolute', top: 0, start: 0 },
  bottom: { position: 'absolute', bottom: 0, end: 0 },
  stack: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
  line: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4, flexShrink: 0 },
  disc: { alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.surface.base },
  clusterDisc: { position: 'absolute', borderWidth: 1, borderColor: theme.colors.border.default },
  overflow: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
}));
