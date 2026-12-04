import * as React from 'react';

import { MachineAgentsSection } from '@/components/machines/agents/MachineAgentsSection';
import { MachineSandboxesTab } from '@/components/machines/sandboxes/MachineSandboxesTab';
import { MachineScheduledTab } from '@/components/machines/scheduled/MachineScheduledTab';
import { MachineSecurityTab } from '@/components/machines/security/MachineSecurityTab';
import { MachineIsolationSummaryItem } from '@/components/machines/security/isolation/MachineIsolationSummaryRow';
import { MachineServicesTab } from '@/components/machines/services/MachineServicesTab';
import { MachineSetupTab } from '@/components/machines/setup/MachineSetupTab';
import { MachineProjectWorkSection } from '@/components/projects/workers/MachineProjectWorkSection';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SubjectTriggersSection } from '@/components/workflows/triggers/SubjectTriggersSection';
import { isMachineGuardOn } from '@/sync/domains/machines/guard/useMachineGuardView';
import { useMachineResourcesPolicy } from '@/sync/domains/machines/resources/useMachineResourcesPolicy';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { t } from '@/text';

import { MachineCapabilitiesSection } from './MachineCapabilitiesSection';
import { MachineInventoryBlock } from './MachineInventoryBlock';
import { MachineThisMachineSection } from './MachineThisMachineSection';
import { useMachinePageState } from './machinePageContext';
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
const SETUP_ROOT: MachinePageTabParams = Object.freeze({ id: 'setup' });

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

/**
 * Agents & tools (machine-surfaces-1204 b4): the agents sessions here can run, the skills and MCP servers they get,
 * what Happier manages here (installed tools, apps, plugins), then what the machine is set up with.
 */
export function MachineToolsTab(props: MachinePageTabBodyProps) {
  const { target, onInventoryAttentionCountChange } = useMachinePageState();
  const { binding } = useServerCredentialAccountScopeBinding(props.serverId);
  const scope = binding?.isCurrent() ? binding.scope : null;
  return (
    <>
      <MachineAgentsSection
        serverId={props.serverId}
        machineId={props.machineId}
        machineName={target.machineSentenceName}
        titled
      />
      <MachineCapabilitiesSection
        machineId={props.machineId}
        machineName={props.machineName}
        offline={props.online === false}
      />
      <MachineInventoryBlock
        serverId={props.serverId}
        machineId={props.machineId}
        scope={scope}
        offline={props.online === false}
        onAttentionCountChange={onInventoryAttentionCountChange}
      />
      <MachineSetupTab {...foldedBody(props, SETUP_ROOT)} />
    </>
  );
}

/**
 * Settings: the machine's own settings as they are today (its redesign is round b5's): which project work it takes on,
 * then This machine's rows with Isolation among them, and Guard, which is a page of its own.
 */
export function MachineSettingsTab(props: MachinePageTabBodyProps) {
  const { target } = useMachinePageState();
  const machine = target.machine;
  const { setParams } = props;
  const openIsolation = React.useCallback(
    () => setParams({ id: 'security', page: 'isolation' }),
    [setParams],
  );
  const openGuard = React.useCallback(
    () => setParams({ id: 'guard' }),
    [setParams],
  );
  const guardPolicy =
    useMachineResourcesPolicy({
      serverId: props.serverId,
      machineId: props.machineId,
    }).policy?.guard ?? null;
  if (!machine) return null;
  return (
    <>
      <MachineProjectWorkSection
        serverId={props.serverId}
        machineId={props.machineId}
        machineName={target.machineSentenceName}
      />
      <MachineThisMachineSection
        serverId={props.serverId}
        machine={machine}
        isolationRow={
          <MachineIsolationSummaryItem
            serverId={props.serverId}
            machine={machine}
            machineName={target.machineSentenceName}
            onOpen={openIsolation}
            testID="machine-settings-isolation-row"
          />
        }
      />
      <ItemGroup title={t('machineGuard.tab')}>
        <Item
          testID="machine-settings-guard-row"
          title={t('machineGuard.tab')}
          subtitle={
            guardPolicy === null
              ? undefined
              : isMachineGuardOn(guardPolicy)
                ? t('machineGuard.on')
                : t('machineGuard.off')
          }
          icon={<Icon name="shield" />}
          showChevron
          onPress={openGuard}
        />
      </ItemGroup>
    </>
  );
}
