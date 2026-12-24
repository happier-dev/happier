import { describe, expect, it, vi } from 'vitest';

import { MetadataSchema, type Metadata } from '@happier-dev/session-core/state';
import { createSessionOwnerMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { projectComposerOptionsInputV1 } from '@happier-dev/protocol/embed';
import { readSessionModelsState, readSessionModesState } from '@/sync/domains/sessionControl/readSessionControlMetadata';
import { getModelOptionsForSession } from './modelOptions';
import {
    buildSessionModelsSeedRequest,
    buildSessionModesSeedRequest,
    computeNextSessionModelsSeedMetadata,
    publishSessionModelsSeedToMetadata,
} from './sessionModelsSeed';

const preflightModels = {
    availableModels: [{
        id: 'openai/gpt-4o-mini',
        name: 'GPT-4o mini',
        description: 'openai',
        searchRank: -2,
    }],
    supportsFreeform: true,
};

describe('sessionModelsSeed', () => {
    it('builds a seed only for the preflight catalog belonging to the spawned dynamic target', () => {
        expect(buildSessionModelsSeedRequest({
            agentId: 'pi',
            currentTargetKey: 'agent:happier.agent.pi/pi',
            preflightTargetKey: 'agent:happier.agent.pi/pi',
            preflightModels,
            currentModelId: 'openai/gpt-4o-mini',
            hasCuratedStaticModels: false,
            updatedAt: 123,
        })).toEqual({
            agentId: 'pi',
            currentModelId: 'openai/gpt-4o-mini',
            availableModels: preflightModels.availableModels,
            updatedAt: 123,
        });

        expect(buildSessionModelsSeedRequest({
            agentId: 'pi',
            currentTargetKey: 'agent:happier.agent.pi/pi',
            preflightTargetKey: 'agent:happier.agent.codex/codex',
            preflightModels,
            currentModelId: 'openai/gpt-4o-mini',
            hasCuratedStaticModels: false,
            updatedAt: 123,
        })).toBeNull();

        expect(buildSessionModelsSeedRequest({
            agentId: 'pi',
            currentTargetKey: 'agent:happier.agent.pi/pi',
            preflightTargetKey: 'agent:happier.agent.pi/pi',
            preflightModels,
            currentModelId: 'openai/gpt-4o-mini',
            hasCuratedStaticModels: true,
            updatedAt: 123,
        })).toBeNull();
    });

    it('stores one catalog and preserves existing canonical and legacy model selections', () => {
        const metadata = { path: '/repo', host: 'host' } as Metadata;
        const seed = {
            agentId: 'pi',
            currentModelId: 'openai/gpt-4o-mini',
            availableModels: preflightModels.availableModels,
            updatedAt: 123,
        } as const;
        const seeded = computeNextSessionModelsSeedMetadata({ metadata, seed });

        const stored = createSessionOwnerMetadataV1({ metadata: seeded });
        if (!stored.ok) throw new Error('seed must be valid owner metadata');
        const runtime = stored.ownerMetadata.runtime;
        expect(runtime?.sessionModelsV1).toEqual({ v: 1, ...seed });
        expect(runtime).not.toHaveProperty('acpSessionModelsV1');
        const newerSeed = { ...seed, currentModelId: 'other', updatedAt: 456 };
        expect(computeNextSessionModelsSeedMetadata({ metadata: seeded, seed: newerSeed })).toBe(seeded);

        // 0.2 (16995e6819f3) storageTypes.ts accepts provider on the ACP-only catalog.
        const legacy = MetadataSchema.parse({
            ...metadata,
            acpSessionModelsV1: {
                v: 1, provider: 'pi', updatedAt: 100, currentModelId: 'prior',
                availableModels: [{ id: 'prior', name: 'Previous model' }],
            },
        });
        expect(computeNextSessionModelsSeedMetadata({ metadata: legacy, seed })).toBe(legacy);
        expect(readSessionModelsState(legacy)?.currentModelId).toBe('prior');
    });

    it("keeps the Modes the Agent reported before the start until its own list exists", () => {
        const metadata = { path: '/repo', host: 'host' } as Metadata;
        const availableModes = [{ id: 'build', name: 'Build' }, { id: 'plan', name: 'Plan', description: 'Read only' }];
        const modes = buildSessionModesSeedRequest({ agentId: 'opencode', preflightModes: { availableModes }, updatedAt: 123 });
        const seeded = computeNextSessionModelsSeedMetadata({ metadata, seed: null, modes });
        expect(readSessionModesState(seeded)).toEqual({ v: 2, agentId: 'opencode', updatedAt: 123, currentModeId: null, availableModes });
        const later = buildSessionModesSeedRequest({ agentId: 'opencode', preflightModes: { availableModes: [{ id: 'x', name: 'X' }] }, updatedAt: 456 });
        expect(computeNextSessionModelsSeedMetadata({ metadata: seeded, seed: null, modes: later })).toBe(seeded);
        for (const preflightModes of [null, { availableModes: [] }, { availableModes, unavailable: true }]) {
            expect(buildSessionModesSeedRequest({ agentId: 'opencode', preflightModes, updatedAt: 123 })).toBeNull();
        }
    });

    it('keeps the selected model and its option groups available to the picker', () => {
        const thinking = {
            id: 'reasoning_effort',
            name: 'Thinking',
            type: 'select',
            category: 'thought_level',
            currentValue: 'medium',
            options: [
                { value: 'low', name: 'Low' },
                { value: 'high', name: 'High' },
            ],
            groups: [{ id: 'native', name: 'Native', options: [
                { value: 'low', name: 'Low' }, { value: 'high', name: 'High' },
            ] }],
        };
        const seed = buildSessionModelsSeedRequest({
            agentId: 'pi',
            currentTargetKey: 'agent:happier.agent.pi/pi',
            preflightTargetKey: 'agent:happier.agent.pi/pi',
            preflightModels: {
                availableModels: [{
                    id: 'openai/gpt-4o-mini',
                    name: 'GPT-4o mini',
                    modelOptions: [thinking],
                }],
                supportsFreeform: true,
            },
            currentModelId: 'openai/gpt-4o-mini',
            hasCuratedStaticModels: false,
            updatedAt: 123,
        });
        if (!seed) throw new Error('expected a seed for the spawned dynamic target');

        const seeded = computeNextSessionModelsSeedMetadata({
            metadata: { path: '/repo', host: 'host' } as Metadata,
            seed,
        });

        const input = projectComposerOptionsInputV1(seeded);
        const selected = readSessionModelsState(input)?.currentModelId;
        expect(selected).toBe(seed.currentModelId);
        const option = getModelOptionsForSession('pi', input).find(model => model.value === selected);
        expect(option?.modelOptions).toMatchObject([thinking]);
    });

    it('publishes through the selected server metadata authority', async () => {
        const updateSessionMetadataWithRetry = vi.fn(async (
            _sessionId: string,
            updater: (metadata: Metadata) => Metadata,
            _options?: Readonly<{ serverId?: string | null }>,
        ) => {
            expect(updater({ path: '/repo', host: 'host' } as Metadata).sessionModelsV1?.agentId).toBe('pi');
        });

        await publishSessionModelsSeedToMetadata({
            sessionId: 'session-1',
            serverId: 'server-b',
            seed: {
                agentId: 'pi',
                currentModelId: 'openai/gpt-4o-mini',
                availableModels: preflightModels.availableModels,
                updatedAt: 123,
            },
            updateSessionMetadataWithRetry,
        });

        expect(updateSessionMetadataWithRetry).toHaveBeenCalledWith(
            'session-1',
            expect.any(Function),
            { serverId: 'server-b' },
        );
    });
});
