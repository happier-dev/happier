import * as React from 'react';
import { View } from 'react-native';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { MachineServiceRowV1Schema, type MachineServiceRowV1 } from '@happier-dev/protocol/actions/specs/machine/services';

import { MachineTabSubHead } from '@/components/machines/page/MachineTabSubHead';
import { DeploymentServiceCopies, DeploymentServiceCopiesScope, type DeploymentServiceCopiesScopeProps } from '@/components/projects/deployments/DeploymentServiceCopies';
import { EnvironmentServiceRows } from '@/components/projects/deployments/DeploymentEnvironmentDetail';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { BareSectionContent } from '@/components/ui/lists/BareSectionContent';
import { FactStrip } from '@/components/ui/lists/FactStrip';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';

const MACHINE = 'specimen-machine';
const ENVIRONMENT = createDeploymentEnvironmentHeaderV1({ id: 'specimen-copies' });
const AUTOMATIC = { least: 1, most: 4, targetCpu: 80 } as const;

function row(name: string, copies: number, configuration: object = {}): MachineServiceRowV1 {
  return MachineServiceRowV1Schema.parse({ serviceId: `instance/${name}`, name, authority: 'project', lifecyclePurpose: 'deployment',
    generation: 'generation', state: 'running', environmentId: ENVIRONMENT.id,
    deployment: { deploymentId: 'serving', installationId: 'installation', service: { kind: 'deployment', machineId: MACHINE,
      environmentId: ENVIRONMENT.id, environmentInstanceId: 'instance', composeService: name, serviceId: `instance/${name}` } },
    configuration: { replicas: copies, ports: [], ...configuration }, runningCopies: copies,
    lastCopyChange: { when: Date.now() - 120_000, from: 1, to: 2, reason: 'cpu', cpuPercent: 92 },
    capabilities: { start: false, stop: false, restart: true, logs: true, accounting: true } });
}

const ROWS = [row('web', 2), row('worker', 3), row('scheduler', 1, { copiesUnavailable: 'container_name' })];
const LIST = { rows: ROWS, usageFor: () => undefined, refresh: async () => {} } as unknown as
  React.ComponentProps<typeof EnvironmentServiceRows>['list'];

function scope(web: 'automatic' | 'fixed'): Omit<DeploymentServiceCopiesScopeProps, 'children'> {
  return { environment: ENVIRONMENT, serverId: 'specimen-server', accountId: 'specimen-account',
    definition: { kind: 'repository', ref: 'main', compose: { path: 'compose.yaml', profiles: [], services: ROWS.map(({ name }) => name),
      copiesPerComputer: [{ service: 'web', copies: web === 'automatic' ? AUTOMATIC : 2 }, { service: 'worker', copies: 3 }] } },
    machines: [{ id: MACHINE, name: 'fathom-1' }], active: false, local: { machineId: MACHINE, rows: ROWS, offline: false },
    apply: async () => { throw new Error('specimen'); }, requestApproval: () => {}, refresh: () => {} };
}

/** Dev-only: the Copies control where people meet it, in an Environment's service rows and under a service's facts. */
export function ServiceCopiesSpecimen(props: Readonly<{ view: 'environment' | 'service'; mode: 'automatic' | 'fixed' }>) {
  const copies = React.useMemo(() => scope(props.mode), [props.mode]);
  if (props.view === 'environment') return <ItemList>
    <ItemGroup title="What runs" surface="none">
      <EnvironmentServiceRows services={ROWS.map(({ name }) => ({ name, reference: 'nginx:1.28.0-alpine' }))}
        neverStarted={false} stoppedService={null} serverId="specimen-server" environmentId={ENVIRONMENT.id} machineId={MACHINE}
        machineName="fathom-1" place="fathom" targetLinkId={null} canDeploy={false} restart={null}
        review={{ pendingId: null, request: () => {}, open: () => {} }} list={LIST} copies={copies}
        onOpenLogs={() => {}} connections={[]} map={null} />
    </ItemGroup>
  </ItemList>;
  return <ItemList>
    <MachineTabSubHead title="web" back={null} description="fathom · Production · Compose">
      <View style={{ flexDirection: 'row', marginTop: 12 }}><RoundButton size="small" display="secondary" title="Restart" onPress={() => {}} /></View>
    </MachineTabSubHead>
    <ItemGroup surface="none" header="none">
      <BareSectionContent>
        <View style={{ height: 16 }} />
        <FactStrip facts={[{ key: 'health', label: 'Health', value: 'Running' }, { key: 'replicas', label: 'Replicas', value: '2 declared' }]} />
      </BareSectionContent>
      <BareSectionContent>
        <DeploymentServiceCopiesScope {...copies}><DeploymentServiceCopies service="web" /></DeploymentServiceCopiesScope>
      </BareSectionContent>
    </ItemGroup>
    <ItemGroup title="Usage" surface="none">{null}</ItemGroup>
  </ItemList>;
}
