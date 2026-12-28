import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierBodyEdgeContext, HappierSkeletonBlock, happierPageTextMetrics } from '@happier-dev/plugin-ui/presentation';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SelectionTiles, type SelectionTile } from '@/components/ui/forms/SelectionTiles';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

import {
  managedProvisionerCardBody,
  type ManagedProvisionerCard,
  type ManagedStatusTone,
} from './managedMachineDisplay';
import { MANAGED_PROVISIONER_MARK_SIZE, ManagedProvisionerRepairFailureNotice } from './useManagedProvisionerPresentation';
import { ManagedScopeRow } from './ManagedScopeRow';
import { joinList } from '@/utils/text/joinList';
import { HappierField } from '@happier-dev/plugin-ui/presentation';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { useKeepModalCardHeightOnLeave } from '@/modal/components/card/modalCardShownHeight';

/** Where the "Managed from" chip sits: a page section's header, or its own row where headers carry no actions. */
export type ManagedProvisionerScope = Readonly<{ chip: React.ReactNode; placement: 'header' | 'row' }>;

/**
 * Add a machine → Create one (lab `m-add`, `af-add`): the provisioners, grouped by the first question people
 * have — on a computer they control, a cloud sandbox, or a cloud server. Each card's status and step come from
 * the provisioner's own `check`; nothing is faked ready. Desktop draws cards; a phone draws push rows.
 * Only a provisioner one of your computers runs (its placement) names that computer: the chip sits on the
 * section holding one (or on the folded row of computer-run machines), and Account-run ones never show it.
 */
