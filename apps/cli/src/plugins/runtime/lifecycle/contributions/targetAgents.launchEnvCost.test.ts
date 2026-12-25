import { afterEach, describe, expect, it, vi } from 'vitest';

import { createUnavailablePluginServices } from '../../invocation/services/unavailable';
import type { CreateAgentInvocationServices } from '../../invocation/services/types';
import type { ContributionRuntimeRegistration } from '../../api/registrationRightsHost';
import type { ActivationTarget } from '../activation/targets';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { createTargetAgentRuntimeRegistry } from './targetAgents';

describe('targetAgents external-session launch environment caching', () => {
    const previousHome = process.env.HOME;

    afterEach(() => {
        if (previousHome === undefined) delete process.env.HOME;
        else process.env.HOME = previousHome;
    });

    it('reuses the frozen native launch environment across repeated external-session polls and invalidates on env changes', async () => {
        const services = createUnavailablePluginServices();
        const observedEnvs: Array<Readonly<Record<string, string>> | undefined> = [];
        const createAgentInvocationServices = vi.fn(async (
            params: Parameters<CreateAgentInvocationServices>[0],
        ) => {
            observedEnvs.push(params.environment);
            return services;
        });
        const registry = createTargetAgentRuntimeRegistry({
            agents: [{ id: 'assistant', pluginId: 'acme.agent.env' }],
            activationTargets: [{
                pluginId: 'acme.agent.env',
                manifest: createPluginManifestV2Fixture({ id: 'acme.agent.env', version: '1.0.0' }),
                sourceSpec: { kind: 'bundled', locator: 'acme.agent.env' },
                provenance: 'first_party',
                manifestPath: '/tmp/acme.agent.env/plugin.json',
                pluginRootPath: '/tmp/acme.agent.env',
            } as unknown as ActivationTarget],
            targetRegistrations: [{
                pluginId: 'acme.agent.env',
                occurrenceId: 'gen-1',
                registration: {
                    family: 'agents',
                    localId: 'assistant',
                    value: {
                        externalSessions: Object.freeze({
                            resolveSource: async () => ({ ok: true as const, value: { available: true } }),
                            listCandidates: async () => ({ ok: true as const, value: { candidates: [], nextCursor: null } }),
                            resolveLinkIdentity: async () => ({ ok: false as const, code: 'not_found' as const }),
                            pageTranscript: async () => ({ ok: false as const, code: 'not_found' as const }),
                            readAfterTranscript: async () => ({ ok: true as const, value: { items: [], nextCursor: null, hasMore: false } }),
                        }),
                    },
                } as unknown as ContributionRuntimeRegistration,
            }],
            readPluginOccurrenceId: () => 'gen-1',
            readPluginSourceCustody: () => Object.freeze({ kind: 'bundled_first_party' as const,
                packagedRuntime: { kind: 'cli_version_root' as const, versionRootId: 'cli-fixture' } }),
            isOccurrenceCurrent: () => true,
            retirementSignal: new AbortController().signal,
            createAgentInvocationServices,
            onDuplicate: vi.fn(),
        });

        const externalSessions = registry.get('assistant')?.externalSessions;
        if (!externalSessions) throw new Error('Expected externalSessions lease');

        process.env.HOME = '/tmp/env-cache-home-a';
        const call = () => externalSessions.listCandidates({
            source: { kind: 'fixture' },
            maxItems: 10,
            maxSerializedBytes: 1024 * 64,
            deadlineAtMs: Date.now() + 10_000,
            signal: new AbortController().signal,
        });

        await call();
        await call();
        expect(observedEnvs).toHaveLength(2);
        expect(observedEnvs[0]).toBeDefined();
        if (process.platform !== 'win32') {
            expect(observedEnvs[1]).toBe(observedEnvs[0]);
        }

        // Changing HOME must invalidate the cached environment immediately.
        process.env.HOME = '/tmp/env-cache-home-b';
        await call();
        expect(observedEnvs).toHaveLength(3);
        expect(observedEnvs[2]).not.toBe(observedEnvs[0]);
        expect(observedEnvs[2]?.HOME).toBe('/tmp/env-cache-home-b');
    });
});
