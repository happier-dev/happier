import * as React from 'react';
import { isHealthCheckEventSourceV1 } from '@happier-dev/protocol/deployments/healthCheckSourceV1';

import { useDeploymentDestinationSignal } from '@/components/appShell/destinations/useDeploymentDestinationSignal';
import { useThisComputerMachineId } from '@/components/machines/add/useMachineAddPaths';
import {
  publishPresentationNotice,
  readPresentationNotices,
  retirePresentationNotice,
  subscribePresentationNotices,
} from '@/components/sessions/presentation/presentationNotices';
import { useNavigationSurfacePlacementActionWriter } from '@/components/ui/navigation/useNavigationSurfacePlacement';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { isPluginEventAutomationTrigger } from '@/sync/domains/automations/automationTypes';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import {
  updateNavigationPlacement,
  type NavigationPlacementPreferences,
} from '@/sync/domains/settings/navigationPlacement';
import {
  recordAppRailArrival,
  useAppRailArrival,
} from '@/sync/domains/state/appRailArrivalsUiState';
import { useStorage } from '@/sync/domains/state/storageStore';
import { resolveVisibleMachinesForActiveServerFromState } from '@/sync/store/domains/machines/resolveMachinesForActiveServerFromState';
import { resolveSessionListHomeSubscriptionKeys } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { ICON_SIZE, Icon, type IconName } from '@/components/ui/icons/Icon';
import { useUnistyles } from 'react-native-unistyles';
import { t } from '@/text';
import { desktopHostKind } from '@/utils/platform/desktopHost';

import type { AppRailArrivalId } from './appRailModel';

/** `live` is true when the fact turned true while the person was here, false when the Account already had it. */
type ArriveCallback = (id: AppRailArrivalId, live: boolean) => void;

/** What a watcher can say about its fact: still loading, settled without it, or settled with it. */
type ArrivalFact = 'unsettled' | 'absent' | 'present';

/** The notice leads with the rail icon the destination just took. */
const ARRIVAL_ICONS: Readonly<Record<AppRailArrivalId, IconName>> = {
  deployments: 'rocket-launch',
  monitoring: 'pulse',
  'app-rail-machines': 'desktop',
};

/** The rail arrivals this device has recorded for the Account and Home (owner 11-28, rail C), as one stable set. */
export function useAppRailArrivals(
  scope: ServerAccountScope | null,
): ReadonlySet<string> {
  const deployments = useAppRailArrival(scope, 'deployments');
  const monitoring = useAppRailArrival(scope, 'monitoring');
  const machines = useAppRailArrival(scope, 'app-rail-machines');
  return React.useMemo(
    () =>
      new Set<string>([
        ...(deployments ? ['deployments'] : []),
        ...(monitoring ? ['monitoring'] : []),
        ...(machines ? ['app-rail-machines'] : []),
      ]),
    [deployments, machines, monitoring],
  );
}

/**
 * Watches, for each rail arrival that has neither arrived nor a placement the person chose, the one fact that
 * brings it onto the rail: a deployed Environment (the activity read's pushed count), a saved Check (the synced
 * Automation catalog), a Machine besides this computer (the Machine inventory). An arrival is recorded once and
 * then its watcher unmounts, so a settled rail reads nothing. One quiet notice offers "Move to More", only when the
 * fact turned true while the person was here: what the Account already had at sign-in joins the rail unannounced.
 */
export function AppRailArrivals(
  props: Readonly<{
    scope: ServerAccountScope | null;
    arrived: ReadonlySet<string>;
    preferences: NavigationPlacementPreferences;
    titles: Readonly<Record<AppRailArrivalId, string>>;
  }>,
) {
  const { scope } = props;
  const [announcing, setAnnouncing] = React.useState<AppRailArrivalId | null>(
    null,
  );
  const arrive: ArriveCallback = useEventCallback(
    (id: AppRailArrivalId, live: boolean) => {
      if (scope && recordAppRailArrival(scope, id) && live) setAnnouncing(id);
    },
  );
  const done = React.useCallback(() => setAnnouncing(null), []);
  const watching = (id: AppRailArrivalId) =>
    scope !== null &&
    !props.arrived.has(id) &&
    props.preferences.placements[id] === undefined;
  return (
    <>
      {watching('deployments') ? (
        <DeploymentsArrivalFact onArrive={arrive} />
      ) : null}
      {watching('monitoring') ? (
        <MonitoringArrivalFact onArrive={arrive} />
      ) : null}
      {watching('app-rail-machines') && scope ? (
        <MachinesArrivalFact scope={scope} onArrive={arrive} />
      ) : null}
      {announcing ? (
        <AppRailArrivalNotice
          key={announcing}
          id={announcing}
          title={props.titles[announcing]}
          preferences={props.preferences}
          onDone={done}
        />
      ) : null}
    </>
  );
}

