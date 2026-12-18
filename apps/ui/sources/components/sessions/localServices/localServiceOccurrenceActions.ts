import type { LocalServiceLaunchTarget, LocalServiceLauncherState } from '@/sync/domains/local/services/launch';
import type { useSessionTerminalActionExecute } from '@/components/sessions/terminal/useSessionTerminalWorkspace';

/** Attach retained supervisor output through the existing terminal presentation Action. */
export function openLocalServiceTerminal(
  target: Pick<LocalServiceLaunchTarget, 'terminalView'>,
  execute: ReturnType<typeof useSessionTerminalActionExecute>,
) {
  return target.terminalView
    ? execute('session.terminals.open', { target: target.terminalView })
    : Promise.resolve(null);
}

/** Retained native generation and, when supplied by its launcher, the exact serving checkout. */
export type LocalServiceLogOccurrence = Readonly<{
  machineId: string;
  serviceId: string;
  expectedGeneration: string;
  name: string;
  workspace?: LocalServiceLaunchTarget['workspace'];
  restartTarget?: LocalServiceLaunchTarget;
}>;

/** Native output is always addressed to the supervisor's exact occurrence. */
export function readLocalServiceLogOccurrence(target: LocalServiceLaunchTarget): LocalServiceLogOccurrence | null {
  if (target.sourceClass?.kind !== 'managed_service') return null;
  return {
    machineId: target.machineId,
    serviceId: target.id,
    expectedGeneration: target.sourceClass.managedServiceId,
    name: target.title,
    workspace: target.workspace,
  };
}

/**
 * The launcher feed's current target for exactly this occurrence: its service and its native generation. A
 * replaced generation or a sibling Service is a different occurrence and reads as none.
 */
export function selectLocalServiceOccurrenceTarget(
  state: Pick<LocalServiceLauncherState, 'targetsById'> | null | undefined,
  occurrence: Pick<LocalServiceLogOccurrence, 'serviceId' | 'expectedGeneration'>,
): LocalServiceLaunchTarget | null {
  const target = state?.targetsById.get(occurrence.serviceId);
  return target?.sourceClass?.kind === 'managed_service'
    && target.sourceClass.managedServiceId === occurrence.expectedGeneration ? target : null;
}
