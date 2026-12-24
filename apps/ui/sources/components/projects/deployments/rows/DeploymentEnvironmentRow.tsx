import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { InlineStatus } from '@/components/ui/status/InlineStatus';
import { StatusDot } from '@/components/ui/status/StatusDot';
import type { IconName } from '@/components/ui/icons/Icon';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import {
  CollectionNavigationRow,
  type CollectionNavigationRowProps,
} from '@/components/ui/lists/collection/CollectionList';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { HappierCollectionListMark } from '@happier-dev/plugin-ui/presentation';
import { PluginMark } from '@/components/settings/plugins/PluginMark';
import { PageHeaderMarkIcon, PageHeaderMarkSlot } from '@/components/ui/layout/PageHeaderMarkSlot';
import { HappierBrandMark } from '@/components/ui/media/HappierBrandMark';
import { CollectionRowMenu } from '@/components/ui/lists/collection/CollectionRowMenu';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { useRelativeTime } from '@/components/sessions/agents/presentation/agentActivityClock';
import { useRegistryAppIdentity } from '@/registries/useRegistryAppIdentity';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import type { DeploymentEnvironmentCollectionV1 } from '@happier-dev/deployments/contracts/v1';
import type { DeploymentTemplateRefV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';
import type { HappierTone } from '@happier-dev/plugin-ui/presentation';
import type { deploymentRailState } from '../deploymentPresentation';

/**
 * An Environment's state while it needs the person or deploys (`deploymentRailState`); healthy has none. A table's
 * State column also says a settled deploy's own word quietly (`quiet`: "Deployed", "Cancelled"), never pulsing.
 */
export type DeploymentEnvironmentState = NonNullable<
  ReturnType<typeof deploymentRailState>
> | Readonly<{ tone: 'quiet'; text: string }>;
/**
 * A tree row's state in its owner's tone and words: an Environment's (`DeploymentEnvironmentState`), a Domain's or a
 * Check's. A null tone is work in progress (it pulses).
 */
export type DeploymentRowState = (DeploymentEnvironmentState | Readonly<{ tone: HappierTone; text: string }>)
  & Readonly<{ causeTitle?: string }>;
/** The tones that ask for the person: the row keeps the shared needs-you treatment while its state has one. */
const NEEDS_YOU_TONES: ReadonlySet<string> = new Set<HappierTone>(['danger', 'warning', 'attention']);

/** Whether a tree row's state asks for the person (a toned state, not a working deploy): every deploy tree row asks here. */
export function deploymentRowStateNeedsYou(state: DeploymentRowState | null | undefined): boolean {
  return state?.tone ? NEEDS_YOU_TONES.has(state.tone) : false;
}

/**
 * The one Environment state mark (UI refinements ruling 2026-11-15 08:57Z): plugin-ui `Status` inline, its dot and word
 * in the state's tone, pulsing while a deploy works. Every Environment row draws its state through here: the Services
 * list, the Services column, the Projects tree and the rail rows, through the app's one inline `Status` (`InlineStatus`).
 */
export const DeploymentEnvironmentStateMark = React.memo(
  function DeploymentEnvironmentStateMark(
    props: Readonly<{
      state: DeploymentRowState;
      variant?: 'inline' | 'list';
      testID?: string;
    }>,
  ) {
    const { theme } = useUnistyles();
    if (props.variant !== 'list') {
      return (
        <InlineStatus
          tone={props.state.tone === 'quiet' ? 'secondary' : props.state.tone ?? 'neutral'}
          label={props.state.text}
          pulsing={props.state.tone === null}
          {...(props.testID === undefined ? {} : { testID: props.testID })}
        />
      );
    }
    const { tone } = props.state;
    const dotColor =
      tone === 'danger' ? theme.colors.state.danger.foreground
      : tone === 'warning' ? theme.colors.state.warning.foreground
      : tone === 'attention' ? theme.colors.state.attention.foreground
      : tone === 'success' ? theme.colors.state.success.foreground
      : tone === 'info' ? theme.colors.state.info.foreground
      : tone === 'quiet' ? theme.colors.text.tertiary
      : theme.colors.text.primary;
    const textColor =
      tone === 'danger' ? theme.colors.state.danger.textForeground
      : tone === 'warning' ? theme.colors.state.warning.textForeground
      : tone === 'attention' ? theme.colors.state.attention.textForeground
      : theme.colors.text.primary;
    return (
      <View
        style={styles.stateMark}
        {...(props.testID === undefined ? {} : { testID: props.testID })}
      >
        <StatusDot color={dotColor} size={8} isPulsing={tone === null} />
        <Text numberOfLines={1} style={[styles.stateMarkLabel, { color: textColor }]}>
          {props.state.text}
        </Text>
      </View>
    );
  },
);

/** A Machine-target Environment's glyph (its drives); a platform Environment carries its platform's brand instead. */
export function deploymentEnvironmentGlyph(): IconName {
  return 'hard-drives';
}

/** The platform a platform Environment runs on: the plugin that declares it and its name ("Vercel"). */
export type DeploymentPlatformIdentity = Readonly<{ pluginId: string; title: string }>;

export type DeploymentEnvironmentCatalogIdentity = Readonly<{
  pin: NonNullable<DeploymentEnvironmentCollectionV1['items'][number]['catalogTemplate']>;
  scope: ServerAccountScope;
}>;

/** Use the installed catalog's artwork when its exact listing is readable on the Environment's Home. */
export function DeploymentEnvironmentCatalogMark(props: Readonly<{
  catalog?: DeploymentEnvironmentCatalogIdentity | null;
  size: 'row' | 'page' | 'tree';
  fallback: React.ReactElement;
}>) {
  const { catalog, ...presentation } = props;
  const ref = catalog?.pin.ref;
  if (!catalog || !ref) return props.fallback;
  return <InstalledAppMark {...presentation} pin={{ ...catalog.pin, ref }} scope={catalog.scope} />;
}

function InstalledAppMark(props: Readonly<{
  pin: DeploymentTemplateRefV1;
  scope: ServerAccountScope;
  size: 'row' | 'page' | 'tree';
  fallback: React.ReactElement;
}>) {
  const identity = useRegistryAppIdentity(props.pin, props.scope);
  if (!identity) return props.fallback;
  if (props.size === 'page') {
    return <PageHeaderMarkSlot><HappierBrandMark brand={identity.mark} size="medium" externallyLabelled /></PageHeaderMarkSlot>;
  }
  const mark = <HappierBrandMark brand={identity.mark} pixelSize={props.size === 'tree' ? ICON_SIZE.sm : 18} externallyLabelled />;
  return props.size === 'tree' ? mark : <HappierCollectionListMark>{mark}</HappierCollectionListMark>;
}

/** An Environment's mark, with the existing platform, Machine and unlinked glyphs as its fallbacks. */
export const DeploymentEnvironmentMark = React.memo(function DeploymentEnvironmentMark(
  props: Readonly<{ platform: DeploymentPlatformIdentity | null; unlinked?: boolean; size?: 'row' | 'page' | 'tree';
    catalog?: DeploymentEnvironmentCatalogIdentity | null }>,
) {
  const { theme } = useUnistyles();
  const size = props.size ?? 'row';
  const glyph = props.unlinked ? 'link-break' : deploymentEnvironmentGlyph();
  const fallback = props.platform && !props.unlinked
    ? <PluginMark title={props.platform.title} pluginId={props.platform.pluginId} size={size === 'tree' ? 'glyph' : size} />
    : size === 'page' ? <PageHeaderMarkIcon name={glyph} />
    : size === 'tree' ? <Icon name={glyph} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
    : <HappierCollectionListMark><Icon name={glyph} size={18} color={theme.colors.text.secondary} /></HappierCollectionListMark>;
  return props.unlinked ? fallback : <DeploymentEnvironmentCatalogMark size={size} catalog={props.catalog} fallback={fallback} />;
});

/**
 * What a tree row stands for: an Environment, a service on its Machine or a database it runs, or a Project folded into
 * its one Environment (it keeps the Project's mark so top-level rows start on one edge, lab sideSvc).
 */
export type DeploymentTreeRowKind =
  | 'project'
  | 'environment'
  | 'service'
  | 'database'
  | 'domain'
  | 'check';

function treeRowGlyph(
  kind: Exclude<DeploymentTreeRowKind, 'environment'>,
): IconName {
  // The marks Machine → Services and Services → Databases already give services and databases.
  switch (kind) {
    case 'project':
      return 'folder';
    case 'service':
      return 'cube';
    case 'database':
      return 'stack';
    case 'domain':
      return 'globe';
    case 'check':
      return 'pulse';
  }
}

/** A row's quiet fact: words, or when it last changed, which the row says as an age that keeps up while it is open. */
export type DeploymentRowFact = string | Readonly<{ changedAtMs: number }> | null;

/**
 * The end of an Environment row in a column or tree (lab rdProj / sideSvc: "v1.42", "● Deploy failed"): the state mark
 * while it needs the person or deploys, otherwise its one quiet fact (a version, an age, a database's engine).
 */
export function DeploymentEnvironmentRowEnd(
  props: Readonly<{
    state: DeploymentRowState | null;
    fact: DeploymentRowFact;
    testID?: string;
  }>,
): React.ReactElement | null {
  const testID = props.testID === undefined ? {} : { testID: props.testID };
  if (props.state)
    return <DeploymentEnvironmentStateMark state={props.state} {...testID} />;
  if (props.fact && typeof props.fact !== 'string') return <RowAge changedAtMs={props.fact.changedAtMs} testID={props.testID} />;
  return props.fact ? (
    <Text {...testID} numberOfLines={1} style={styles.fact}>
      {props.fact}
    </Text>
  ) : null;
}

function RowAge(props: Readonly<{ changedAtMs: number; testID?: string }>) {
  return <DeploymentEnvironmentRowEnd state={null} fact={useRelativeTime(props.changedAtMs)} testID={props.testID} />;
}

/** One row of a column's Environment tree: an Environment, or what it runs one level under it. */
export type DeploymentTreeRowModel = Readonly<{
  kind: DeploymentTreeRowKind;
  title: string;
  titleQualifier?: string | null;
  /** An Environment on a platform target: its mark is the platform's brand (lab d1 rail). */
  platform?: DeploymentPlatformIdentity | null;
  catalog?: DeploymentEnvironmentCatalogIdentity | null;
  unlinked?: boolean;
  state?: DeploymentRowState | null;
  fact?: DeploymentRowFact;
}>;

/**
 * The one Environment row of the column trees (UI refinements ruling 2026-11-15 08:57Z; lab "one row, one tree"): the
 * Services column and the Projects tree both draw an Environment, and the services and databases it runs, through this
 * row. One line: the mark, the name (and its Production qualifier), and the row's end. The caller owns the tree's
 * structure (level, disclosure, selection, keyboard) and where a press goes.
 */
export const DeploymentTreeRow = React.memo(function DeploymentTreeRow(props: DeploymentTreeRowProps) {
  const { fact, state } = props.row;
  return fact && typeof fact !== 'string' && !state
    ? <AgedDeploymentTreeRow {...props} changedAtMs={fact.changedAtMs} />
    : <DeploymentTreeRowView {...props} />;
});

function AgedDeploymentTreeRow({ changedAtMs, ...props }: DeploymentTreeRowProps & Readonly<{ changedAtMs: number }>) {
  return <DeploymentTreeRowView {...props} row={{ ...props.row, fact: useRelativeTime(changedAtMs) }} />;
}

type DeploymentTreeRowProps = Readonly<{
    row: DeploymentTreeRowModel;
    testID: string;
    selected: boolean;
    onPress: () => void;
  }> &
    Pick<
      CollectionNavigationRowProps,
      | 'href'
      | 'disclosure'
      | 'indentPx'
      | 'child'
      | 'treeItem'
      | 'rightElement'
      | 'rowMenu'
      | 'dimmed'
      | 'accessibilityLabel'
      | 'count'
    >;

function DeploymentTreeRowView(props: DeploymentTreeRowProps) {
  const { theme } = useUnistyles();
  const { row, testID, ...rest } = props;
  return (
    <CollectionNavigationRow
      {...rest}
      testID={testID}
      title={row.title}
      titleQualifier={row.titleQualifier ?? null}
      subtitle={row.state?.causeTitle}
      icon={
        row.kind === 'environment' ? (
          <DeploymentEnvironmentMark platform={row.platform ?? null} unlinked={row.unlinked} size="tree" catalog={row.catalog} />
        ) : (
          <Icon name={treeRowGlyph(row.kind)} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
        )
      }
      // While it needs the person (a toned state, not a working deploy) the row keeps the shared needs-you treatment.
      needsYou={deploymentRowStateNeedsYou(row.state)}
      status={
        <DeploymentEnvironmentRowEnd
          state={row.state ?? null}
          fact={row.fact ?? null}
          testID={`${testID}:end`}
        />
      }
      accessibilityLabel={
        props.accessibilityLabel ??
        [row.title, row.titleQualifier, row.state?.text ?? row.fact]
          .filter(Boolean)
          .join(', ')
      }
    />
  );
}

/**
 * An Environment row's ⋯ in the Services column (owner 2026-11-15 13:34Z, lab sideSvc "Pinned"): Pin keeps it at the
 * top of the column, Unpin takes it back off. The menu mounts only while open.
 */
export const DeploymentEnvironmentRowMenu = React.memo(function DeploymentEnvironmentRowMenu(
  props: Readonly<{ testID: string; pinned: boolean; onSelectPin: () => void }>,
) {
  const { theme } = useUnistyles();
  return (
    <CollectionRowMenu
      testID={props.testID}
      renderMenu={(menu) => (
        <DropdownMenu
          open
          onOpenChange={(next) => { if (!next) menu.onClose(); }}
          items={[{
            id: 'pin',
            testID: `${props.testID}.pin`,
            title: props.pinned ? t('projects.actions.unpin') : t('projects.actions.pin'),
            icon: <Icon name={props.pinned ? 'push-pin-slash' : 'push-pin'} size={16} color={theme.colors.text.secondary} />,
          }]}
          onSelect={() => { menu.onClose(); props.onSelectPin(); }}
          trigger={null}
          popoverAnchorRef={menu.anchorRef}
          placement="bottom"
          popoverAnchorAlign="end"
          variant="slim"
          matchTriggerWidth={false}
          maxWidthCap={240}
          showCategoryTitles={false}
          popoverPortalWebTarget="body"
        />
      )}
    />
  );
});

const styles = StyleSheet.create((theme) => ({
  fact: {
    ...Typography.variant('meta'),
    ...Typography.tabular(),
    color: theme.colors.text.tertiary,
    flexShrink: 1,
    minWidth: 0,
  },
  stateMark: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s6,
    flexShrink: 0,
  },
  stateMarkLabel: {
    ...Typography.default('regular'),
    fontSize: 13,
    lineHeight: 18,
  },
}));
