import * as React from 'react';

import { MachineScheduledTab } from '@/components/machines/scheduled/MachineScheduledTab';
import { MachineServicesTab } from '@/components/machines/services/MachineServicesTab';
import { SubjectTriggersSection } from '@/components/workflows/triggers/SubjectTriggersSection';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';

import { useMachinePowerProvider } from '@/components/settings/machines/managed/machinePowerProvider';

import { MachineLookedAfterBySection } from './MachineLookedAfterBySection';
import { MachinePageStateContext } from './machinePageContext';

import {
  isMachinePageTabRoot,
  type MachinePageTabBodyProps,
  type MachinePageTabParams,
} from './machinePageTabQuery';

/** A tab that folded into another (round A): its body, rendered at its root inside the tab that now holds it. */
function foldedBody(
  props: MachinePageTabBodyProps,
  params: MachinePageTabParams,
): MachinePageTabBodyProps {
  return { ...props, params };
}

const SCHEDULED_ROOT: MachinePageTabParams = Object.freeze({ id: 'scheduled' });

/**
 * Services (machine-surfaces-1204 b3): everything that runs here and whether it is up, in one tab. The services list
 * and its pages as shipped, then at its root who looks after the machine (Always-On), what runs on a schedule and the
 * automations that start work here.
 */
export function MachineServicesHubTab(props: MachinePageTabBodyProps) {
  const triggerSubject = React.useMemo(
    () => ({ kind: 'machine' as const, machineId: props.machineId }),
    [props.machineId],
  );
  const { binding } = useServerCredentialAccountScopeBinding(props.serverId);
  // The page already reads this Machine's managed record: its provider says whether the Home can power it.
  const page = React.useContext(MachinePageStateContext);
  const managed = page?.managedEnrolled ?? null;
  const provider = useMachinePowerProvider(props.serverId, props.machineId, managed);
  return (
    <>
      <MachineServicesTab {...props} />
      {isMachinePageTabRoot(props.params) ? (
        <>
          <MachineLookedAfterBySection serverId={props.serverId} machineId={props.machineId} machineName={props.machineName}
            online={props.online === true} provider={provider} accountScope={binding?.isCurrent() ? binding.scope : null} />
          <MachineScheduledTab {...foldedBody(props, SCHEDULED_ROOT)} />
          <SubjectTriggersSection
            subject={triggerSubject}
            subjectName={props.machineName}
            serverId={props.serverId}
            offlineStatedAbove={props.online === false}
            machineIsShared={page?.target.machine?.isShared === true}
          />
        </>
      ) : null}
    </>
  );
}