export const MachineProvisionerSections = React.memo(
  function MachineProvisionerSections(
    props: Readonly<{
      cards: readonly ManagedProvisionerCard[];
      /** The translated group title for computers the person controls. */
      localTitle: string;
      /** The live, personal line: what the local provisioners share ("12 cores, 36 GB of memory…"). */
      localDescription: string;
      compact: boolean;
      testID: string;
      /** The machine-scope chip ("Managed from · MacBook Pro"), for the section of computer-run provisioners. */
      scope?: ManagedProvisionerScope;
      /**
       * Computer-run machines while no computer can run them: one row naming them. It leads to adding a computer only
       * when none is added (`waitingFor: 'computer'`); an added one that is offline, or not chosen yet, is said instead.
       */
      localCollapsed?: Readonly<{ names: readonly string[]; waitingFor?: 'computer' | 'online' | 'choice'; onAddComputer: () => void }>;
      /** Opens the one hand-off for every provider this browser cannot reach, named once per group. */
      onHandoff?: () => void;
    }>,
  ) {
    const local = props.cards.filter((card) => card.location === 'local');
    const sandboxes = props.cards.filter((card) => card.location === 'cloud' && card.enrollmentRole === 'sandbox');
    const cloud = props.cards.filter((card) => card.location === 'cloud' && card.enrollmentRole !== 'sandbox');
    // The chip belongs with this computer's machines (or their folded row); a cloud provider a computer runs
    // (Modal, or one this browser cannot reach) carries it only without them.
    const collapsedNames = props.localCollapsed?.names ?? [];
    const scoped = local.length > 0 || collapsedNames.length === 0
      ? [local, sandboxes, cloud].find((cards) => cards.some((card) => card.acquire === 'daemon'))
      : 'collapsed';
    const scopeFor = (cards: readonly ManagedProvisionerCard[] | 'collapsed') =>
      props.scope && cards === scoped ? props.scope : undefined;
    // Every provider this browser cannot reach shares one state and one next step: the page says it once, above
    // the first group holding one, with one Get the app; those cards stay quiet (each still opens the same hand-off).
    const onHandoff = props.onHandoff;
    const handoffGroup = onHandoff
      ? [local, sandboxes, cloud].find((cards) => cards.some((card) => card.action.kind === 'handoff'))
      : undefined;
    const group = (cards: readonly ManagedProvisionerCard[], key: 'local' | 'cloud-sandboxes' | 'cloud') => {
      if (cards.length === 0) return null;
      const scope = scopeFor(cards);
      return (
        <React.Fragment key={key}>
          {cards === handoffGroup && onHandoff ? (
            <ItemGroup surface="none">
              <SurfaceStateCard
                testID={`${props.testID}.handoff`}
                kind="unavailable"
                size="line"
                title={t('managedMachines.add.status.needsApp')}
                reason={t('managedMachines.add.handoff.cloudBody')}
                action={{ label: t('managedMachines.add.action.getTheApp'), onPress: onHandoff, testID: `${props.testID}.handoff.action` }}
              />
            </ItemGroup>
          ) : null}
          {scope?.placement === 'row' ? <ManagedScopeRow testID="managed-picker.scope" chip={scope.chip} /> : null}
          <ProvisionerGroup
            title={key === 'local' ? props.localTitle : t(key === 'cloud-sandboxes'
              ? 'managedMachines.add.cloudSandboxesTitle' : 'managedMachines.add.cloudTitle')}
            // On a phone the note below says what both cloud groups share; each description says what its group creates.
            description={key === 'local' ? props.localDescription : props.compact ? undefined
              : t(key === 'cloud-sandboxes' ? 'managedMachines.add.cloudSandboxesDescription' : 'managedMachines.add.cloudDescription')}
            cards={cards}
            action={scope?.placement === 'header' ? scope.chip : undefined}
            compact={props.compact}
            quietHandoff={!!handoffGroup}
            testID={`${props.testID}.${key}`}
          />
        </React.Fragment>
      );
    };
    const collapsedScope = scopeFor('collapsed');
    const collapsed = props.localCollapsed && collapsedNames.length > 0 ? (
      <React.Fragment key="collapsed">
        {collapsedScope?.placement === 'row' ? <ManagedScopeRow testID="managed-picker.scope" chip={collapsedScope.chip} /> : null}
        <LocalCollapsedGroup names={collapsedNames} waitingFor={props.localCollapsed.waitingFor ?? 'computer'}
          onAddComputer={props.localCollapsed.onAddComputer}
          action={collapsedScope?.placement === 'header' ? collapsedScope.chip : undefined}
          compact={props.compact} testID={`${props.testID}.local.collapsed`} />
      </React.Fragment>
    ) : null;
    return (
      <>
        {/* Computers the person controls lead, then cloud sandboxes and servers. Which
            Add path leads is a separate decision (58d §D2, `machineAddLeadsWithCreate`). */}
        {group(local, 'local')}
        {collapsed}
        {group(sandboxes, 'cloud-sandboxes')}
        {group(cloud, 'cloud')}
        {/* The note is page content: an edge-only section gives it the page column, not a local inset. */}
        {sandboxes.length > 0 || cloud.length > 0 ? (
          <ItemGroup surface="none">
            <AccountsNote compact={props.compact} />
          </ItemGroup>
        ) : null}
      </>
    );
  },
);

/**
 * The flow's first step shows this many kinds of a group; a quiet centred "+N more" under the grid opens the rest in
 * place (owner 2026-12-07: never a tile of its own).
 */
const FLOW_TILES_SHOWN = 6;
/** A flow tile's description stops at two lines, so every tile in a row keeps one height (lab o-1). */
const FLOW_TILE_DESCRIPTION_LINES = 2;

/** The flow's tile grid (lab o-1): three columns, two on a phone. The skeleton draws the same grid. */
function flowTileGrid(compact: boolean) {
  const columns = compact ? 2 : 3;
  return {
    selectionMark: 'outline',
    density: 'compact',
    tileGap: 'tight',
    descriptionPlacement: 'below',
    subtitleLines: FLOW_TILE_DESCRIPTION_LINES,
    minimumColumns: columns,
    maximumColumns: columns,
  } as const;
}

/**
 * The one-off flow's first step (lab machine-pick-1204 o-1): the same cards as Add a machine, as choice tiles in two
 * groups — what runs in the cloud on the person's accounts, then what runs on the Machine that manages them. A tile
 * chooses; the flow's Continue takes the chosen card's own step. Kinds that need installing first stay drawn, quiet,
 * with their guide.
 */
