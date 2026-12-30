import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { FOLDER_FILE_ARRIVED_EVENT_REF_V1 } from '@happier-dev/protocol/plugins/events/machineServiceObservationV1';
import { resolveManagedMachineEnrollmentRolesV1 } from '@happier-dev/protocol/machines/roles/machineRolesV1';

import { SetupOriginRow } from '@/components/automations/editor/presentPluginEventAutomationSetupSurface';
import { MonitoringBody } from '@/components/monitoring/MonitoringScreen';
import type { ServiceCheckSelection } from '@/components/projects/deployments/ServiceCheckList';
import { ServiceCheckPageBody } from '@/components/projects/deployments/ServiceCheckPage';
import type { ManagedConfiguredCheckRow } from '@/components/store/inventory/managedOperationalInventory';
import { ItemList } from '@/components/ui/lists/ItemList';
import { WorkflowTriggerBlock } from '@/components/workflows/triggers/WorkflowTriggerBlock';
import { createMachineFixture, createMachineMetadataFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScope, useServerScopedMachine } from '@/sync/domains/state/storage';

const MACHINE_ID = 'specimen-sandbox';
const ROLES = resolveManagedMachineEnrollmentRolesV1({ kind: 'guestProcess', installationId: MACHINE_ID } as never)!;
const noop = () => {};
const SELECTION: ServiceCheckSelection = { selectedKey: null, onSelect: noop, onSelectedRow: noop };

function check(scope: ServerAccountScope, key: string, host: string, observedMinutesAgo?: number): ManagedConfiguredCheckRow {
  const result = { status: 'up', observedAt: Date.now() - (observedMinutesAgo ?? 0) * 60_000, latencyMs: 142, evidence: { v: 1, items: [] } };
  return { kind: 'configuredCheck', key, scope, automationId: `automation-${key}`, triggerId: 'trigger-1',
    native: { name: host, templateVersion: 1, enabled: true, triggers: [] },
    definitionFacts: { kind: 'available', observerMachineId: MACHINE_ID, checks: [{ checkId: 'http', name: 'HTTP', targetLabel: host,
      titleTarget: { kind: 'host', label: host }, periodMs: 60_000, domainId: null, keyFlow: null }] },
    lastResults: observedMinutesAgo === undefined ? { kind: 'neverObserved' } : { kind: 'available', checks: [{ checkId: 'http',
      result, recentResults: [result], recentResultsCoverage: 'complete' }] },
  } as never;
}
const FOLDER_TRIGGER = { kind: 'pluginEvent', value: null, eventRef: FOLDER_FILE_ARRIVED_EVENT_REF_V1, watcherMachineId: MACHINE_ID } as const;

/** Dev-only: saved checks and a trigger on a sandbox, whose roles leave out the one that watches. `manages={false}`: a person who may not change roles. */
export function ChecksRoleOffSpecimen(props: Readonly<{ view: 'page' | 'list' | 'cards'; manages: boolean }>) {
  const scope = useActiveServerAccountScope();
  return scope ? <ScopedChecksRoleOff {...props} scope={scope} /> : null;
}

function ScopedChecksRoleOff({ scope, ...props }: Readonly<{ view: 'page' | 'list' | 'cards'; manages: boolean; scope: ServerAccountScope }>) {
  const rows = React.useMemo(() => [check(scope, 'new', 'shop.acme.dev'), check(scope, 'old', 'billing.acme.dev', 190)] as const, [scope]);
  const known = useServerScopedMachine(scope.serverId, MACHINE_ID) !== null;
  React.useEffect(() => {
    if (known) return;
    const base = createMachineFixture({ id: MACHINE_ID, active: true, activeAt: Date.now(), presenceProtocolVersion: 1,
      metadata: { ...createMachineMetadataFixture({ displayName: 'Preview sandbox' }), rolesV1: ROLES } } as never);
    void publishMachineInventoryForTest(scope, [{ ...base, access: { custodian: { accountId: 'owner', displayName: 'Ada' }, role: props.manages ? 'manage' : 'use',
      resourceMode: 'plain', accessState: 'ready' } } as typeof base]);
  }, [known, props.manages, scope]);
  if (!known) return null;
  if (props.view !== 'page') return <ItemList pageColumn="wide">
    <MonitoringBody rows={rows} scope={scope} view={props.view === 'cards' ? 'grid' : 'list'} onView={noop} selection={SELECTION}
      pending={null} reading={false} more={null} />
  </ItemList>;
  return (
    <ItemList testID="services.check.page">
      <ServiceCheckPageBody row={rows[0]} />
      <View style={styles.block}>
        <SetupOriginRow label="Check from" machineId={MACHINE_ID} serverId={scope.serverId} chooseWatcher={() => false} />
      </View>
      <View style={styles.block}>
        <WorkflowTriggerBlock testID="specimen-trigger" title="A file arrives in Invoices" when={FOLDER_TRIGGER} enabled incomplete={false}
          startOptions={[]} onSelectStart={noop} onChangeWhen={noop} onRemove={noop} machineId={MACHINE_ID} serverId={scope.serverId}
          eventEdit={{ automationId: 'automation-folder', triggerId: 'trigger-1' }} />
      </View>
    </ItemList>
  );
}

const styles = StyleSheet.create(theme => ({ block: { padding: theme.space.s16 } }));
