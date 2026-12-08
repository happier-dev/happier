import { describe, expect, it, vi } from 'vitest';
import { HealthCheckSourceConfigV1Schema } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { readHealthAlertReadiness, resolveHealthAlertReadiness } from './readiness';

const source = { kind: 'available' as const, revision: 'saved-revision', enabled: true,
  source: HealthCheckSourceConfigV1Schema.parse({ v: 1, subject: { kind: 'environment', environmentId: 'environment' },
    checks: [{ checkId: 'http', kind: { pluginId: 'happier.machine.services', localId: 'http' },
      binding: { kind: 'healthCheck' }, config: {}, periodMs: 1000, consecutiveFailuresBeforeAlerting: 1 }],
    alerts: { channels: [{ channelId: 'mail', destination: { connectionId: 'saved-mail' } }], phases: ['open', 'recovered'] } }) };
const context = { controllerMachineId: 'controller', controllerOnline: true,
  observerMachineId: 'observer', observerOnline: true,
  destinations: [{ kind: 'ready' as const }] };

describe('saved health alert readiness', () => {
  it('consumes saved wiring and provider destination verdict without sending an alert', () => {
    expect(readHealthAlertReadiness({ ...context, source }))
      .toMatchObject({ status: 'ready', reason: 'health_alerts_configured' });
    expect(readHealthAlertReadiness({ ...context, source, destinations: [{ kind: 'unavailable', reason: 'connection_disabled' }] }))
      .toMatchObject({ status: 'unavailable', reason: 'connection_disabled' });
  });
  it('preserves unconfigured, explicit off, paused and missing recovery wiring', () => {
    expect(readHealthAlertReadiness({ ...context, source: { kind: 'unconfigured' } }))
      .toMatchObject({ status: 'actionNeeded', reason: 'health_alerts_required' });
    expect(readHealthAlertReadiness({ ...context, source: { ...source,
      source: { ...source.source, alerts: undefined } } }))
      .toMatchObject({ status: 'actionNeeded', reason: 'health_alerts_required' });
    expect(readHealthAlertReadiness({ ...context, source: { ...source,
      source: { ...source.source, alerts: { channels: [], phases: ['open', 'recovered'] } } } }))
      .toMatchObject({ status: 'actionNeeded', reason: 'health_alerts_off' });
    expect(readHealthAlertReadiness({ ...context, source: { ...source, enabled: false } }))
      .toMatchObject({ status: 'actionNeeded', reason: 'health_alerts_paused' });
    expect(readHealthAlertReadiness({ ...context, source: { ...source,
      source: { ...source.source, alerts: { ...source.source.alerts!, phases: ['open'] } } } }))
      .toMatchObject({ status: 'actionNeeded', reason: 'health_alert_phases_required' });
  });
  it('requires the admitted observer and controller presence and preserves source failure', () => {
    expect(readHealthAlertReadiness({ ...context, source, observerMachineId: null }))
      .toMatchObject({ status: 'actionNeeded', reason: 'health_observer_required' });
    expect(readHealthAlertReadiness({ ...context, source, observerOnline: false }))
      .toMatchObject({ status: 'unavailable', reason: 'health_observer_offline' });
    expect(readHealthAlertReadiness({ ...context, source, controllerOnline: false }))
      .toMatchObject({ status: 'unavailable', reason: 'health_alert_controller_offline' });
    expect(readHealthAlertReadiness({ ...context, source, controllerOnline: null }))
      .toMatchObject({ status: 'unavailable', reason: 'health_alert_controller_presence_unavailable' });
    expect(readHealthAlertReadiness({ ...context, source: { kind: 'unavailable', code: 'source_access_denied' } }))
      .toMatchObject({ status: 'unavailable', reason: 'source_access_denied' });
  });
  it('resolves destinations lazily only when source, wiring and presence gates pass', async () => {
    const core = { controllerMachineId: 'controller', controllerOnline: true,
      observerMachineId: 'observer', observerOnline: true };
    const skipped = vi.fn(async () => ({ ok: true as const, destinations: [{ kind: 'ready' as const }] }));
    expect(await resolveHealthAlertReadiness({ ...core, source: { ...source, enabled: false }, resolveDestinations: skipped }))
      .toMatchObject({ status: 'actionNeeded', reason: 'health_alerts_paused' });
    expect(await resolveHealthAlertReadiness({ ...core, source: { ...source,
      source: { ...source.source, alerts: { channels: [], phases: ['open', 'recovered'] } } }, resolveDestinations: skipped }))
      .toMatchObject({ status: 'actionNeeded', reason: 'health_alerts_off' });
    expect(await resolveHealthAlertReadiness({ ...core, controllerOnline: false, source, resolveDestinations: skipped }))
      .toMatchObject({ status: 'unavailable', reason: 'health_alert_controller_offline' });
    expect(skipped).not.toHaveBeenCalled();

    const resolveReady = vi.fn(async (channels: readonly { channelId: string }[]) => ({
      ok: true as const, destinations: channels.map(() => ({ kind: 'ready' as const })),
    }));
    expect(await resolveHealthAlertReadiness({ ...core, source, resolveDestinations: resolveReady }))
      .toMatchObject({ status: 'ready', reason: 'health_alerts_configured' });
    expect(resolveReady).toHaveBeenCalledTimes(1);
    expect(resolveReady).toHaveBeenCalledWith(source.source.alerts!.channels);

    const resolveCatalogFailure = vi.fn(async () => ({ ok: false as const, errorCode: 'catalog_unavailable' }));
    expect(await resolveHealthAlertReadiness({ ...core, source, resolveDestinations: resolveCatalogFailure }))
      .toMatchObject({ status: 'unavailable', reason: 'catalog_unavailable' });
  });
});
