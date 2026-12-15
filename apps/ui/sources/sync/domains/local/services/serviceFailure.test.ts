import { describe, expect, it, vi } from 'vitest';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key, args) => JSON.stringify([key, args]).includes('acme.capture/proxy')
        ? 'Optional integration acme.capture/proxy is unavailable.' : key });
});

import { LocalServiceLaunchTargetV1Schema } from '@happier-dev/protocol/local/services/launcher/v1';
import { resolveListenersLostService, resolveLocalServiceOccurrenceFault, resolveLocalServiceOutput } from './serviceFailure';

describe('a failed start\'s output', () => {
    it('names the refused integration in Review output', () => {
        const output = resolveLocalServiceOutput({ diagnostics: [{
            severity: 'warning',
            code: 'service_launch_environment_unavailable',
            integration: { pluginId: 'acme.capture', localId: 'proxy' },
        }] });
        expect(output?.lines).toEqual(['Optional integration acme.capture/proxy is unavailable.']);
    });

    it('reads one line per printed line, each once, however the supervisor reported them', () => {
        // The supervisor reports a stderr chunk as one diagnostic and, separately, a line it already holds.
        const output = resolveLocalServiceOutput(
            { diagnostics: [{ code: 'stderr', message: "Error: Cannot find module './config/lumen.local.json'\nLumen web exited before it was ready (exit 1)." }] } as never,
            { lastStderrLine: "Error: Cannot find module './config/lumen.local.json'" } as never,
        );
        expect(output?.lines).toEqual([
            "Error: Cannot find module './config/lumen.local.json'",
            'Lumen web exited before it was ready (exit 1).',
        ]);
    });
});

describe('an occurrence\'s own fault', () => {
    const managed = (serviceState: string, diagnostics?: unknown[]) => LocalServiceLaunchTargetV1Schema.parse({
        id: 'web', source: 'managed_service', machineId: 'machine', title: 'web', confidence: 'high', state: 'available',
        serviceState, actions: [], sourceClass: { kind: 'managed_service', managedServiceId: 'generation-1' },
        ...(diagnostics ? { diagnostics } : {}),
    });

    it.each(['failed', 'unhealthy'] as const)('reads the supervisor diagnostics of a %s occurrence', state => {
        const fault = resolveLocalServiceOccurrenceFault(managed(state, [
            { code: 'process_exit', severity: 'error', message: 'web exited before it was ready (exit 1).' }]));
        expect(fault).toMatchObject({ state, serviceName: 'web', diagnosticCode: 'process_exit' });
        expect(fault?.recovery?.lines).toEqual(['web exited before it was ready (exit 1).']);
    });

    it('is a fault without output when the supervisor reported none', () => {
        expect(resolveLocalServiceOccurrenceFault(managed('failed'))).toMatchObject({ state: 'failed', diagnosticCode: null, recovery: null });
    });

    it.each(['running', 'healthy', 'starting', 'stopped'])('reads no fault for a %s occurrence, whatever warnings it carries', state => {
        expect(resolveLocalServiceOccurrenceFault(managed(state, [
            { code: 'service_launch_environment_unavailable', severity: 'warning', message: 'An optional integration is unavailable.' }]))).toBeNull();
    });

    it.each(['running', 'healthy'])('reads a %s occurrence that carries the lost-listeners code as listenersLost, with no output to review', state => {
        expect(resolveLocalServiceOccurrenceFault(managed(state, [
            { code: 'launch_listeners_lost', severity: 'warning', message: 'English message from the daemon.' }])))
            .toEqual({ state: 'listenersLost', serviceName: 'web', diagnosticCode: 'launch_listeners_lost', recovery: null });
    });

    it('finds the checkout\'s lost-listeners service among its targets, so project-wide Logs cannot say Capture on', () => {
        const lost = managed('running', [{ code: 'launch_listeners_lost', severity: 'warning', message: 'x' }]);
        const fine = managed('running');
        expect(resolveListenersLostService({ targetsById: new Map([['a', fine], ['b', lost]]) }))
            .toMatchObject({ fault: { state: 'listenersLost', serviceName: 'web' }, target: lost });
        expect(resolveListenersLostService({ targetsById: new Map([['a', fine]]) })).toBeNull();
        expect(resolveListenersLostService(null)).toBeNull();
    });

    it('reads no fault for no occurrence', () => {
        expect(resolveLocalServiceOccurrenceFault(null)).toBeNull();
    });
});
