import * as React from 'react';

import { MonitoringBody } from '@/components/monitoring/MonitoringScreen';
import { SharedServiceCheckPageBody } from '@/components/projects/deployments/ServiceCheckPage';
import { projectSharedServiceChecks, type ServiceCheckRow, type SharedServiceCheckRead } from '@/components/projects/deployments/sharedServiceChecks';
import { ItemList } from '@/components/ui/lists/ItemList';
import { createSharedHealthItemFixture } from '@/dev/testkit/fixtures/sharedServiceCheckFixtures';

/**
 * Dev-only specimen of Monitoring and the Check page for a member of shared Environments (D42): the real page, list,
 * detail and state lines over one answer of the saved-check observer, as a watcher Machine sends it.
 * `?who=member&state=ready|loading|partial|unpublished|offline|denied|failed|none`, `?view=page|list|cards`.
 */
export const SHARED_SERVICE_CHECK_STATES = ['ready', 'loading', 'partial', 'unpublished', 'offline', 'denied', 'failed', 'none'] as const;
export type SharedServiceCheckState = typeof SHARED_SERVICE_CHECK_STATES[number];

const NOW = Math.floor(Date.now() / 60_000) * 60_000;
const SCOPE = Object.freeze({ serverId: 'specimen-server', accountId: 'specimen-account' });
const MAYA = { machineId: 'maya-server', installationId: 'installation-maya', authorAccountId: 'maya' } as const;
const TOMAS = { machineId: 'hetzner-fsn1', installationId: 'installation-tomas', authorAccountId: 'tomas' } as const;
const PEOPLE = new Map([['maya', 'Maya Chen'], ['tomas', 'Tomás Ferreira']]);
const ENVIRONMENTS = new Map([['invoicing', 'Cedar Invoicing'], ['support', 'Support desk']]);
const ITEMS = [
  { ...createSharedHealthItemFixture({ id: 'receipt', name: 'Receipt page', triggerId: 't-receipt', now: NOW, state: 'down' }), environmentId: 'invoicing', ...MAYA },
  { ...createSharedHealthItemFixture({ id: 'checkout', name: 'Checkout', kind: 'keyFlow', triggerId: 't-checkout', now: NOW, state: 'up' }), environmentId: 'invoicing', ...MAYA },
  { ...createSharedHealthItemFixture({ id: 'desk', triggerId: 't-desk', now: NOW, state: 'up' }), environmentId: 'support', ...TOMAS },
  { ...createSharedHealthItemFixture({ id: 'mail', name: 'Incoming mail', triggerId: 't-mail', now: NOW, state: 'never' }), environmentId: 'support', ...TOMAS },
];
const refused = (who: typeof MAYA | typeof TOMAS, code: string, checks: number) => ({ ...who, environmentId: 'invoicing', code, retryable: true,
  triggerIds: Array.from({ length: checks }, (_, index) => `${who.machineId}-${index}`) });

const READS: Readonly<Record<SharedServiceCheckState, SharedServiceCheckRead>> = {
  ready: { kind: 'ready', value: { items: ITEMS, unavailable: [] } },
  loading: { kind: 'loading', triggerCount: 3 },
  partial: { kind: 'ready', value: { items: ITEMS.slice(0, 2), unavailable: [refused(TOMAS, 'target_unavailable', 2)] } },
  unpublished: { kind: 'ready', value: { items: ITEMS.slice(2), unavailable: [refused(MAYA, 'installation_key_unbound', 2)] } },
  offline: { kind: 'ready', value: { items: [], unavailable: [refused(MAYA, 'target_unavailable', 1)] } },
  denied: { kind: 'failed', code: 'source_access_denied', retryable: false },
  failed: { kind: 'failed', code: 'deployment_read_failed', retryable: true },
  none: { kind: 'ready', value: { items: [], unavailable: [] } },
};

export function SharedServiceChecksSpecimen(props: Readonly<{ state: SharedServiceCheckState; view: 'page' | 'list' | 'cards' }>) {
  const [retrying, setRetrying] = React.useState(false);
  const shared = React.useMemo(() => ({ ...projectSharedServiceChecks(SCOPE, READS[props.state], ENVIRONMENTS, PEOPLE),
    retrying, retry: () => setRetrying((value) => !value) }), [props.state, retrying]);
  const [selectedKey, setSelectedKey] = React.useState<string | null>(null);
  const selection = React.useMemo(() => ({ selectedKey, onSelect: (row: ServiceCheckRow) => setSelectedKey(row.key), onSelectedRow: () => {} }), [selectedKey]);
  const [shown] = shared.rows;
  return props.view === 'page' && shown ? (
    <ItemList testID="services.check.page"><SharedServiceCheckPageBody row={shown} /></ItemList>
  ) : (
    <ItemList pageColumn="wide">
      <MonitoringBody rows={[]} shared={shared} scope={SCOPE} view={props.view === 'cards' ? 'grid' : 'list'} onView={() => {}}
        selection={selection} pending={null} reading={false} more={null} />
    </ItemList>
  );
}