export const MachineProvisionerFlowTiles = React.memo(
  function MachineProvisionerFlowTiles(
    props: Readonly<{
      cards: readonly ManagedProvisionerCard[];
      /** The Machine that runs the local kinds, by name ("maya-mbp"). */
      controllerName: string;
      selectedId: string | null;
      onSelect: (id: string) => void;
      compact: boolean;
      /** Where "turn on Isolation" leads for the Machine; absent, the line is not drawn. */
      onOpenIsolation?: () => void;
      /** Which Machine runs the local kinds, when there is a choice: the flow's field, on its edge and in its rhythm. */
      managedFrom?: React.ReactNode;
      /** The step's state lines (a failed check, the Home's reach), on the flow's edge and in its group rhythm. */
      lead?: React.ReactNode;
      testID: string;
    }>,
  ) {
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    const [expanded, setExpanded] = React.useState(false);
    // Kinds you connected lead, then the ones this device can connect, then the ones it can't reach (lab o-1,
    // REREVIEW-E-1208 #1); each keeps the catalog's order. "In the cloud · your account is billed" holds only kinds that
    // declare the provider bills the person's account; the rest (SSH, Coder, Crabbox, or a kind that declares nothing)
    // get the group whose aside claims no bill.
    const settled = !props.cards.some((card) => card.checking);
    const cloud = React.useMemo(() => byFlowRank(props.cards.filter((card) => card.location === 'cloud' && card.billing === 'cloud'), settled), [props.cards, settled]);
    const own = React.useMemo(() => byFlowRank(props.cards.filter((card) => card.location === 'cloud' && card.billing !== 'cloud'), settled), [props.cards, settled]);
    const local = React.useMemo(() => props.cards.filter((card) => card.location === 'local'), [props.cards]);
    const group = (cards: readonly ManagedProvisionerCard[], key: 'cloud' | 'own' | 'local', label: string, aside: string) => {
      if (cards.length === 0) return null;
      // A kind you connected is never folded away: they lead, and the fold starts after the last of them.
      const lead = Math.max(FLOW_TILES_SHOWN, cards.filter((card) => flowRank(card) === 0).length);
      const folds = cards.length > lead;
      // A chosen kind folded away stays in view: it takes the last shown place.
      const chosenIndex = cards.findIndex((card) => card.id === props.selectedId);
      const shown = !folds || expanded ? cards
        : chosenIndex >= lead ? [...cards.slice(0, lead - 1), cards[chosenIndex]!] : cards.slice(0, lead);
      const hidden = cards.length - shown.length;
      const options: Array<SelectionTile<string>> = shown.map((card) => flowTile(card, `${props.testID}.${key}`));
      const foldLabel = expanded ? t('managedOneOff.showFewer') : t('managedOneOff.more', { count: hidden });
      const byId = new Map(cards.map((card) => [card.id, card]));
      return (
        <HappierField key={key} label={label} aside={aside} theme={pluginTheme} testID={`${props.testID}.${key}`}>
          <SelectionTiles<string>
            accessibilityLabel={label}
            testIdPrefix={`${props.testID}.${key}`}
            options={options}
            value={props.selectedId}
            onChange={(next) => { if (next) props.onSelect(next); }}
            {...flowTileGrid(props.compact)}
            renderOptionFooter={({ option }) => {
              const card = byId.get(option.id);
              if (!card) return null;
              const step = isFlowStepFirst(card) ? (
                <FlowStepLine card={card} testID={`${props.testID}.${card.id}.${isFlowInstallStep(card) ? 'guide' : 'retry'}`} />
              ) : null;
              return card.repairFailure ? (
                <>
                  {step}
                  <ManagedProvisionerRepairFailureNotice failure={card.repairFailure} testID={`${props.testID}.${key}.${card.id}.repairFailure`} />
                </>
              ) : step;
            }}
          />
          {folds ? (
            // Quiet and centred under the grid, at the grid's own gap: the rest open in place, and fold back.
            <View style={styles.flowFold}>
              <TextLinkButton size="meta" icon={expanded ? 'caret-up' : 'plus'} label={foldLabel} accessibilityLabel={foldLabel}
                onPress={() => setExpanded((open) => !open)} testID={`${props.testID}.${key}.more`} />
            </View>
          ) : null}
        </HappierField>
      );
    };
    return (
      <View style={styles.flow} testID={props.testID}>
        {props.managedFrom ? (
          <HappierField label={t('managedMachines.config.managedFrom')} theme={pluginTheme} testID="managed-picker.scope">
            {props.managedFrom}
          </HappierField>
        ) : null}
        {/* The flow's body draws its own content edge: a state line stands on it, with the field and the groups. */}
        {props.lead ? <View style={styles.flowLead}><HappierBodyEdgeContext.Provider value>{props.lead}</HappierBodyEdgeContext.Provider></View> : null}
        {group(cloud, 'cloud', t('managedOneOff.cloudTitle'), t('managedOneOff.cloudAside'))}
        {group(own, 'own', t('managedOneOff.ownTitle'), t('managedOneOff.ownAside'))}
        {local.length > 0 ? (
          <View style={styles.flowLocal}>
            {group(local, 'local', t('managedOneOff.localTitle', { machine: props.controllerName }), t('managedOneOff.localAside'))}
            {props.onOpenIsolation ? (
              <Text variant="meta" style={styles.flowNote} testID={`${props.testID}.isolation`}>
                {t('managedOneOff.isolationBefore', { machine: props.controllerName })}{'\u00a0'}
                <TextLinkButton presentation="inline" size="meta" label={t('managedOneOff.isolationLink')} onPress={props.onOpenIsolation}
                  testID={`${props.testID}.isolation.link`} />
                {' '}{t('managedOneOff.isolationAfter')}
              </Text>
            ) : null}
          </View>
        ) : null}
      </View>
    );
  },
);

