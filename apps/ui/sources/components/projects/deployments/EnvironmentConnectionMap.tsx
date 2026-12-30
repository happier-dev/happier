import * as React from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable, resolveHappierTreeConnector } from '@happier-dev/plugin-ui/presentation';

import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { StatusWord } from '@/components/ui/status/StatusPill';
import { MiddleEllipsisText } from '@/components/ui/text/MiddleEllipsisText';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import type { DeploymentConnection, DeploymentConnectionGroups } from './deploymentConnections';
import type { DomainAttention } from './deploymentDomainAttention';

const ID = 'project-deployments.environment.map';
/** Narrower than this, the three columns would cut every name: the links then run down instead of across. */
const COLUMNS_MIN_WIDTH = 640;

export type ConnectionMapNode = Readonly<{
  title: string;
  /** What it is, beside its name (a database's engine). */
  detail?: string;
  glyph: IconName;
  /** The state as its owner says it, drawn at the node's end, and the same words for a screen reader. */
  state?: React.ReactNode;
  stateLabel?: string;
  onPress: (() => void) | null;
}>;

/**
 * How visitors reach the app and what it stands on (lab `connMap`): addresses, the services on their computer, and the
 * volumes, databases and Environments they use. Only declared links are drawn. Each link belongs to one service or to
 * the whole Environment, so a service and its links are one line and the map needs no layout engine: the shared tree
 * connector draws the lines, and where the columns would not fit the same links run down.
 */
