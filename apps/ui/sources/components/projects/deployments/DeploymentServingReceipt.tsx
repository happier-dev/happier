import * as React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { DeploymentStepV1 } from '@happier-dev/deployments/contracts/v1';

import {
  HappierFactStrip,
  HappierPressable,
  type HappierFactStripFact,
  type HappierFactStripTextProps,
  type HappierNodeOutlet,
} from '@happier-dev/plugin-ui/presentation';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { useRelativeTime } from '@/components/sessions/agents/presentation/agentActivityClock';
import { formatElapsedDuration } from '@/components/machines/durationWords';
import { DeploymentStepStrip } from './DeploymentStepStrip';
import Reanimated, { FadeIn, FadeOut } from 'react-native-reanimated';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { WordCrossFade } from '@/components/ui/motion/WordCrossFade';
import { motionTokens, resolveInPlaceMorphTiming } from '@/components/ui/motion/motionTokens';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { useDeploymentReceiptBuiltOn } from './DeploymentUploadProvenance';
import {
  deploymentDurationMs,
  deploymentReceiptAtMs,
  deploymentRevisionLabel,
  deploymentServingOutageLabel,
} from './deploymentPresentation';
import type { useDeploymentReceipt } from './useDeploymentReads';
import { GROUPED_SURFACE_RADIUS_PX, PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';

type DeploymentServingReceiptValue = Exclude<
  ReturnType<typeof useDeploymentReceipt>['snapshot']['value'], null | { content: null }
>;

/** A way forward the deploy card offers for the deploy it carries (its receipt, Deploy when finished, the cause's fix). */
export type DeploymentCardAction = Readonly<{ label: string; onPress: () => void; testID: string }>;

/**
 * The deploy the card carries while it runs or after it failed (lab siaR3 Q8): History's title for it ("Deploying
 * 7f3e2b1"), its cause or commit, its steps from the pushed attempt, and the live log band of its receipt.
 */
export type DeploymentCardRun = Readonly<{
  kind: 'running' | 'failed' | 'cancelled' | 'unconfirmed';
  title: string;
  lead: string | null;
  startedAtMs: number | null;
  steps: readonly DeploymentStepV1[];
  /** Optional caption band between the step strip and log band (deploy-flow-final-1203 .rcard .cap4: f-e6/f-e7/f-e8). */
  caption?: Readonly<{ leading?: React.ReactNode; text: string; trailing?: React.ReactNode }> | null;
  /** Dimmed step strip for a cancelled deploy (deploy-flow-final-1203 f-e3). */
  dimmed?: boolean;
  /** The live log band; the card hands it the full-bleed placement, which it takes only when it has a log to show. */
  band: (placement: StyleProp<ViewStyle>) => React.ReactNode;
  /** Null when the host offers the way on itself (Deploy an app's footer keeps Open environment in one place). */
  action: DeploymentCardAction | null;
  secondaryAction?: DeploymentCardAction | null;
  recovery?: React.ReactNode;
}>;

/**
 * The Environment's deploy card, the card that becomes the app (lab `envOv` hero, owner 22:35Z; lab siaR3 Q8, owner
 * 11-28), for every deploy target. Settled, it is Serving now: every part labelled, the address with when it went
 * live, the serving version's cells (Version, Commit, Pull request, Deployed), then one receipt line for how it was
 * built. While a deploy runs the cells fold away and the deploy's step tracks and live log band open in their place;
 * when it serves, the log folds back into the receipt line and the address takes the title. A failed deploy keeps the
 * card, its tracks stopped at the failed step, the log's last lines and the cause's way forward in place. One card,
 * one place: nothing is inserted beside it and nothing jumps. Each cell shows only facts the receipt recorded.
 */
export const DeploymentServingReceipt = React.memo(
  function DeploymentServingReceipt(
    props: Readonly<{
      /** Null while the serving receipt still reads: the same card with its cells pending, so it is never inserted later. */
      receipt: DeploymentServingReceiptValue | null;
      /** A newer deploy failed and this one still serves (lab `envFail`): its own word. */
      still: boolean;
      /** What it runs is not up where it is reached: the version stays named, and the card never says it serves. */
      outage?: 'stopped' | 'down' | null;
      /** The servers don't all run one release: what the Version cell says instead of any single one. `receipt` is null then. */
      noSingleVersion?: string | null;
      address: Readonly<{
        text: string;
        /** Optional leading status indicator (e.g. health-warming spinner for f-e17). */
        leading?: React.ReactNode;
        /** Optional quiet status note beside the address (e.g. "answers soon" for f-e17). */
        statusNote?: string | null;
        /** Quiet body-weight text when no live address exists yet (f-e15). */
        muted?: boolean;
        attention: React.ReactNode;
        actions: React.ReactNode;
      }> | null;
      /**
       * Serving on a Machine with no address yet (f-e15): the card says where it runs and offers Add address. One
       * presentation for the deploy result and the Environment Overview (UI-FIDELITY-R3 R3-9). Ignored when `address`
       * is set. It never says the app answers there: a health check can pass inside the app while no port is
       * published. A passed check only turns the dot green.
       */
      noAddress?: Readonly<{ machine: string; healthy: boolean; onAddAddress?: () => void; testIDPrefix: string }> | null;
      /** Secondary pending custom address row (f-e16 DNS pending: second URL box + CNAME hint + Check again). */
      pendingAddress?: Readonly<{
        text: string;
        status: string;
        hint?: string | null;
        action?: (DeploymentCardAction & Readonly<{ loading?: boolean }>) | null;
      }> | null;
      byYou: boolean;
      phone: boolean;
      onOpenReceipt: () => void;
      logDisclosure?: Readonly<{ expanded: boolean; onPress: () => void; content: React.ReactNode }>;
      /** The deploy running now, or the latest one that failed; null when the card only serves. */
      run?: DeploymentCardRun | null;
      /** The deploy target's name when a platform built it ("Railway"), for the receipt line. */
      platformTitle?: string | null;
      /** The Home the receipt is on, to name the Machine an upload was built on. */
      serverId: string;
      /**
       * Hosted inside ModalCardFrame (deploy-flow-final-1203 f-e1..f-e16): the modal already renders the sheet title,
       * subtitle and footer, so omit the duplicate inner header/label and frame the URL/run boxes cleanly.
       */
      framedInModal?: boolean;
      footerLogOutlet?: HappierNodeOutlet;
    }>,
  ) {
    const { theme } = useUnistyles();
    const { receipt } = props;
    const run = props.run ?? null;
    const noAddress = props.noAddress ?? null;
    const servingLabel = props.outage ? deploymentServingOutageLabel(props.outage)
      : props.still ? t('projects.deployments.overviewStatus.stillServing') : t('projects.deployments.servingNow');
    const address: typeof props.address = props.address ?? (noAddress ? {
      text: t('newApp.deploy.liveNoAddressRunning', { machine: noAddress.machine }),
      muted: true,
      attention: null,
      actions: noAddress.onAddAddress ? (
        <RoundButton
          testID={`${noAddress.testIDPrefix}.addAddress`}
          size="small"
          display="secondary"
          title={t('newApp.deploy.liveAddAddress')}
          leading={<Icon name="globe" size={14} color={theme.colors.text.secondary} />}
          onPress={noAddress.onAddAddress}
        />
      ) : null,
    } : null);
    const timing = resolveInPlaceMorphTiming(useReducedMotionPreference());
    // Only a change of state moves anything: what the card shows at its first paint simply shows.
    const phase = run ? run.kind : 'serving';
    const firstPhase = React.useRef(phase);
    const moved = React.useRef(false);
    if (phase !== firstPhase.current) moved.current = true;
    const entering = moved.current
      ? FadeIn.duration(timing.contentFadeMs).delay(timing.contentDelayMs) : undefined;
    const exiting = moved.current ? FadeOut.duration(timing.coveredFadeMs) : undefined;
    const settledAt = receipt ? deploymentReceiptAtMs(receipt.deployment) : null;
    const framed = props.framedInModal === true;
    const settledAge = useRelativeTime(settledAt ?? 0);
    const facts = receipt && settledAt !== null ? servingCells(receipt, props.byYou, settledAge, framed)
      : props.noSingleVersion ? pendingServingCells(props.noSingleVersion) : pendingServingCells();
    // What built it is the receipt's own record, said as the receipt page says it (R9 D1).
    const builtOn = useDeploymentReceiptBuiltOn(receipt, props.serverId, props.platformTitle ?? null);
    const built = !run && !props.still && receipt ? receiptLine(receipt, builtOn) : null;
    const hasLog = (receipt?.facts.logs.length ?? 0) > 0;
    const disclosure = built?.railpack ? undefined : props.logDisclosure;
    // A phone has no room for that sentence beside its button: the button stands under it, as on the Overview (R6-LIVE D-6).
    const noAddressSaid = noAddress !== null && !props.address;
    const addressStacks = noAddressSaid && props.phone;
    const logLabel = built && (built.railpack || hasLog)
      ? t(built.railpack ? 'projects.deployments.preparation.railpack.buildPlan' : 'projects.deployments.deployLog')
      : null;
    const logExpanded = disclosure?.expanded;
    const onPressLog = disclosure?.onPress ?? props.onOpenReceipt;
    const logLink = React.useMemo(() => logLabel ? (
      <TextLinkButton testID="project-deployments.environment.serving.log" tone="quiet" size="meta"
        label={logLabel} expanded={logExpanded} onPress={onPressLog} />
    ) : null, [logLabel, logExpanded, onPressLog]);
    const footerLogOutlet = framed ? props.footerLogOutlet : undefined;
    const footerLog = footerLogOutlet && !built?.railpack ? logLink : null;
    React.useLayoutEffect(() => { footerLogOutlet?.set(footerLog); }, [footerLogOutlet, footerLog]);
    React.useLayoutEffect(() => () => { footerLogOutlet?.set(null); }, [footerLogOutlet]);
    const inlineLog = footerLog === null ? logLink : null;
    // With nothing serving, the deploy is the card's title (lab siaR3 q8a/q8c); while something serves, its address is.
    const runLeads = run !== null && !address;
    if (framed && !run) {
      // A step that did not apply is finished (R6-LIVE D-5).
      const incompleteSteps = built?.steps.some(step => step.state !== 'succeeded' && step.state !== 'skipped');
      return (
        <View
          style={styles.framedServing}
          testID="project-deployments.environment.serving.card"
        >
          {address ? (
            <View style={[styles.framedAddressBox, addressStacks ? styles.framedAddressBoxStacked : null]}>
              <View style={styles.framedAddressRow}>
                <View style={styles.addressLeading}>
                  {address.leading ?? <StatusDot size={6} color={noAddressSaid && !noAddress?.healthy
                    ? theme.colors.text.tertiary : theme.colors.state.success.foreground} />}
                </View>
                <Text
                  variant={address.muted ? 'body' : 'label'}
                  style={[address.muted ? styles.secondary : styles.primary, styles.framedAddressText]}
                  numberOfLines={addressStacks ? 2 : 1}
                  testID="project-deployments.environment.live"
                >
                  {address.text}
                </Text>
                {address.statusNote ? (
                  <Text
                    variant="meta"
                    style={styles.addressStatusNote}
                    testID="project-deployments.environment.live.statusNote"
                  >
                    {address.statusNote}
                  </Text>
                ) : null}
                {addressStacks ? null : address.actions}
              </View>
              {addressStacks ? <View style={styles.framedAddressActions}>{address.actions}</View> : null}
              {address.attention}
            </View>
          ) : null}
          {props.pendingAddress ? (
            <View style={styles.framedPendingGroup} testID="project-deployments.environment.pendingAddress">
              <View style={styles.framedAddressBox}>
                <View style={styles.pendingAddressRow}>
                  <StatusDot color={theme.colors.state.attention.foreground} size={6} />
                  <Text variant="label" numberOfLines={1} style={styles.pendingAddressText}>
                    {props.pendingAddress.text}
                  </Text>
                  <Text variant="meta" style={styles.pendingAddressStatus}>
                    {props.pendingAddress.status}
                  </Text>
                  {props.pendingAddress.action ? (
                    <RoundButton
                      testID={props.pendingAddress.action.testID}
                      size="small"
                      display="ghost"
                      title={props.pendingAddress.action.label}
                      loading={props.pendingAddress.action.loading}
                      onPress={props.pendingAddress.action.onPress}
                    />
                  ) : null}
                </View>
              </View>
              {props.pendingAddress.hint ? (
                <Text variant="meta" style={styles.pendingAddressHint}>
                  {props.pendingAddress.hint}
                </Text>
              ) : null}
            </View>
          ) : null}
          <HappierPressable
            accessibilityRole="button"
            accessibilityLabel={t('projects.deployments.servingNow')}
            testID="project-deployments.environment.serving.receipt"
            disabled={!receipt}
            onPress={props.onOpenReceipt}
            style={styles.framedFacts}
          >
            <HappierFactStrip
              testID="project-deployments.environment.serving.cells"
              Text={ServingFactText}
              ruleColor={theme.colors.border.subtle}
              layout="columns"
              narrow={props.phone}
              facts={
                props.phone
                  ? facts.map(({ wide: _wide, ...fact }) => fact)
                  : facts
              }
            />
          </HappierPressable>
          {/* A healthy result is quiet (f-e15): only its log is one press away. A step that failed or never finished
              keeps its strip, so what needs the person shows where it happened (UI-FIDELITY-R4 R4-7). */}
          {built && (incompleteSteps || inlineLog) ? (
            <View style={styles.framedBuilt} testID="project-deployments.environment.serving.built">
              {incompleteSteps ? (
                <DeploymentStepStrip variant={props.phone ? 'dots' : 'full'} steps={built.steps}
                  testID="project-deployments.environment.serving.steps" />
              ) : null}
              {inlineLog ? <View style={styles.framedLog}>{inlineLog}</View> : null}
            </View>
          ) : null}
          {disclosure?.expanded ? disclosure.content : null}
        </View>
      );
    }
    // In a sheet the run's heading is the sheet's own head ("Deploying storefront", "Couldn’t deploy", f-e1, f-e9), so the
    // card drops it, and its Cancel stands in the sheet's footer (UI-FIDELITY-R4 R4-3, R6-LIVE N1).
    const omitRunHeader = framed && runLeads;
    return (
      <View
        style={[styles.card, framed ? styles.cardFramed : null]}
        testID="project-deployments.environment.serving.card"
      >
        {omitRunHeader ? null : (
          <View style={styles.top}>
            {/* What leads the card changes in place with one cross-fade: the deploy while it is the news, then the
                address it went live at (lab siaR3 Q8: the address takes the title). */}
            <WordCrossFade wordKey={runLeads ? `${run.kind}:${run.title}` : `${props.outage ?? 'serving'}:${address?.text ?? ''}`}
              durationMs={motionTokens.durationMs.base} style={styles.topText}>
              {runLeads ? <RunTitle run={run} variant="heading" /> : (
                <>
                  <Text variant="meta" style={styles.label}>
                    {servingLabel}
                  </Text>
                  {address ? (
                    <>
                      {address.leading || address.statusNote || address.muted ? (
                        <View style={styles.addressRow}>
                          {address.leading ? <View style={styles.addressLeading}>{address.leading}</View> : null}
                          <Text
                            variant={address.muted ? 'body' : 'heading'}
                            style={[address.muted ? styles.secondary : styles.primary, styles.addressRowText]}
                            numberOfLines={1}
                            testID="project-deployments.environment.live"
                          >
                            {address.text}
                          </Text>
                          {address.statusNote ? (
                            <Text
                              variant="meta"
                              style={styles.addressStatusNote}
                              testID="project-deployments.environment.live.statusNote"
                            >
                              {address.statusNote}
                            </Text>
                          ) : null}
                        </View>
                      ) : (
                        <Text
                          variant="heading" style={styles.primary}
                          numberOfLines={1}
                          testID="project-deployments.environment.live"
                        >
                          {address.text}
                        </Text>
                      )}
                      {/* When it went live is the Deployed cell's; the address line adds only what needs the person. */}
                      {address.attention}
                    </>
                  ) : null}
                </>
              )}
            </WordCrossFade>
            {runLeads && !props.phone ? <RunActions run={run} /> : null}
            {address && !props.phone ? address.actions : null}
          </View>
        )}
        {address && props.phone ? (
          <View style={styles.phoneActions}>{address.actions}</View>
        ) : !omitRunHeader && runLeads && props.phone && hasRunActions(run) ? (
          <View style={styles.phoneActions}><RunActions run={run} /></View>
        ) : null}
        {run ? (
          <Reanimated.View key="run" entering={entering} exiting={exiting} testID="project-deployments.environment.run"
            accessibilityLiveRegion="polite">
            {runLeads ? null : (
              <View style={styles.runLine}>
                <RunTitle run={run} variant="label" />
                {props.phone ? null : <RunActions run={run} />}
              </View>
            )}
            {!runLeads && props.phone && hasRunActions(run) ? <View style={styles.phoneActions}><RunActions run={run} /></View> : null}
            {run.steps.length > 0 ? (
              <View style={omitRunHeader ? styles.tracksFramed : styles.tracks}>
                {/* A phone keeps a dot per step and names the one it is at, with its time (R6-LIVE D-4). */}
                <DeploymentStepStrip variant={props.phone ? 'dots' : 'full'} dimmed={run.dimmed === true} steps={run.steps}
                  activeStepStartedAtMs={run.kind === 'running' ? run.startedAtMs : null}
                  testID="project-deployments.environment.run.steps" />
              </View>
            ) : run.kind === 'running' && (run.startedAtMs === null || !props.platformTitle) ? (
              // Its steps are not recorded or read yet: their place is held so the card does not grow when they are (R9 D4).
              <View style={[omitRunHeader ? styles.tracksFramed : styles.tracks, styles.reserved]} aria-hidden importantForAccessibility="no-hide-descendants"
                pointerEvents="none">
                <DeploymentStepStrip variant={props.phone ? 'dots' : 'full'} steps={RESERVED_STEPS}
                  testID="project-deployments.environment.run.steps.reserved" />
              </View>
            ) : null}
            {run.caption ? (
              <View style={styles.runCaption} testID="project-deployments.environment.run.caption">
                {run.caption.leading ? <View style={styles.runCaptionLeading}>{run.caption.leading}</View> : null}
                <Text variant="body" style={styles.runCaptionText}>{run.caption.text}</Text>
                {run.caption.trailing ? <View style={styles.runCaptionTrailing}>{run.caption.trailing}</View> : null}
              </View>
            ) : null}
            {run.band(run.caption ? styles.bandAfterCaption : styles.band)}
            {run.recovery}
          </Reanimated.View>
        ) : (
          <Reanimated.View key="serving" entering={entering} exiting={exiting}>
            {props.pendingAddress ? (
              <View style={styles.pendingAddressWrap} testID="project-deployments.environment.pendingAddress">
                <View style={styles.pendingAddressRow}>
                  <StatusDot color={theme.colors.state.attention.foreground} size={6} />
                  <Text variant="label" numberOfLines={1} style={styles.pendingAddressText}>
                    {props.pendingAddress.text}
                  </Text>
                  <Text variant="meta" style={styles.pendingAddressStatus}>
                    {props.pendingAddress.status}
                  </Text>
                  {props.pendingAddress.action ? (
                    <RoundButton
                      testID={props.pendingAddress.action.testID}
                      size="small"
                      display="ghost"
                      title={props.pendingAddress.action.label}
                      loading={props.pendingAddress.action.loading}
                      onPress={props.pendingAddress.action.onPress}
                    />
                  ) : null}
                </View>
                {props.pendingAddress.hint ? (
                  <Text variant="meta" style={styles.pendingAddressHint}>
                    {props.pendingAddress.hint}
                  </Text>
                ) : null}
              </View>
            ) : null}
            <HappierPressable
              accessibilityRole="button"
              accessibilityLabel={servingLabel}
              testID="project-deployments.environment.serving.receipt"
              disabled={!receipt}
              onPress={props.onOpenReceipt}
              // Without an address (a database) the facts are what serves: they follow the label directly, never a rule
              // under an empty heading (PAGE-ACCEPT-176 R3-D9).
              style={address ? styles.part : styles.firstPart}
            >
              <HappierFactStrip
                testID="project-deployments.environment.serving.cells"
                Text={ServingFactText}
                ruleColor={theme.colors.border.subtle}
                layout="columns"
                narrow={props.phone}
                // A phone leads with the commit, whole width, then two cells to a row (lab `envOvp`).
                facts={
                  props.phone
                    ? [
                        ...facts.filter((fact) => fact.wide),
                        ...facts.filter((fact) => !fact.wide),
                      ]
                    : facts
                }
              />
            </HappierPressable>
            {built && (built.steps.length > 0 || built.text || built.railpack || hasLog) ? (
              // The last deploy as status (pfc-redesign dEnvOv: "Last deploy · 5 steps" over its strip): what it did and
              // how it was built in one quiet line with its log, then its steps as tracks, never step names as commands.
              <View style={styles.receiptPart} testID="project-deployments.environment.serving.built">
                <View style={styles.receiptLine}>
                  {/* A phone wraps the line rather than cutting the builder's name (R10 D12: "Built on NODE6-…"); there the
                      log stands beside the wrapped words, so no separator trails them. */}
                  {built.text ? <Text variant="meta" numberOfLines={props.phone ? 2 : 1} style={styles.receiptText}>
                    {built.image ? <>{`${built.text} · `}<Text variant="meta" style={styles.receiptIdentifier}>
                      {built.image}</Text></> : built.text}
                  </Text> : null}
                  {logLink}
                </View>
                {built.steps.length > 0 ? (
                  <View style={styles.receiptSteps}>
                    {/* A phone keeps a dot per step and names only the step that needs the person (machine-pick-1204). */}
                    <DeploymentStepStrip variant={props.phone ? 'dots' : 'full'} steps={built.steps}
                      testID="project-deployments.environment.serving.steps" />
                  </View>
                ) : null}
              </View>            ) : null}
            {disclosure?.expanded ? disclosure.content : null}
          </Reanimated.View>
        )}
      </View>
    );
  },
);

/** The deploy's title, then its cause or commit. */
function RunTitle(props: Readonly<{ run: DeploymentCardRun; variant: 'heading' | 'label' }>) {
  const { run } = props;
  const failed = run.kind === 'failed';
  // What went wrong and what to do about it are never cut; what a running deploy builds stays short.
  const running = run.kind === 'running';
  return (
    <View style={styles.runTitle}>
      <Text variant={props.variant} emphasis={props.variant === 'label' ? 'semiBold' : undefined} numberOfLines={running ? 1 : undefined}
        style={failed ? styles.failed : styles.primary} testID="project-deployments.environment.run.title">
        {run.title}
      </Text>
      {run.lead ? <Text variant="meta" numberOfLines={running ? 2 : undefined} style={styles.secondary}>{run.lead}</Text> : null}
    </View>
  );
}

/** Fact text for the serving card: keeps commit and other values on one truncated line (f-e14). */
function ServingFactText(props: HappierFactStripTextProps) {
  return (
    <Text
      variant={props.role === 'headline' ? 'title' : props.role === 'value' ? 'label' : 'meta'}
      style={[
        props.role === 'label' ? styles.factLabel : props.role === 'detail' ? styles.factDetail : styles.factValue,
        props.mono ? styles.factMono : null,
        props.tone === 'danger' ? styles.factDanger : props.tone === 'attention' ? styles.factAttention : null,
      ]}
      numberOfLines={props.role === 'value' ? 1 : props.numberOfLines}
      ellipsizeMode={props.role === 'value' ? 'tail' : undefined}
    >
      {props.children}
    </Text>
  );
}

/** A placeholder step that only measures the strip's height, name and time included, while it is held; never shown. */
const RESERVED_STEPS: readonly DeploymentStepV1[] = [{ id: 'reserved', label: ' ', state: 'running', durationMs: 0 }];

function hasRunActions(run: DeploymentCardRun) {
  return run.action !== null || Boolean(run.secondaryAction);
}

/** The deploy's actions while it runs or after it fails (elapsed time lives under the active step in the strip). */
function RunActions(props: Readonly<{ run: DeploymentCardRun }>) {
  const { action, secondaryAction } = props.run;
  if (!action && !secondaryAction) return null;
  return (
    <View style={styles.runActions}>
      {secondaryAction ? (
        <RoundButton testID={secondaryAction.testID} size="small" display="secondary"
          title={secondaryAction.label} onPress={secondaryAction.onPress} />
      ) : null}
      {action ? <RoundButton testID={action.testID} size="small"
        // The cause's own fix leads; opening the receipt never competes with the page's Deploy.
        {...(props.run.kind === 'failed' && secondaryAction ? {} : { display: 'secondary' as const })}
        title={action.label} onPress={action.onPress} /> : null}
    </View>
  );
}

/**
 * The status line under the serving cells: the last deploy and how many steps it took (its strip beneath says how each
 * went), then what the target built (the services a machine built images for, or where a platform release was built)
 * and the images it pulled. A receipt that recorded none of these still ends in its log, so a settled card always says
 * where its deploy is told (DR4 D5).
 */
function receiptLine(receipt: DeploymentServingReceiptValue, builtOn: string | null) {
  const steps = receipt.content.steps;
  const railpack = receipt.content.ownServer?.railpackBuilds?.[0];
  const services = (pulled: boolean) => [...new Set(receipt.content.images
    .filter((image) => (image.registryReference !== undefined) === pulled).map((image) => image.service))].join(', ');
  const builtServices = services(false);
  const pulledServices = services(true);
  // A Railpack build says what built it, then the image it made (lab siaR3 `r3-rcpt`: "image 3f9c…0e21"); the build's
  // manifest digest is the image's (the receipt owner requires them equal), shortened the way an id is.
  const parts = [
    steps.length > 0 ? t('projects.deployments.overviewStatus.lastDeploySteps', { count: steps.length }) : null,
    ...(railpack ? [
      t('projects.deployments.overviewStatus.builtWithRailpack', { version: railpack.railpackVersion }), railpack.framework,
    ] : [
      builtServices ? t('projects.deployments.overviewStatus.builtServices', { services: builtServices }) : builtOn,
      pulledServices ? t('projects.deployments.overviewStatus.pulledServices', { services: pulledServices }) : null,
    ]),
  ].filter((part): part is string => Boolean(part));
  return {
    text: parts.length > 0 ? parts.join(' · ') : null,
    image: railpack ? t('projects.deployments.overviewStatus.imageDigest', { digest: shortDigest(railpack.manifestDigest) }) : null,
    steps,
    railpack: railpack !== undefined,
  };
}

/** An image digest the way an id is read at a glance: its first and last four characters. */
function shortDigest(digest: string) {
  const hex = digest.replace(/^sha256:/u, '');
  return hex.length > 8 ? `${hex.slice(0, 4)}…${hex.slice(-4)}` : hex;
}

const capitalize = (text: string) => text.length > 0 ? `${text[0]!.toUpperCase()}${text.slice(1)}` : text;

/** The cells every serving receipt has (Version, Deployed), pending as the facts strip's pending cells are. */
function pendingServingCells(version?: string): HappierFactStripFact[] {
  const cell = { key: 'version', testID: 'project-deployments.environment.serving.cells.version',
    label: t('projects.deployments.overviewStatus.cellVersion'), value: version ?? '—' };
  // Settled without one release: when each server's was deployed is on that release's receipt.
  if (version) return [cell];
  return [
    cell,
    { key: 'deployed', testID: 'project-deployments.environment.serving.cells.deployed',
      label: t('projects.deployments.overviewStatus.cellDeployed'), value: '—' },
  ];
}

function servingCells(
  receipt: DeploymentServingReceiptValue,
  byYou: boolean,
  settledAge: string,
  framed: boolean,
): HappierFactStripFact[] {
  const { content, deployment, facts } = receipt;
  const revision = facts.source ? deploymentRevisionLabel(facts.source) : null;
  // A redeploy of the same version keeps a release of the same name: naming it again would tell nothing apart.
  const keptVersion = facts.retainedRollbackTarget ? deploymentRevisionLabel(facts.retainedRollbackTarget) : null;
  const cells: HappierFactStripFact[] = [];
  if (revision)
    cells.push({
      key: 'version',
      testID: 'project-deployments.environment.serving.cells.version',
      label: t('projects.deployments.overviewStatus.cellVersion'),
      value: revision,
      ...(framed ? { mono: true } : {}),
      ...(keptVersion && keptVersion !== revision
        ? { detail: t('projects.deployments.overviewStatus.keptVersion', { version: keptVersion }) }
        : {}),
    });
  if (facts.commitSubject)
    cells.push({
      key: 'commit',
      ...(framed ? {} : { wide: true }),
      label: t('projects.deployments.overviewStatus.cellCommit'),
      value: facts.commitSubject,
      ...(!framed && byYou ? { detail: t('projects.deployments.byYou') } : {}),
    });
  const pullRequest =
    content.sourceIntent?.kind === 'repository'
      ? content.sourceIntent.pullRequestHead?.number
      : undefined;
  if (pullRequest !== undefined)
    cells.push({
      key: 'pullRequest',
      label: t('projects.deployments.overviewStatus.cellPullRequest'),
      value: `#${pullRequest}`,
    });
  const duration = deploymentDurationMs(deployment);
  const relative = capitalize(settledAge);
  cells.push({
    key: 'deployed',
    testID: 'project-deployments.environment.serving.cells.deployed',
    label: t('projects.deployments.overviewStatus.cellDeployed'),
    // In the live flow sheet (FLOW-GRAMMAR 9, f-e14/f-e15/f-e16), "Just now · took N min" stays one single result line.
    // On the Environment overview page (BAG Q8), time stays whole on line 1 and duration sits on line 2.
    value: framed && duration !== null
      ? `${relative} · ${t('projects.deployments.took', { duration: formatElapsedDuration(duration) })}`
      : relative,
    ...(!framed && duration !== null ? { detail: capitalize(t('projects.deployments.took', { duration: formatElapsedDuration(duration) })) } : {}),
  });
  return cells;
}

const styles = StyleSheet.create((theme) => ({
  // Serving now is one card with one padding all round (pfc-redesign r4 dEnvOv REFINE 2, owner 22:35Z).
  card: { padding: PAGE_LIST_METRICS.cardPaddingPx, minWidth: 0 },
  cardFramed: {
    borderWidth: 1,
    borderColor: theme.colors.border.subtle,
    borderRadius: GROUPED_SURFACE_RADIUS_PX,
    overflow: 'hidden',
  },
  framedServing: { minWidth: 0, gap: theme.space.s14 },
  framedAddressBox: {
    borderWidth: 1,
    borderColor: theme.colors.border.subtle,
    borderRadius: GROUPED_SURFACE_RADIUS_PX,
    height: 44,
    justifyContent: 'center',
    paddingHorizontal: theme.space.s14,
    paddingVertical: 0,
    minWidth: 0,
  },
  // The sentence over its button: the box takes their height instead of the one line's.
  framedAddressBoxStacked: { height: 'auto', paddingVertical: theme.space.s12, gap: theme.space.s10 },
  framedAddressActions: { flexDirection: 'row' },
  framedAddressRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, minWidth: 0 },
  framedAddressText: { flex: 1, minWidth: 0 },
  framedPendingGroup: { gap: theme.space.s8, minWidth: 0 },
  framedFacts: { minWidth: 0 },
  framedBuilt: { minWidth: 0, gap: theme.space.s12 },
  framedLog: { alignSelf: 'flex-start' },
  top: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s16 },
  topText: { flex: 1, minWidth: 0, gap: theme.space.s2 },
  addressRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, minWidth: 0 },
  addressLeading: { flexShrink: 0 },
  addressRowText: { flexShrink: 1, minWidth: 0 },
  addressStatusNote: { color: theme.colors.text.tertiary, flexShrink: 0 },
  pendingAddressWrap: {
    marginTop: theme.space.s12,
    paddingTop: theme.space.s12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.subtle,
    gap: theme.space.s6,
  },
  pendingAddressRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, minWidth: 0 },
  pendingAddressText: { color: theme.colors.text.primary, flex: 1, minWidth: 0 },
  pendingAddressStatus: { color: theme.colors.state.attention.textForeground, flexShrink: 0 },
  pendingAddressHint: { color: theme.colors.text.tertiary },
  phoneActions: { marginTop: theme.space.s8, flexDirection: 'row' },
  label: { color: theme.colors.text.tertiary },
  primary: { color: theme.colors.text.primary },
  secondary: { color: theme.colors.text.secondary },
  failed: { color: theme.colors.state.danger.textForeground },
  elapsed: { color: theme.colors.text.tertiary, fontVariant: ['tabular-nums'] },
  // Equal space before and after every rule (lab: one inset all round, 12 between parts).
  part: {
    marginTop: theme.space.s12,
    paddingTop: theme.space.s12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.subtle,
  },
  firstPart: { marginTop: theme.space.s8 },
  runLine: {
    flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s16,
    marginTop: theme.space.s12, paddingTop: theme.space.s12,
    borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.subtle,
  },
  runTitle: { flex: 1, minWidth: 0, gap: theme.space.s2 },
  runActions: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
  tracks: { marginTop: theme.space.s16 },
  tracksFramed: { marginTop: 0 },
  runCaption: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
    marginTop: theme.space.s14,
    marginHorizontal: -PAGE_LIST_METRICS.cardPaddingPx,
    paddingVertical: theme.space.s12,
    paddingHorizontal: PAGE_LIST_METRICS.cardPaddingPx,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.subtle,
  },
  runCaptionLeading: { flexShrink: 0 },
  runCaptionText: { color: theme.colors.text.secondary, flex: 1, minWidth: 0 },
  runCaptionTrailing: { marginLeft: 'auto', flexShrink: 0 },
  // The log is the card's floor (lab siaR3 `r3-log`): edge to edge under the tracks, to the card's bottom corners.
  band: {
    marginTop: theme.space.s16,
    marginHorizontal: -PAGE_LIST_METRICS.cardPaddingPx,
    marginBottom: -PAGE_LIST_METRICS.cardPaddingPx,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.subtle,
    // Its bottom corners follow the sheet's, so the band never paints square corners over the rounded card.
    borderBottomLeftRadius: GROUPED_SURFACE_RADIUS_PX,
    borderBottomRightRadius: GROUPED_SURFACE_RADIUS_PX,
    overflow: 'hidden',
  },
  bandAfterCaption: {
    marginTop: 0,
    marginHorizontal: -PAGE_LIST_METRICS.cardPaddingPx,
    marginBottom: -PAGE_LIST_METRICS.cardPaddingPx,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.subtle,
    borderBottomLeftRadius: GROUPED_SURFACE_RADIUS_PX,
    borderBottomRightRadius: GROUPED_SURFACE_RADIUS_PX,
    overflow: 'hidden',
  },
  receiptPart: {
    marginTop: theme.space.s12, paddingTop: theme.space.s12,
    borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.subtle,
  },
  receiptLine: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: theme.space.s8, rowGap: theme.space.s2 },
  receiptSteps: { marginTop: theme.space.s12 },
  receiptText: { color: theme.colors.text.secondary, flexShrink: 1 },
  receiptIdentifier: { ...Typography.mono(), color: theme.colors.text.secondary },
  // Held places of what a queued deploy has not recorded yet: measured, never seen.
  reserved: { opacity: 0 },
  factDetail: { color: theme.colors.text.secondary },
  factLabel: { color: theme.colors.text.tertiary },
  factValue: { color: theme.colors.text.primary, fontVariant: ['tabular-nums'] },
  factMono: { ...Typography.mono() },
  factDanger: { color: theme.colors.state.danger.textForeground },
  factAttention: { color: theme.colors.state.attention.textForeground },
}));