/** The glyph a flow tile draws before its name, at the title line's size (lab o-1 `mk`). */
const FLOW_TILE_GLYPH_SIZE = 14;

/**
 * Where a kind stands in step 1: 0 you connected it (ready, or with a step of its own still to take, such as Vercel's
 * project), 1 this device can connect it or is still checking, 2 it needs the app or one of your machines.
 */
function flowRank(card: ManagedProvisionerCard): 0 | 1 | 2 {
  if (card.action.kind === 'handoff' || card.requiresController) return 2;
  // A refreshed catalog can disable admission while retaining this Account's readiness.
  const connected = card.action.kind === 'choose'
    && (card.readiness === 'ready' || card.readiness === 'needsSetup');
  return connected ? 0 : 1;
}

/** Until every check has answered the tiles hold the catalog's order, so a kind doesn't jump as its readiness arrives. */
function byFlowRank(cards: readonly ManagedProvisionerCard[], settled: boolean): ManagedProvisionerCard[] {
  if (!settled) return [...cards];
  return ([0, 1, 2] as const).flatMap((rank) => cards.filter((card) => flowRank(card) === rank));
}

/** A kind whose only step is installing something first: drawn quiet, with its guide, and not chosen. */
function isFlowInstallStep(card: ManagedProvisionerCard): boolean {
  return card.action.kind === 'repair' && card.action.repair === 'install';
}

/** A kind whose own check failed: its reason in the description, Retry as its step, and not chosen until it answers. */
function isFlowRetryStep(card: ManagedProvisionerCard): boolean {
  return card.action.kind === 'retry';
}

/** A kind with a step to take before it can be chosen (install, or its check again): the step is the tile's floor. */
function isFlowStepFirst(card: ManagedProvisionerCard): boolean {
  return isFlowInstallStep(card) || isFlowRetryStep(card);
}

function flowTile(card: ManagedProvisionerCard, testID: string): SelectionTile<string> {
  const install = isFlowStepFirst(card);
  const unusable = card.action.disabled === true && card.action.kind !== 'choose';
  const connect = card.action.repair === 'connect' || (card.needsSetup && card.action.kind === 'choose' && card.action.label === t('managedMachines.add.action.connect'));
  return {
    id: card.id,
    title: card.title,
    ...(card.description ? { subtitle: card.description } : {}),
    // The state in a word under the description; a kind that needs an account says what to do instead.
    ...(install ? {} : connect ? { status: t('managedOneOff.connectAccount') } : card.status.label ? { status: card.status.label } : {}),
    mark: card.mark(FLOW_TILE_GLYPH_SIZE),
    ...(install || unusable ? { disabled: true } : {}),
    ...(install ? { footerLabel: flowStepLabel(card) } : {}),
    testID: `${testID}.${card.id}`,
  };
}

