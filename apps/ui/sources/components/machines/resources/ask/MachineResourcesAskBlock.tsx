import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable, joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import {
  HubComposerSuggestionList,
  type HomeComposerSuggestionFill,
} from '@/components/hub/composer/suggestions/HubComposerSuggestions';
import { ComposerBannerCollapseProvider } from '@/components/sessions/composerBanners/ComposerBannerCollapseProvider';
import { NewSessionScreenEntry } from '@/components/sessions/new/NewSessionScreenEntry';
import { useNewSessionDraftDockPresentation } from '@/components/sessions/new/hooks/useNewSessionDraftPresentation';
import { NewSessionEmbeddedHostProvider } from '@/components/sessions/new/navigation/newSessionHost';
import { focusNewSessionComposerWhenPresented } from '@/components/sessions/new/navigation/newSessionComposerFocus';
import { useNewSessionEmbeddedHostState } from '@/components/sessions/new/navigation/useNewSessionEmbeddedHostState';
import { useNewSessionShellHost } from '@/components/sessions/new/navigation/newSessionEntry';
import { openSessionAuthoringAction } from '@/sync/ops/actions/sessionAuthoringActions';
import {
  resolveAgentInputBandStyle,
  resolveAgentInputPanelEdgeStyle,
  resolveAgentInputPanelInnerShadowStyle,
  resolveAgentInputPanelMaterial,
  resolveAgentInputPanelShadowStyle,
} from '@/components/sessions/agentInput/components/agentInputChromeStyles';
import { isGlassComposerSurface } from '@/components/sessions/agentInput/composerSurfaceStyle';
import { GlassSurface } from '@/components/ui/glass/GlassSurface';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Text } from '@/components/ui/text/Text';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { readHappierStorageBytes } from '@/components/machines/storage/storageViewModel';
import { useAutomationsSupport } from '@/hooks/server/useAutomationsSupport';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { resolveDefaultDirectoryForMachine } from '@/utils/sessions/machineDefaultDirectory';
import { useServerScopedMachineRecordSelection } from '@/sync/store/hooks';
import { ownsMachineOfflineAlert, useMachineOfflineAlertConsent } from '@/sync/domains/machines/resources/useMachineOfflineAlert';
import { useMachineResourceSummary } from '@/sync/domains/machines/resources/useMachineResourceSummary';
import { useMachineResourcesPolicy } from '@/sync/domains/machines/resources/useMachineResourcesPolicy';
import { useMachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { useMachineStorageSummary } from '@/sync/domains/machines/storage/useMachineStorageSummary';
import { useMachineProcesses } from '@/sync/domains/machines/processes/useMachineProcesses';
import { selectMachineProcessesLeftBehind } from '@/sync/domains/machines/processes/selectMachineProcessesLeftBehind';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { useSetting } from '@/sync/store/settingsReadHooks';
import { captureActiveServerAccountScopeLifetime, selectActiveServerAccountScopeForServer } from '@/sync/domains/scope/activeServerAccountScope';
import { Modal } from '@/modal';
import { describeMachinePresenceSummary, type MachineRuntimePresence } from '@/utils/sessions/machinePresenceLine';
import { isMachineGuardOn } from '@/sync/domains/machines/guard/useMachineGuardView';
import { t } from '@/text';
import { useDefaultRoleEngineEntry, useRoleEngineCatalog } from '@/components/roles/catalog/useRoleEnginePresentation';
import { useDeviceType } from '@/utils/platform/responsive';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';

import { deriveMachineResourceSuggestions, type MachineResourceSuggestionSubject } from './machineResourceSuggestions';

/**
 * "Ask an agent" (plan 60 AGW-11, lab `ra` A1/A1b/A1p): the last block of a Resources tab. The real
 * embedded New Session composer, bound to this machine, and three prompts written from what the page
 * shows right now. Pressing a prompt fills the composer; sending opens an ordinary session there.
 * Offline, there is no embedded composer; last-report prompts fill the global New Session draft.
 * `compact` (the Overview, lab b1 `ask`): the composer rests as one line with its prompts as chips; the line or a chip
 * opens that same composer in place.
 */
export const MachineResourcesAskBlock = React.memo(
  function MachineResourcesAskBlock(
    props: Readonly<{
      serverId: string;
      machineId: string;
      machineName: string;
      /** The open tab's subject (Setup, Security); the resource tabs when absent. */
      subject?: MachineResourceSuggestionSubject;
      presentation?: 'composer' | 'compact';
      runtimePresence?: MachineRuntimePresence;
    }>,
  ) {
    const presence = useMachinePresenceSummary(props.serverId, props.machineId);
    const runtimePresence = props.runtimePresence ?? describeMachinePresenceSummary(presence);
    const online = runtimePresence.online;
    // Ask starts at the home intent of whoever the session runs as, never the daemon's absolute home:
    // on a separate-users Machine the member's folder comes from the New Session placement owner.
    const targets = React.useMemo(() => [{ serverId: props.serverId, machineId: props.machineId }], [props.serverId, props.machineId]);
    const directory = useServerScopedMachineRecordSelection(targets, state => {
      const machine = resolveServerScopedMachine(state, props.serverId, props.machineId);
      return machine ? resolveDefaultDirectoryForMachine({ machineId: props.machineId, machines: [machine], recentPaths: [] }) || undefined
        : undefined;
    });
    const fillGlobalComposer = React.useCallback(async (suggestion: HomeComposerSuggestionFill) => {
      const lifetime = captureActiveServerAccountScopeLifetime();
      const scope = selectActiveServerAccountScopeForServer(lifetime?.scope ?? null, props.serverId);
      // A Machine on a Home other than the active Account's has no Account to open New Session in.
      if (!lifetime || !scope) {
        Modal.alert(t('common.error'), t('errors.operationFailed'));
        return;
      }
      // The authoring owner shows a refusal or a waiting approval.
      await openSessionAuthoringAction({ seed: { prompt: suggestion.prompt } }, lifetime);
    }, [props.serverId]);

    const compact = props.presentation === 'compact';
    const phone = useDeviceType() === 'phone';
    return (
      <ItemGroup
        surface="none"
        title={t('machineResources.ask.title')}
        // Offline, the machine page has already said so once (its Overview banner): the block just offers the prompts,
        // which open a new session wherever the person chooses. Online, the head is one line on every tab (lab b1
        // `ask`): the title and what the agent does, as its meta, so the composer starts right under it; a phone's title stands alone.
        {...(online && !phone ? { description: t('machineResources.ask.compactDescription'), descriptionPlacement: 'inline' as const } : {})}
      >
        <View testID="machine-resources-ask" style={styles.stack}>
          {online ? (
            <AskComposer
              key={`${props.serverId}:${props.machineId}`}
              serverId={props.serverId}
              machineId={props.machineId}
              machineName={props.machineName}
              directory={directory}
              subject={props.subject}
              compact={compact}
            />
          ) : (
            <AskSuggestions {...props} online={online} directory={directory} onFill={fillGlobalComposer}
              compact={compact} unreachableFromHome={runtimePresence.unreachableFromHome} />
          )}
        </View>
      </ItemGroup>
    );
  },
);

/** The composer is bound to this machine: the draft's placement starts here, and prompts fill it. */
const AskComposer = React.memo(function AskComposer(
  props: Readonly<{
    serverId: string;
    machineId: string;
    machineName: string;
    directory: string | undefined;
    subject?: MachineResourceSuggestionSubject;
    compact: boolean;
  }>,
) {
  const initialParams = React.useMemo(() => ({
    spawnServerId: props.serverId,
    machineId: props.machineId,
    ...(props.directory ? { directory: props.directory } : {}),
  }), [props.directory, props.machineId, props.serverId]);
  const { host, markDemanded } = useNewSessionEmbeddedHostState(initialParams);
  const setHostParams = host.setParams;
  const hostDraftId = typeof host.params.draftId === 'string' ? host.params.draftId : null;
  const draftId = hostDraftId ?? `machine-ask:${props.machineId}`;
  const demand = markDemanded;
  // One draft, one editor (F21, as Home's composer): while the New Session dock is shown on this page (the header's
  // Start session opens it), the page's own composer yields to it and the prompts fill the dock instead.
  const shell = useNewSessionShellHost();
  const docked = shell?.visible === true;
  const [openedByPerson, setOpenedByPerson] = React.useState(false);
  const scope = useActiveServerAccountScope(props.serverId);
  const { hasText } = useNewSessionDraftDockPresentation(scope, hostDraftId);
  const opened = !props.compact || openedByPerson || hasText;
  // Pressing the line means typing next: the composer takes focus once its draft is presented (as Home's does).
  const [focusOnOpen, setFocusOnOpen] = React.useState(false);
  const open = React.useCallback(() => {
    if (docked && shell) {
      shell.open();
      return;
    }
    markDemanded();
    setOpenedByPerson(true);
    setFocusOnOpen(true);
  }, [docked, markDemanded, shell]);
  React.useLayoutEffect(() => {
    if (focusOnOpen && hostDraftId) return focusNewSessionComposerWhenPresented(hostDraftId);
  }, [focusOnOpen, hostDraftId]);
  const fill = React.useCallback(
    (suggestion: HomeComposerSuggestionFill) => {
      const params = {
        suggestedPrompt: suggestion.prompt,
        suggestedDirectory: suggestion.placement?.directory,
        spawnServerId: suggestion.placement?.serverId ?? props.serverId,
        machineId: suggestion.placement?.machineId ?? props.machineId,
      };
      if (docked && shell) {
        shell.host.setParams(params);
        shell.open();
        return;
      }
      markDemanded();
      setHostParams(params);
      setOpenedByPerson(true);
    },
    [docked, markDemanded, props.machineId, props.serverId, setHostParams, shell],
  );
  const composerShown = opened && !docked;
  // The prompts belong to their composer: one in-group step under it, well inside the pause between sections. One
  // stable wrapper, so opening the compact line never remounts the prompts.
  return (
    <View testID={composerShown ? 'machine-resources-ask.composer-group' : undefined}
      style={composerShown ? styles.composerGroup : styles.stack}>
      {!opened ? <AskLine serverId={props.serverId} machineId={props.machineId} machineName={props.machineName} onPress={open} /> : docked ? null : <View
        testID="machine-resources-ask.composer"
        onFocus={demand}
        onPointerEnter={demand}
        onTouchStart={demand}
      >
        <NewSessionEmbeddedHostProvider host={host}>
          <ComposerBannerCollapseProvider key={draftId}>
            {/* The editor is its own chunk, so the Machines page does not carry New Session. */}
            <React.Suspense fallback={null}>
              <NewSessionScreenEntry
                presentation="embedded"
                // The lab's minimal ask box: which model answers; the page is the context and fixes the Machine.
                composerControlPreset="compact"
                inputPlaceholder={t('machineResources.ask.placeholder', { machine: props.machineName })}
              />
            </React.Suspense>
          </ComposerBannerCollapseProvider>
        </NewSessionEmbeddedHostProvider>
      </View>}
      <AskSuggestions {...props} online={true} onFill={fill} />
    </View>
  );
});

/**
 * The composer at rest on the Overview (lab b1 `ask`): one line in the composer's own material, edge and corner, so opening
 * it changes only what is inside. It names the machine it asks about and, at its end, the agent that would answer there;
 * pressing it opens the composer.
 */
function AskLine(props: Readonly<{ serverId: string; machineId: string; machineName: string; onPress: () => void }>) {
  const { theme } = useUnistyles();
  const glass = isGlassComposerSurface({ setting: useSetting('composerSurfaceStyle') });
  const placeholder = t('machineResources.ask.placeholder', { machine: props.machineName });
  const catalog = useRoleEngineCatalog(props.serverId);
  const agent = useDefaultRoleEngineEntry({ ...catalog, machineId: props.machineId, loadInventory: false })?.title;
  return (
    <HappierPressable testID="machine-resources-ask.line" accessibilityRole="button" accessibilityLabel={placeholder}
      onPress={props.onPress} style={glass ? styles.lineShadowGlass : styles.lineShadow}>
      {({ hovered }) => (
        <GlassSurface {...resolveAgentInputPanelMaterial({ theme, glass })} style={[styles.line, glass ? styles.lineInnerShadow : null]}>
          <Icon name="sparkle" size={ICON_SIZE.xs} color={theme.colors.text.tertiary} />
          <Text variant="body" numberOfLines={1} style={[styles.lineText, { color: hovered ? theme.colors.text.secondary : theme.colors.input.placeholder }]}>
            {placeholder}
          </Text>
          <Text testID="machine-resources-ask.line.target" variant="meta" numberOfLines={1} style={styles.lineTarget}>
            {joinHappierFacts(...(agent ? [agent] : []), props.machineName)}
          </Text>
          <Icon name="arrow-right" size={ICON_SIZE.xs} color={theme.colors.text.tertiary} />
        </GlassSurface>
      )}
    </HappierPressable>
  );
}

type AskSuggestionsProps = Readonly<{
  unreachableFromHome?: boolean;
  compact?: boolean;
  serverId: string;
  machineId: string;
  machineName: string;
  directory: string | undefined;
  subject?: MachineResourceSuggestionSubject;
  online: boolean;
  onFill: (suggestion: HomeComposerSuggestionFill) => void;
}>;

function AskSuggestions(props: AskSuggestionsProps) {
    // The retained composer owns its draft and launch. Only the passive suggestions stop observing.
    if (!useLayoutPresentationActive()) return null;
    return props.online ? <PresentedAskSuggestions {...props} /> : <OfflineAskSuggestions {...props} />;
}

function OfflineAskSuggestions(props: AskSuggestionsProps) {
    const { serverId, machineId } = props;
    const targets = React.useMemo(() => [{ serverId, machineId }], [serverId, machineId]);
    const owned = useServerScopedMachineRecordSelection(targets, state =>
        ownsMachineOfflineAlert(resolveServerScopedMachine(state, serverId, machineId)));
    const enabled = useMachineOfflineAlertConsent(props);
    return <PresentedAskSuggestions {...props} canOfferOfflineAlert={owned && enabled === false && !props.unreachableFromHome} />;
}

/** Only the prompt tiles consume resource reports; launch commands consume placement. */
function PresentedAskSuggestions(props: AskSuggestionsProps & Readonly<{ canOfferOfflineAlert?: boolean }>) {
    const language = usePreferredLanguage();
    const { online, directory } = props;
    const summary = useMachineResourceSummary({
      serverId: props.serverId,
      machineId: props.machineId,
    });
    const policy = useMachineResourcesPolicy({
      serverId: props.serverId,
      machineId: props.machineId,
    });
    // Observe the reports the tabs already hold; Ask never creates sampling demand.
    const storage = useMachineStorageSummary({ serverId: props.serverId, machineId: props.machineId, enabled: false });
    const processes = useMachineProcesses({ serverId: props.serverId, machineId: props.machineId,
      scope: 'happier', view: 'owners', active: false });
    const automations = useAutomationsSupport({ scopeKind: 'spawn', serverId: props.serverId });
    const happierStorageBytes = storage.summary ? readHappierStorageBytes(storage.summary) : null;
    const leftBehindCount = processes.answer?.state === 'live'
      ? selectMachineProcessesLeftBehind(processes.answer.leftBehind).count : null;
    const asleep = useMachinePresenceSummary(props.serverId, props.machineId).nativeState === 'asleep';
    const reported = summary?.kind === 'reporting' ? summary.summary : null;
    const lastReport = online ? null : reported;
    const lastStorageReportAt = online ? null : storage.summary?.sizedAt ?? null;
    const memoryPressure = reported?.memory.pressure;
    const diskAvailableBytes = reported?.disk.availableBytes ?? null;
    const diskTotalBytes = reported?.disk.totalBytes ?? null;
    const diskTone = reported?.disk.tone;
    const calm = reported !== null && summary?.kind === 'reporting' && summary.attention?.level === 'calm';
    // Whether Guard is on comes from its one owner (any rule on), as Overview and Settings say (R4-7).
    const guardOn = policy.policy?.guard ? isMachineGuardOn(policy.policy.guard) : null;
    const previousSuggestions = React.useRef<ReturnType<typeof deriveMachineResourceSuggestions>>(undefined);
    const suggestions = React.useMemo(
      () =>
        deriveMachineResourceSuggestions({
          machine: {
            serverId: props.serverId,
            machineId: props.machineId,
            name: props.machineName,
            directory: directory ?? '',
          },
          online,
          canOfferOfflineAlert: props.canOfferOfflineAlert,
          asleep,
          lastReport,
          lastStorageReportAt,
          calm,
          memoryPressure,
          ...(diskTone !== undefined
            ? {
                disk: {
                  availableBytes: diskAvailableBytes,
                  totalBytes: diskTotalBytes,
                  tone: diskTone,
                },
              }
            : {}),
          guardOn,
          happierStorageBytes,
          leftBehindCount,
          automationsEnabled: automations.enabled,
          subject: props.subject,
          compact: props.compact === true,
        }, previousSuggestions.current),
      [
        language,
        props.compact,
        props.canOfferOfflineAlert,
        props.subject,
        automations.enabled,
        calm,
        guardOn,
        happierStorageBytes,
        leftBehindCount,
        directory,
        props.machineId,
        props.machineName,
        online,
        asleep,
        props.serverId,
        lastReport,
        lastStorageReportAt,
        memoryPressure,
        diskAvailableBytes,
        diskTotalBytes,
        diskTone,
      ],
    );
    React.useEffect(() => {
      previousSuggestions.current = suggestions;
    }, [suggestions]);
    return <HubComposerSuggestionList suggestions={suggestions} onFill={props.onFill} {...(props.compact ? { presentation: 'chips' as const } : {})} />;
}

const styles = StyleSheet.create((theme) => ({
  // A sheetless section (anatomy): the composer is its own card and the prompts their own tiles.
  stack: {
    gap: theme.space.s12,
  },
  // The composer's band already pads below its card; together they make the one in-group step to the prompts.
  composerGroup: {
    gap: theme.space.s12 - resolveAgentInputBandStyle(theme).paddingBottom,
  },
  // The composer's corner and material, at one line's height (lab b1 `ask`).
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s10,
    paddingVertical: theme.space.s12,
    paddingLeft: theme.space.s14,
    paddingRight: theme.space.s14,
    borderRadius: theme.parts.composer.radius,
    ...resolveAgentInputPanelEdgeStyle(theme),
  },
  lineShadow: resolveAgentInputPanelShadowStyle(theme, false),
  lineShadowGlass: resolveAgentInputPanelShadowStyle(theme, true),
  lineInnerShadow: resolveAgentInputPanelInnerShadowStyle(theme),
  lineText: {
    flex: 1,
    minWidth: 0,
  },
  lineTarget: {
    flexShrink: 1,
    maxWidth: '50%',
    color: theme.colors.text.tertiary,
  },
}));