export const EnvironmentConnectionMap = React.memo(function EnvironmentConnectionMap(props: Readonly<{
  groups: DeploymentConnectionGroups;
  machines: readonly Readonly<{ id: string; name: string; onPress: () => void }>[];
  service: (name: string, database: DeploymentConnection | null) => ConnectionMapNode;
  /** What an address says beside its name: the one path it serves, and what needs a look. */
  addressFacts: (address: DeploymentConnection) => Readonly<{ path: string | null; attention: DomainAttention | null }>;
  use: (edge: DeploymentConnection) => ConnectionMapNode;
  onOpen: (edge: DeploymentConnection) => void;
  /** Addresses are still being read: their column keeps its place. */
  addressesPending: boolean;
  /** Some links are not known. */
  partial: boolean;
  phone: boolean;
}>) {
  const { groups } = props;
  const [width, setWidth] = React.useState<number | null>(null);
  const onLayout = React.useCallback((event: LayoutChangeEvent) => setWidth(Math.round(event.nativeEvent.layout.width)), []);
  const down = width === null ? props.phone : width < COLUMNS_MIN_WIDTH;
  const hasAddresses = props.addressesPending || groups.addresses.length > 0 || groups.services.some(row => row.addresses.length > 0);
  const hasVolumes = groups.services.some(row => row.volumes.length > 0);

  const address = (edge: DeploymentConnection, service: string | null) => {
    const { path, attention } = props.addressFacts(edge);
    return <MapNode testID={`${ID}.address:${edge.id}`} mono plain
      label={[edge.resource, path, attention?.label, service].filter(Boolean).join(', ')}
      node={{ title: edge.resource, glyph: 'globe', onPress: () => props.onOpen(edge) }}
      under={path || attention ? <>
        {path ? <Text variant="meta" numberOfLines={1} style={styles.quiet}>{path}</Text> : null}
        {attention ? <StatusWord size="meta" variant={attention.variant} label={attention.label} /> : null}
      </> : null} />;
  };
  const volume = (edge: DeploymentConnection) => <MapNode testID={`${ID}.volume:${edge.id}`} mono plain
    label={t('projects.deployments.overviewStatus.serviceStores', { paths: edge.resource })}
    node={{ title: edge.resource, glyph: 'folder', onPress: () => props.onOpen(edge) }} />;
  const service = (row: DeploymentConnectionGroups['services'][number]) => {
    const node = props.service(row.service, row.database);
    return <MapNode testID={`${ID}.service:${row.service}`} node={node} stacked={!down && hasVolumes}
      label={[node.title, node.detail, node.stateLabel,
        row.addresses.length ? t('projects.deployments.overviewStatus.serviceServes', { hosts: row.addresses.map(edge => edge.resource).join(', ') }) : null,
        row.volumes.length ? t('projects.deployments.overviewStatus.serviceStores', { paths: row.volumes.map(edge => edge.resource).join(', ') }) : null,
      ].filter(Boolean).join(', ')} />;
  };
  const use = (edge: DeploymentConnection) => {
    const node = props.use(edge);
    return <MapNode testID={`${ID}.use:${edge.id}`} node={node} plain
      label={[node.title, node.detail].filter(Boolean).join(', ')} />;
  };
  const machines = props.machines.length > 0 ? (
    <View style={[styles.machines, !down && styles.machinesInFrame]}>
      {props.machines.map(machine => <MapNode key={machine.id} testID={`${ID}.machine:${machine.id}`} plain label={machine.name}
        node={{ title: machine.name, glyph: 'hard-drives', onPress: machine.onPress }} />)}
    </View>
  ) : null;

  return (
    <View testID={ID} onLayout={onLayout} style={styles.map} role="group" accessibilityLabel={t('projects.deployments.overviewStatus.mapView')}>
      {down ? <>
        {groups.addresses.length > 0 ? <View>{groups.addresses.map(edge => <React.Fragment key={edge.id}>{address(edge, null)}</React.Fragment>)}</View> : null}
        {machines}
        {groups.services.map(row => (
          <View key={row.service} testID={`${ID}.links:${row.service}`}>
            <DownLinks towards="end" edges={row.addresses} render={edge => address(edge, row.service)} />
            {service(row)}
            <DownLinks towards="start" edges={row.volumes} render={volume} />
          </View>
        ))}
      </> : (
        <View>
          {/* The computer is a frame around what runs on it; addresses stay outside. */}
          <View pointerEvents="none" style={[styles.computer, hasAddresses && styles.computerBesideAddresses]} />
          {machines || groups.addresses.length > 0 ? <View style={styles.line}>
            {/* An address that names no service reaches the computer itself, and no further. */}
            {hasAddresses ? <LinkedColumn style={styles.addressColumn} side="start" joins={false} edges={groups.addresses} render={edge => address(edge, null)} /> : null}
            {machines}
          </View> : <View style={styles.noMachine} />}
          {groups.services.map(row => (
            <View key={row.service} testID={`${ID}.links:${row.service}`} style={styles.line}>
              {hasAddresses ? <LinkedColumn style={styles.addressColumn} side="start" joins edges={row.addresses} render={edge => address(edge, row.service)} /> : null}
              {/* The line crosses the frame: it is what lets visitors in. */}
              <View style={styles.entry}>{row.addresses.length > 0 ? <StraightLink /> : null}</View>
              <View style={styles.serviceColumn}>{service(row)}</View>
              {hasVolumes ? <LinkedColumn style={styles.volumeColumn} side="end" joins edges={row.volumes} render={volume} /> : null}
              <View style={styles.inset} />
            </View>
          ))}
          <View style={styles.foot} />
        </View>
      )}
      {/* What no single service names belongs to the whole Environment, so no line claims one. */}
      {groups.uses.length > 0 ? <View style={!down && styles.usesAcross}>
        <Text variant="meta" style={styles.quiet}>{t('projects.deployments.overviewStatus.mapWholeEnvironment')}</Text>
        {groups.uses.map(edge => <React.Fragment key={`${edge.kind}:${edge.id}`}>{use(edge)}</React.Fragment>)}
      </View> : null}
      {props.partial ? <Text testID={`${ID}.partial`} variant="meta" style={styles.quiet}>
        {t('projects.deployments.overviewStatus.mapPartial')}
      </Text> : null}
    </View>
  );
});