function flowStepLabel(card: ManagedProvisionerCard): string {
  const reason = isFlowRetryStep(card) ? managedProvisionerCardBody({ description: '', hint: card.hint }) : '';
  return reason || card.status.label;
}

/** The kind's status or failure reason, followed by its own Guide or Retry link. */
function FlowStepLine(props: Readonly<{ card: ManagedProvisionerCard; testID: string }>) {
  const retry = isFlowRetryStep(props.card);
  const label = flowStepLabel(props.card);
  return (
    <View style={styles.flowLine}>
      {retry ? <Text variant="meta" style={styles.flowNote} testID={`${props.testID}.reason`}>{label}</Text>
        : <Text variant="meta" style={styles.flowInstall}>{`${label} ·`}</Text>}
      <TextLinkButton presentation="inline" size="meta"
        label={isFlowInstallStep(props.card) ? t('managedOneOff.guide') : props.card.action.label}
        onPress={props.card.action.onPress} testID={props.testID} />
    </View>
  );
}

/** Placeholder offers before the first catalog read answers: a wide page's tile grid, a phone's rows. */
const SKELETON_OFFERS = Array.from({ length: 6 }, (_, index) => `offer-${index}`);
/** The flow's local group before the read answers: one row of the kinds a Machine runs (lab o-1). */
const SKELETON_LOCAL_OFFERS = SKELETON_OFFERS.slice(0, 3);
/**
 * A flow tile's description lines, blank, while its kind is still being read. A zero-width space holds each line: the
 * tile owner drops a description that is only white space.
 */
const SKELETON_DESCRIPTION = Array.from({ length: FLOW_TILE_DESCRIPTION_LINES }, () => '\u200b').join('\n');

/**
 * The catalog's first read, drawn in the catalog's own layout: offer cards' skeletons through the same
 * tile owner the offers use (a phone: the rows its offers become), so the answer replaces them in place.
 */
export const MachineProvisionerSectionsSkeleton = React.memo(function MachineProvisionerSectionsSkeleton(
  props: Readonly<{
    compact: boolean;
    testID: string;
    /** The one-off flow's tile grid, on the flow's own edge. */
    flow?: boolean;
    /** The flow's "Managed from" field when the loaded step will ask it: drawn for real, the read does not decide it. */
    managedFrom?: React.ReactNode;
  }>,
) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const reducedMotion = useReducedMotionPreference();
  const label = t('managedMachines.providers.loading');
  // In a flow sheet the answer never shrinks the step the person is looking at.
  useKeepModalCardHeightOnLeave();
  if (props.flow) {
    const block = (width: `${number}%` | number, role: 'meta' | 'rowTitle' | 'sectionTitle' = 'meta') => (
      <HappierSkeletonBlock width={width} height={happierPageTextMetrics(role).lineHeight - 4}
        color={theme.colors.surface.skeleton} reducedMotion={reducedMotion} />
    );
    // The loaded step's structure (lab o-1): the field, the cloud group up to its fold, then the local group, so the
    // sheet keeps its place when the catalog answers. Each tile's name bar sits inside the tile, after its glyph, and
    // the tile keeps its description's own lines, blank: the tile owner lays it out as it lays out a loaded kind.
    const group = (ids: readonly string[]) => (
      <View style={styles.skeletonField}>
        {block(160, 'sectionTitle')}
        <SelectionTiles<string>
          options={ids.map((id) => ({
            id,
            title: '\u00a0',
            subtitle: SKELETON_DESCRIPTION,
            mark: (
              <View style={styles.skeletonMark}>
                <HappierSkeletonBlock width={FLOW_TILE_GLYPH_SIZE} height={FLOW_TILE_GLYPH_SIZE}
                  color={theme.colors.surface.skeleton} reducedMotion={reducedMotion} />
                <View style={styles.skeletonName}>{block(96, 'rowTitle')}</View>
              </View>
            ),
          }))}
          value={null}
          onChange={() => {}}
          {...flowTileGrid(props.compact)}
        />
      </View>
    );
    return (
      <View testID={props.testID} accessibilityLabel={label} aria-busy style={styles.flow}>
        {props.managedFrom ? (
          <HappierField label={t('managedMachines.config.managedFrom')} theme={pluginTheme} testID="managed-picker.scope">
            {props.managedFrom}
          </HappierField>
        ) : null}
        <View aria-hidden importantForAccessibility="no-hide-descendants" accessibilityElementsHidden style={styles.flow}>
          {group(SKELETON_OFFERS)}
          {group(SKELETON_LOCAL_OFFERS)}
        </View>
      </View>
    );
  }
  if (props.compact) {
    return (
      <View testID={props.testID} accessibilityLabel={label}>
        <ItemGroup>
          <ItemLoadStateRows state={{ kind: 'loading' }} rows={4} lines={2} accessibilityLabel={label} />
        </ItemGroup>
      </View>
    );
  }
  const bar = (width: `${number}%` | number, role: 'meta' | 'rowTitle' = 'meta') => (
    <HappierSkeletonBlock width={width} height={happierPageTextMetrics(role).lineHeight - 4}
      color={theme.colors.surface.skeleton} reducedMotion={reducedMotion} />
  );
  return (
    <View testID={props.testID} accessibilityLabel={label} aria-busy>
      <ItemGroup surface="none">
        <View aria-hidden importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
          <SelectionTiles<string>
            variant="action"
            options={SKELETON_OFFERS.map((id) => ({
              id,
              title: '',
              mark: (
                <View style={styles.skeletonHead}>
                  <HappierSkeletonBlock width={MANAGED_PROVISIONER_MARK_SIZE.tile} height={MANAGED_PROVISIONER_MARK_SIZE.tile}
                    color={theme.colors.surface.skeleton} reducedMotion={reducedMotion} />
                  {bar(96, 'rowTitle')}
                </View>
              ),
            }))}
            onPress={() => {}}
            renderOptionFooter={() => (
              <View style={styles.skeletonFooter}>
                {bar('92%')}
                {bar('64%')}
                <View style={styles.skeletonStatus}>{bar('40%')}</View>
              </View>
            )}
          />
        </View>
      </ItemGroup>
    </View>
  );
});