/** A fact seen settled without it, then with it, arrived live; first seen with it, the Account already had it. */
function useArriveWhen(
  id: AppRailArrivalId,
  fact: ArrivalFact,
  onArrive: ArriveCallback,
) {
  const sawAbsent = React.useRef(false);
  React.useEffect(() => {
    if (fact === 'absent') sawAbsent.current = true;
    else if (fact === 'present') onArrive(id, sawAbsent.current);
  }, [fact, id, onArrive]);
}

const DeploymentsArrivalFact = React.memo(function DeploymentsArrivalFact(
  props: Readonly<{ onArrive: ArriveCallback }>,
) {
  const { onArrive } = props;
  useDeploymentDestinationSignal(React.useCallback((live: boolean) => onArrive('deployments', live), [onArrive]));
  return null;
});

const MonitoringArrivalFact = React.memo(function MonitoringArrivalFact(
  props: Readonly<{ onArrive: ArriveCallback }>,
) {
  // The catalog record, not a per-mutation scan: it re-derives only when an Automation changes (useAutomations).
  const automations = useStorage((state) =>
    state.isDataReady ? state.automations : null,
  );
  const fact = React.useMemo<ArrivalFact>(() => {
    if (automations === null) return 'unsettled';
    return Object.values(automations).some((automation) =>
      automation.triggers.some(
        (trigger) =>
          isPluginEventAutomationTrigger(trigger) &&
          isHealthCheckEventSourceV1(trigger),
      ),
    )
      ? 'present'
      : 'absent';
  }, [automations]);
  useArriveWhen('monitoring', fact, props.onArrive);
  return null;
});

const MachinesArrivalFact = React.memo(function MachinesArrivalFact(
  props: Readonly<{ scope: ServerAccountScope; onArrive: ArriveCallback }>,
) {
  // Only a desktop app has a computer of its own; elsewhere every Machine is one besides it.
  const [desktop] = React.useState(() => desktopHostKind() !== null);
  const thisMachineId = useThisComputerMachineId(undefined, desktop);
  const { scope } = props;
  const machineListScope = React.useMemo(() => {
    const homeKeys = resolveSessionListHomeSubscriptionKeys(scope.serverId);
    return {
      machineListByServerId: homeKeys,
      machineListStatusByServerId: homeKeys,
      machines: true as const,
    };
  }, [scope.serverId]);
  const fact = useStorage(
    React.useCallback(
      (
        state: Parameters<
          typeof resolveVisibleMachinesForActiveServerFromState
        >[0],
      ): ArrivalFact => {
        const machines = resolveVisibleMachinesForActiveServerFromState(
          state,
          scope,
        );
        let others = 0;
        for (const machine of machines)
          if (machine.id !== thisMachineId) others += 1;
        // Before the desktop's own daemon names this computer, one Machine might be it.
        const mightBeThisComputer =
          others === 1 && desktop && thisMachineId === null;
        if (others > 1 || (others === 1 && !mightBeThisComputer))
          return 'present';
        // "Absent" is only said by a completed Machine list: socket rows and warm hydration are not one.
        return state.machineListStatusByServerId?.[scope.serverId] ===
          'idle' && !mightBeThisComputer
          ? 'absent'
          : 'unsettled';
      },
      [desktop, scope, thisMachineId],
    ),
    machineListScope,
  );
  useArriveWhen('app-rail-machines', fact, props.onArrive);
  return null;
});

/**
 * The one quiet notice of an arrival, with "Move to More" through the rail's placement Action. It mounts the
 * placement writer only while the notice is shown and stays until a pressed move settles.
 */
function AppRailArrivalNotice(
  props: Readonly<{
    id: AppRailArrivalId;
    title: string;
    preferences: NavigationPlacementPreferences;
    onDone: () => void;
  }>,
) {
  const write = useNavigationSurfacePlacementActionWriter('appRail');
  const { theme } = useUnistyles();
  const iconColor = theme.colors.text.secondary;
  const latest = React.useRef({
    write,
    preferences: props.preferences,
    onDone: props.onDone,
  });
  latest.current = {
    write,
    preferences: props.preferences,
    onDone: props.onDone,
  };
  const { id, title } = props;
  React.useEffect(() => {
    const key = `app-rail-arrival:${id}`;
    let pending: Promise<unknown> | null = null;
    let finished = false;
    publishPresentationNotice({
      key,
      severity: 'info',
      message: t('navigationPlacement.railArrival', { title }),
      emphasis: title,
      leading: <Icon name={ARRIVAL_ICONS[id]} size={ICON_SIZE.sm} color={iconColor} />,
      action: {
        label: t('navigationPlacement.moveToMore'),
        run: () => {
          pending = latest.current.write(
            updateNavigationPlacement(
              latest.current.preferences,
              id,
              'overflow',
            ),
          );
        },
      },
    });
    const stop = subscribePresentationNotices(() => {
      if (
        finished ||
        readPresentationNotices().some((notice) => notice.key === key)
      )
        return;
      finished = true;
      void Promise.resolve(pending).finally(() => latest.current.onDone());
    });
    return () => {
      stop();
      if (!finished) retirePresentationNotice(key);
    };
  }, [iconColor, id, title]);
  return null;
}