/** One thing on the map. A thing with a page opens it; one without stays a plain fact. */
function MapNode(props: Readonly<{ testID: string; label: string; node: ConnectionMapNode; mono?: boolean; plain?: boolean; under?: React.ReactNode;
  /** Its state stands under its name, where a column is too narrow for both. */
  stacked?: boolean }>) {
  const { theme } = useUnistyles();
  const { node } = props;
  const title = props.mono
    ? <MiddleEllipsisText variant="meta" style={styles.mono} value={node.title} />
    : <Text variant="label" numberOfLines={1} style={styles.title}>{node.title}</Text>;
  const detail = node.detail ? <Text variant="meta" numberOfLines={1} style={[styles.quiet, styles.shrink]}>{node.detail}</Text> : null;
  const content = <>
    <Icon name={node.glyph} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
    <View style={styles.copy}>
      <View style={styles.words}>
        <View style={props.mono ? styles.fill : styles.shrink}>{title}</View>
        {props.stacked ? null : detail}
      </View>
      {props.stacked && (node.state || detail) ? <View style={styles.words}>{detail}{node.state}</View> : null}
      {props.under ?? null}
    </View>
    {node.state && !props.stacked ? <View style={styles.state}>{node.state}</View> : null}
  </>;
  const frame = [styles.node, props.plain ? styles.nodePlain : styles.nodeCard];
  return node.onPress
    ? <HappierPressable testID={props.testID} accessibilityRole="button" accessibilityLabel={props.label} onPress={node.onPress}
        style={state => [...frame, (state.hovered || state.pressed) && styles.nodeActive]}>{content}</HappierPressable>
    : <View testID={props.testID} accessible accessibilityLabel={props.label} style={frame}>{content}</View>;
}

type Edges = Readonly<{ edges: readonly DeploymentConnection[]; render: (edge: DeploymentConnection) => React.ReactNode }>;

/** The things of one column that link to the same place: each a line, meeting in one where there are several. */
function LinkedColumn(props: Edges & Readonly<{ side: 'start' | 'end'; joins: boolean; style?: React.ComponentProps<typeof View>['style'] }>) {
  const { theme } = useUnistyles();
  const { edges, side } = props;
  const { stroke, line, elbow, elbowRadius } = resolveHappierTreeConnector(theme.colors.text.tertiary);
  const several = edges.length > 1;
  // Towards the service: the trunk side of each tick.
  const trunk = side === 'start' ? 'end' : 'start';
  const straight = <StraightLink />;
  const stack = (
    <View style={styles.fill}>
      {edges.map((edge, index) => {
        const first = index === 0, last = index === edges.length - 1;
        const tick = !several || !props.joins ? straight : (
          <View style={styles.tick}>
            {first || last ? <View style={[elbow, styles.horizontal, first ? styles.lowerHalf : styles.upperHalf,
              first ? { borderTopWidth: stroke } : { borderBottomWidth: stroke },
              trunk === 'end' ? { borderEndWidth: stroke } : { borderStartWidth: stroke },
              first ? trunk === 'end' ? { borderTopEndRadius: elbowRadius } : { borderTopStartRadius: elbowRadius }
                : trunk === 'end' ? { borderBottomEndRadius: elbowRadius } : { borderBottomStartRadius: elbowRadius }]} />
              : <>
                <View style={[line, styles.horizontal, { height: stroke }]} />
                <View style={[line, styles.vertical, trunk === 'end' ? styles.atEnd : styles.atStart, { width: stroke }]} />
              </>}
          </View>
        );
        return <View key={`${edge.kind}:${edge.id}`} style={styles.linked}>
          {side === 'end' ? tick : null}
          <View style={[styles.fill, styles.linkedNode]}>{props.render(edge)}</View>
          {side === 'start' ? tick : null}
        </View>;
      })}
    </View>
  );
  return (
    <View style={[styles.linkedColumn, props.style]}>
      {edges.length === 0 ? null : <>
        {side === 'end' && props.joins ? straight : null}
        {stack}
        {side === 'start' && props.joins ? straight : null}
      </>}
    </View>
  );
}

function StraightLink() {
  const { theme } = useUnistyles();
  const { stroke, line } = resolveHappierTreeConnector(theme.colors.text.tertiary);
  return <View style={styles.tick}><View style={[line, styles.horizontal, { height: stroke }]} /></View>;
}