/** Machines a computer you've added runs, folded until one can run them. */
function LocalCollapsedGroup(
  props: Readonly<{ names: readonly string[]; waitingFor: 'computer' | 'online' | 'choice'; onAddComputer: () => void;
    action?: React.ReactNode; compact: boolean; testID: string }>,
) {
  const { theme } = useUnistyles();
  const label = t('managedMachines.add.action.addComputer');
  const names = joinList([...props.names]);
  // Adding a computer is the step only when none is added; one that is offline or unchosen needs no new computer.
  const addStep = props.waitingFor === 'computer';
  return (
    <ItemGroup title={t('managedMachines.add.onThisComputer')} action={props.action} actionLayout="adaptive">
      <Item
        testID={props.testID}
        title={t('managedMachines.add.localCollapsedTitle')}
        subtitle={props.waitingFor === 'online' ? t('managedMachines.add.localCollapsedOfflineBody', { names })
          : props.waitingFor === 'choice' ? t('managedMachines.add.localCollapsedChooseBody', { names })
          : t('managedMachines.add.localCollapsedBody', { names })}
        subtitleLines={0}
        icon={<Icon name="laptop" size={MANAGED_PROVISIONER_MARK_SIZE.row} color={theme.colors.text.secondary} />}
        // A phone row pushes; a wide row offers its one quiet step beside it.
        onPress={addStep && props.compact ? props.onAddComputer : undefined}
        showChevron={addStep && props.compact}
        accessoryLayout={addStep && !props.compact ? 'adaptive' : undefined}
        rightElement={!addStep || props.compact ? undefined : (
          <RoundButton testID={`${props.testID}.action`} size="small" display="inverted" title={label}
            accessibilityLabel={label} onPress={props.onAddComputer} />
        )}
      />
    </ItemGroup>
  );
}

