import * as React from 'react';
import { View } from 'react-native';

import { MachineWatchOffNotice } from '@/components/machines/security/MachineWatchOffNotice';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { useServerScopedMachineLabel } from '@/sync/store/hooks';
import { resolveUnknownAccountActorName } from '@/sync/domains/account/accountActorPresentation';
import { t } from '@/text';

import { ServiceCheckObservations } from './ServiceCheckObservations';
import { readServiceCheckFacts, serviceCheckListFacts, serviceCheckMeasurementCause, serviceCheckStale, serviceCheckStatusTone } from './serviceCheckPresentation';
import type { SharedServiceCheckRow } from './sharedServiceChecks';
import { useServiceCheckIdleObservers } from './useServiceCheckOfflineObservers';

const m = 'projects.deployments.monitoring' as const;

/** What a colleague's check is, under its name: its kind, the Environment it watches and who set it up. */
export function sharedServiceCheckMeta(row: SharedServiceCheckRow): string {
  const { kind, title } = serviceCheckListFacts(row);
  const environment = row.environment.title;
  return [
    // An unnamed check is titled by its kind and Environment already.
    kind && !title.startsWith(kind) ? kind : null,
    environment && !title.includes(environment) ? environment : null,
    row.setUpBy ? t(`${m}.setUpBy`, { name: row.setUpBy }) : null,
  ].filter(Boolean).join(' · ');
}

/**
 * A colleague's check on a shared Environment, in the Check page's own body (ServiceCheckObservations): what it has
 * observed, then who set it up, where the person's own check has its settings. It reads; nothing here changes the check.
 */
export function SharedServiceCheckDetail(props: Readonly<{ row: SharedServiceCheckRow; nowMs?: number }>) {
  const { row } = props;
  const facts = readServiceCheckFacts(row.lastResults);
  const shown = facts.checks.find((check) => serviceCheckStatusTone(check.result.status) !== null) ?? facts.checks[0] ?? null;
  const observerId = row.definitionFacts.kind === 'available' ? row.definitionFacts.observerMachineId : null;
  const observer = useServerScopedMachineLabel(row.scope.serverId, observerId);
  const rows = React.useMemo(() => [row], [row]);
  const stale = serviceCheckStale(row, useServiceCheckIdleObservers(rows, row.scope));
  const name = row.setUpBy ?? resolveUnknownAccountActorName('value');
  return (
    <View testID={`services.sharedCheck.${row.automationId}.${row.triggerId}`}>
      <MachineWatchOffNotice testID="services.sharedCheck.roleOff" serverId={row.scope.serverId} machineId={observerId} watches="checks" />
      <ServiceCheckObservations facts={facts} shown={shown} keyFlow={null} enabled={row.native.enabled} stale={stale}
        causeText={shown ? serviceCheckMeasurementCause(shown.result) : null} note={t(`${m}.sharedCause`, { name })}
        observerName={observer} nowMs={props.nowMs ?? Date.now()} />
      <ItemGroup title={t(`${m}.sharedOwnerTitle`)} testID="services.sharedCheck.owner">
        <Item testID="services.sharedCheck.owner.name" title={name} subtitle={t(`${m}.sharedOwnerBody`)} mode="info" />
      </ItemGroup>
    </View>
  );
}
