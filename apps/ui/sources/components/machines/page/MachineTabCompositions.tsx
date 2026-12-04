import * as React from 'react';

import { MachineSandboxesTab } from '@/components/machines/sandboxes/MachineSandboxesTab';
import { MachineScheduledTab } from '@/components/machines/scheduled/MachineScheduledTab';
import { MachineSecurityTab } from '@/components/machines/security/MachineSecurityTab';
import { MachineServicesTab } from '@/components/machines/services/MachineServicesTab';
import { SubjectTriggersSection } from '@/components/workflows/triggers/SubjectTriggersSection';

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
const SANDBOXES_ROOT: MachinePageTabParams = Object.freeze({ id: 'sandboxes' });

/**
 * Services (machine-surfaces-1204 b3): everything that runs here and whether it is up, in one tab. The services list
 * and its pages as shipped, then at its root what runs on a schedule and the automations that start work here.
 */
export function MachineServicesHubTab(props: MachinePageTabBodyProps) {
  const triggerSubject = React.useMemo(
    () => ({ kind: 'machine' as const, machineId: props.machineId }),
    [props.machineId],
  );
  return (
    <>
      <MachineServicesTab {...props} />
      {isMachinePageTabRoot(props.params) ? (
        <>
          <MachineScheduledTab {...foldedBody(props, SCHEDULED_ROOT)} />
          <SubjectTriggersSection
            subject={triggerSubject}
            subjectName={props.machineName}
            serverId={props.serverId}
            offlineStatedAbove={props.online === false}
          />
        </>
      ) : null}
    </>
  );
}

/** Security as shipped, with the sandboxes this machine hosts under it at its root (they were their own tab). */
export function MachineSecurityHubTab(props: MachinePageTabBodyProps) {
  return (
    <>
      <MachineSecurityTab {...props} />
      {isMachinePageTabRoot(props.params) ? (
        <MachineSandboxesTab {...foldedBody(props, SANDBOXES_ROOT)} />
      ) : null}
    </>
  );
}