function ProvisionerGroup(
  props: Readonly<{
    title: string;
    description?: string;
    cards: readonly ManagedProvisionerCard[];
    action?: React.ReactNode;
    compact: boolean;
    /** The page's one hand-off line speaks for this browser's unreachable providers; their cards stay quiet. */
    quietHandoff: boolean;
    testID: string;
  }>,
) {
  const { theme } = useUnistyles();
  const quiet = (card: ManagedProvisionerCard) => props.quietHandoff && card.action.kind === 'handoff';
  if (props.compact) {
    return (
      <ItemGroup title={props.title} description={props.description} action={props.action}
        actionLayout="adaptive">
        {props.cards.map((card) => (
          <React.Fragment key={card.id}>
          <Item
            testID={`${props.testID}.${card.id}`}
            title={card.title}
            // Lab m-add-Ap: a cloud row says what it creates, then its state ("Server · No account yet").
            subtitle={[cloudKindLabel(card), quiet(card) ? undefined : card.status.label]
              .filter(Boolean).join(' · ') || undefined}
            subtitleLeading={
              card.status.tone === 'none' || quiet(card) ? undefined : (
                <StatusDot color={toneColor(theme, card.status.tone)} />
              )
            }
            icon={card.mark(MANAGED_PROVISIONER_MARK_SIZE.row)}
            onPress={card.action.disabled ? undefined : card.action.onPress}
          />
          {card.repairFailure && !quiet(card) ? <ManagedProvisionerRepairFailureNotice failure={card.repairFailure}
            testID={`${props.testID}.${card.id}.repairFailure`} /> : null}
          </React.Fragment>
        ))}
      </ItemGroup>
    );
  }
  const byId = new Map(props.cards.map((card) => [card.id, card]));
  return (
    <ItemGroup
      title={props.title}
      description={props.description}
      action={props.action}
        actionLayout="adaptive"
      surface="none"
    >
      <SelectionTiles<string>
        variant="action"
        accessibilityLabel={props.title}
        testIdPrefix={props.testID}
        options={props.cards.map((card) => ({
          id: card.id,
          title: card.title,
          // The provider's own hint ("Get it from cua.ai") reads as the description's next sentence, so the floor keeps one line.
          subtitle: managedProvisionerCardBody(card),
          // Four local cards across leave no room for a kind (lab m-add); cloud cards name theirs ("Server").
          ...(cloudKindLabel(card) ? { badge: cloudKindLabel(card) } : {}),
          mark: card.mark(MANAGED_PROVISIONER_MARK_SIZE.tile),
        }))}
        onPress={(id) => { const action = byId.get(id)?.action; if (action && !action.disabled) action.onPress(); }}
        renderOptionFooter={({ option }) => {
          const card = byId.get(option.id);
          if (!card) return null;
          // A quiet card keeps the grid's one card anatomy (mark, name and kind on one line) with an empty floor:
          // the group's line above carries its state and step.
          return quiet(card) ? <View /> : (
            <ProvisionerFooter
              card={card}
              testID={`${props.testID}.${card.id}`}
            />
          );
        }}
      />
    </ItemGroup>
  );
}

/**
 * What a cloud card creates, in sentence case ("Server"); none when its name already says it ("Maritime Sandbox").
 * Words the name already holds drop from the kind ("Docker cloud" · "Sandbox", not "Cloud sandbox"), so name and kind share one line.
 */
function cloudKindLabel(card: ManagedProvisionerCard): string | undefined {
  if (card.location !== 'cloud' || !card.kind || card.title.toLocaleLowerCase().includes(card.kind.toLocaleLowerCase())) return undefined;
  const named = new Set(card.title.toLocaleLowerCase().split(/\s+/));
  const kind = card.kind.split(/\s+/).filter((word) => !named.has(word.toLocaleLowerCase())).join(' ');
  if (!kind) return undefined;
  return kind.charAt(0).toLocaleUpperCase() + kind.slice(1);
}