/** The same links where the map runs down: a rail under the service's glyph, bending into each thing. */
function DownLinks(props: Edges & Readonly<{ towards: 'start' | 'end' }>) {
  const { theme } = useUnistyles();
  const { stroke, line, elbow, elbowRadius } = resolveHappierTreeConnector(theme.colors.text.tertiary);
  // An address's rail starts at the first address and runs on into the service; a volume's ends at the last volume.
  const openEnd = (index: number) => props.towards === 'end' ? index === 0 : index === props.edges.length - 1;
  return <>{props.edges.map((edge, index) => (
    <View key={edge.id} style={styles.downLink}>
      <View style={styles.rail}>
        {openEnd(index) ? <View style={[elbow, styles.railSide, props.towards === 'end' ? styles.lowerHalf : styles.upperHalf,
          { borderStartWidth: stroke }, props.towards === 'end'
            ? { borderTopWidth: stroke, borderTopStartRadius: elbowRadius } : { borderBottomWidth: stroke, borderBottomStartRadius: elbowRadius }]} />
          : <>
            <View style={[line, styles.railSide, styles.middle, { height: stroke }]} />
            <View style={[line, styles.vertical, styles.railLine, { width: stroke }]} />
          </>}
      </View>
      <View style={styles.fill}>{props.render(edge)}</View>
    </View>
  ))}</>;
}

/** Half the way between two columns; a joined link takes two. */
const TICK = 16;
const RAIL_WIDTH = 32;
/** The centre of a service's glyph: its card's padding and half the glyph. */
const RAIL_AT = 12 + ICON_SIZE.sm / 2;

const styles = StyleSheet.create((theme) => ({
  map: { gap: theme.space.s12 },
  inset: { width: theme.space.s12 },
  computer: { position: 'absolute', top: 0, bottom: 0, start: 0, end: 0, borderWidth: 1, borderStyle: 'dashed',
    borderColor: theme.colors.border.strong, borderRadius: theme.borderRadius.xl },
  // The frame's edge stands where an address's own line ends, so a line to a service visibly enters the computer.
  computerBesideAddresses: { start: '30%' },
  line: { flexDirection: 'row', alignItems: 'center', paddingVertical: theme.space.s4 },
  machines: { flexDirection: 'row', flexWrap: 'wrap' },
  machinesInFrame: { paddingStart: theme.space.s8 },
  noMachine: { height: theme.space.s12 },
  foot: { height: theme.space.s12 },
  addressColumn: { width: '30%' },
  entry: { width: TICK, alignSelf: 'stretch', flexDirection: 'row' },
  serviceColumn: { flex: 1, minWidth: 0 },
  volumeColumn: { width: '32%' },
  usesAcross: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s8 },
  linkedColumn: { flexDirection: 'row', alignItems: 'stretch', minWidth: 0 },
  linked: { flexDirection: 'row', alignItems: 'stretch' },
  linkedNode: { justifyContent: 'center', paddingVertical: theme.space.s2 },
  tick: { width: TICK, alignSelf: 'stretch' },
  horizontal: { start: 0, end: 0, top: '50%' },
  middle: { top: '50%' },
  lowerHalf: { top: '50%', bottom: 0 },
  upperHalf: { top: 0, bottom: '50%' },
  vertical: { top: 0, bottom: 0 },
  atEnd: { end: 0 },
  atStart: { start: 0 },
  downLink: { flexDirection: 'row', alignItems: 'stretch' },
  rail: { width: RAIL_WIDTH, alignSelf: 'stretch' },
  railSide: { start: RAIL_AT, end: 0 },
  railLine: { start: RAIL_AT },
  node: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, minWidth: 0, borderRadius: theme.borderRadius.md },
  nodeCard: { minHeight: 40, paddingHorizontal: theme.space.s12, paddingVertical: theme.space.s6, borderWidth: 1,
    borderColor: theme.colors.border.default, backgroundColor: theme.colors.surface.base },
  nodePlain: { minHeight: 32, paddingHorizontal: theme.space.s8, paddingVertical: theme.space.s4 },
  nodeActive: { backgroundColor: theme.colors.surface.hover },
  copy: { flex: 1, minWidth: 0 },
  words: { flexDirection: 'row', alignItems: 'baseline', gap: theme.space.s8, minWidth: 0 },
  fill: { flex: 1, minWidth: 0 },
  shrink: { flexShrink: 1, minWidth: 0 },
  title: { color: theme.colors.text.primary },
  mono: { ...Typography.mono(), color: theme.colors.text.primary },
  quiet: { color: theme.colors.text.secondary },
  state: { flexShrink: 0 },
}));
