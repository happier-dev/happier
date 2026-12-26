import { afterEach, expect, it } from 'vitest';
import * as React from 'react';
import { HEALTH_CHECK_DOMAIN_REMOVED_REASON_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createServiceCheckRowFixture } from '@/dev/testkit/fixtures/serviceCheckRowFixtures';
import {
  createProviderSettingsAccountHarness,
  createProviderSettingsHarness,
  installProviderSettingsRpcBoundary,
} from '@/dev/testkit/harness/providerSettingsHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

const rpc = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
await loadSyncSingletonForTests();
const { ServiceCheckList } = await import('./ServiceCheckList');
const { ServiceCheckObservations } = await import('./ServiceCheckObservations');
const { readServiceCheckFacts, serviceCheckCauseText } = await import('./serviceCheckPresentation');

afterEach(async () => {
  standardCleanup();
  await account.reset();
  rpc.reset();
});

const NOW = Date.UTC(2026, 11, 25, 8, 0, 0);
const removed = 'This address was removed, so it can’t be checked';

/** "Opening hours" passed until its address was removed; "Shop" beside it still passes. */
function savedRows() {
  const shop = createServiceCheckRowFixture({ key: 'shop', target: 'shop.example.test', state: 'passing', nowMs: NOW });
  const opening = createServiceCheckRowFixture({ key: 'opening', target: 'opening-hours.example.test', state: 'passing', nowMs: NOW });
  if (opening.lastResults.kind !== 'available') throw new Error('Expected saved results');
  const checks = opening.lastResults.checks.map(check => ({ ...check, result: { status: 'unknown' as const, observedAt: NOW,
    cause: { kind: 'http' as const, vantage: 'outside' as const, observerMachineId: 'machine', reason: HEALTH_CHECK_DOMAIN_REMOVED_REASON_V1 },
    evidence: check.result.evidence } }));
  return { shop, opening: { ...opening, lastResults: { ...opening.lastResults, checks } } };
}

it('says in the Monitoring list that a check’s address was removed, and only there', async () => {
  const { shop, opening } = savedRows();
  const list = (row: typeof shop) => renderScreen(<ServiceCheckList rows={[row]} scope={null} selection={{ selectedKey: null, onSelect: () => {}, onSelectedRow: () => {} }}
    offlineObservers={new Set()} testID="checks" accessibilityLabel="Checks" />);
  expect((await list(opening)).getTextContent()).toContain(removed);
  standardCleanup();
  expect((await list(shop)).getTextContent()).not.toContain(removed);
});

it('says it on the check’s own page instead of only "Unknown"', async () => {
  const { opening } = savedRows();
  const facts = readServiceCheckFacts(opening.lastResults);
  const shown = facts.checks[0]!;
  const screen = await renderScreen(<ServiceCheckObservations facts={facts} shown={shown} keyFlow={null} enabled stale={false}
    causeText={serviceCheckCauseText(shown.result.cause)} observerName={null} nowMs={NOW} />);
  expect(screen.getTextContent()).toContain(removed);
  expect(screen.getTextContent()).not.toContain(HEALTH_CHECK_DOMAIN_REMOVED_REASON_V1);
});