function ProvisionerFooter(
  props: Readonly<{ card: ManagedProvisionerCard; testID: string }>,
) {
  const { theme } = useUnistyles();
  const { card } = props;
  return (
    <View style={styles.footer}>
      {/* Lab m-add: the provider's state in a word on the left, its one step on the right. The floor is one line
          in every card, so footers share a baseline; the provider's longer words are the card's hint above. */}
      <View style={styles.footerRow}>
        <View style={styles.statusGroup}>
          {card.status.tone === 'none' ? null : (
            <View style={styles.statusDot}>
              <StatusDot color={toneColor(theme, card.status.tone)} />
            </View>
          )}
          {card.status.label ? <Text style={styles.status} numberOfLines={1}>{card.status.label}</Text> : null}
        </View>
        {/* No step to take means no button: the status, or the catalog's one line with its Retry, says why. */}
        {card.action.disabled ? null : (
          <RoundButton
            testID={`${props.testID}.action`}
            size="small"
            // A card has one action, so it has one treatment: Choose, Connect and Get the app alike (lab af-add W).
            display="secondary"
            title={card.action.label}
            accessibilityLabel={`${card.action.label}, ${card.title}`}
            onPress={card.action.onPress}
          />
        )}
      </View>
      {card.repairFailure ? <ManagedProvisionerRepairFailureNotice failure={card.repairFailure}
        testID={`${props.testID}.repairFailure`} /> : null}
    </View>
  );
}

function AccountsNote(props: Readonly<{ compact: boolean }>) {
  const { theme } = useUnistyles();
  return (
    <View style={styles.note} testID="managed-machines.accounts-note">
      <Icon name="lock" size={14} color={theme.colors.text.tertiary} />
      <Text style={styles.noteText}>
        {props.compact
          ? t('managedMachines.add.accountsNoteShort')
          : t('managedMachines.add.accountsNote')}
      </Text>
    </View>
  );
}

function toneColor(
  theme: ReturnType<typeof useUnistyles>['theme'],
  tone: ManagedStatusTone,
): string {
  return tone === 'ready'
    ? theme.colors.status.connected
    : theme.colors.state.warning.foreground;
}

const styles = StyleSheet.create((theme) => ({
  flow: {
    gap: theme.space.s16,
  },
  flowLead: {
    gap: theme.space.s8,
  },
  // The fold control under the grid: centred (the box shrinks to the link, which starts its own line), at the grid's
  // tight tile gap (8) above it.
  flowFold: {
    alignSelf: 'center',
    marginTop: theme.space.s8,
  },
  flowLocal: {
    gap: theme.space.s8,
  },
  // A sentence with a link in it: the words and the link wrap as one line of meta text.
  flowLine: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'baseline',
    columnGap: theme.space.s4,
  },
  flowNote: {
    color: theme.colors.text.secondary,
  },
  flowInstall: {
    color: theme.colors.text.tertiary,
  },
  skeletonField: {
    gap: theme.space.s8,
  },
  skeletonHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
  },
  // The flow tile's mark slot is the glyph's size: the name bar stands after it, over the tile's own title line.
  skeletonMark: {
    width: FLOW_TILE_GLYPH_SIZE,
    height: FLOW_TILE_GLYPH_SIZE,
    overflow: 'visible',
  },
  skeletonName: {
    position: 'absolute',
    left: FLOW_TILE_GLYPH_SIZE + theme.space.s8,
    top: 0,
    bottom: 0,
    justifyContent: 'center',
  },
  skeletonFooter: {
    alignSelf: 'stretch',
    gap: theme.space.s6,
  },
  skeletonStatus: {
    paddingTop: theme.space.s10,
  },
  footer: {
    alignSelf: 'stretch',
    gap: theme.space.s10,
  },
  // A state word is never cut ("Not ins…", DESIGN-ACCEPT-OWNED-1202 §3): when it and the step don't fit side by side in a
  // narrow card, the step wraps under it, still at the trailing edge.
  footerRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: theme.space.s8,
  },
  statusGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s6,
    flexGrow: 1,
    flexShrink: 0,
    maxWidth: '100%',
  },
  statusDot: {
    height: happierPageTextMetrics('meta').lineHeight,
    justifyContent: 'center',
  },
  status: {
    ...Typography.default(),
    ...happierPageTextMetrics('meta'),
    color: theme.colors.text.secondary,
    flexShrink: 1,
  },
  note: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: theme.space.s8,
  },
  noteText: {
    ...Typography.default(),
    ...happierPageTextMetrics('sectionDescription'),
    color: theme.colors.text.secondary,
    flex: 1,
  },
}));
