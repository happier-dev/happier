import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    BackendTargetKeyV2Schema,
    buildBackendTargetKeyV2,
} from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { AGENT_IDS, BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { resolveBundledAgentIdFromContributionIdentity } from '@happier-dev/agents';

import { getBundledAgentDeclaration } from './registryCore';

afterEach(() => {
    vi.restoreAllMocks();
});

describe('bundled agent lookup and target key Zod parse cost', () => {
    it('resolves bundled agent declarations in O(1) without scanning BUNDLED_CANONICAL_AGENT_DECLARATIONS via Object.values', () => {
        // Warm any one-time initialization before measuring steady-state sheet opens
        getBundledAgentDeclaration('claude');

        const objectValuesSpy = vi.spyOn(Object, 'values');

        // Core bundled agents have canonical declarations and resolve in O(1)
        for (const agentId of ['claude', 'codex', 'gemini', 'opencode'] as const) {
            const declaration = getBundledAgentDeclaration(agentId);
            expect(declaration).not.toBeNull();
        }
        // Every AGENT_IDS entry resolves its contribution identity in O(1) with 0 Object.values scans
        for (const agentId of AGENT_IDS) {
            getBundledAgentDeclaration(agentId);
            const resolved = resolveBundledAgentIdFromContributionIdentity(BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[agentId]);
            expect(resolved).toBe(agentId);
        }

        // Bundled declarations are pre-indexed in a static Map: 0 linear Object.values scans!
        expect(objectValuesSpy).toHaveBeenCalledTimes(0);

        // Invalid, inherited, extra-key, and non-bundled shapes still fail closed
        expect(resolveBundledAgentIdFromContributionIdentity(null)).toBeNull();
        expect(resolveBundledAgentIdFromContributionIdentity([])).toBeNull();
        expect(resolveBundledAgentIdFromContributionIdentity({
            ...BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[AGENT_IDS[0]!],
            extraKey: 'forbidden',
        })).toBeNull();
        expect(resolveBundledAgentIdFromContributionIdentity(
            Object.create(BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[AGENT_IDS[0]!]),
        )).toBeNull();
        expect(resolveBundledAgentIdFromContributionIdentity({
            pluginId: 'third.party.plugin',
            localId: 'custom',
        })).toBeNull();
    });

    it('builds backend target keys without re-parsing the already-validated key through BackendTargetKeyV2Schema.parse', () => {
        const parseSpy = vi.spyOn(BackendTargetKeyV2Schema, 'parse');

        for (const agentId of ['claude', 'codex', 'gemini', 'opencode'] as const) {
            const key = buildBackendTargetKeyV2({ kind: 'backend', backendId: agentId });
            expect(key).toMatch(/^agent:/);
            expect(BackendTargetKeyV2Schema.safeParse(key).success).toBe(true);
        }

        expect(parseSpy).toHaveBeenCalledTimes(0);
    });
});
