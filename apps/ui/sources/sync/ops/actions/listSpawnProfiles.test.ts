import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { afterEach, describe, expect, it } from 'vitest';
import { storage } from '@/sync/domains/state/storage';
import { applyProfileCatalogSnapshot, resetProfileCatalogSnapshotsForTests } from '@/sync/store/settings/profileCatalogSnapshot';
import { listSpawnProfilesForActions } from './listSpawnProfiles';

const original = storage.getState().settingsScope;
const scope = { serverId: 'spawn-profile-home', accountId: 'spawn-profile-account' };
const profile = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'entity', name: 'Entity',
    createdAt: 1, updatedAt: 1 });
function publish(status: 'ready' | 'partial', authority: 'active' | 'inactive' = 'active') {
    storage.setState({ settingsScope: scope });
    applyProfileCatalogSnapshot(scope, { status, authority, source: authority === 'active' ? 'destination' : 'legacy', control: null, controlRevision: 1,
        referenceGuardRevision: 1, diagnostics: status === 'partial' ? [{ id: 'future', revision: 1, reason: 'unreadable-content' }] : [],
        records: [{ revision: 7, record: { v: 1, id: profile.id, enabled: true, promptStack: [], skillSeeds: [], secretBindings: {},
            definition: { kind: 'inline', profile } } }] }, true);
}
afterEach(() => { resetProfileCatalogSnapshotsForTests(); storage.setState({ settingsScope: original }); });

describe('listSpawnProfilesForActions', () => {
    it('does not admit a missing or inactive entity inventory', () => {
        expect(listSpawnProfilesForActions({})).toMatchObject({ items: [], coverage: 'unavailable' });
        publish('ready', 'inactive');
        expect(listSpawnProfilesForActions({})).toMatchObject({ items: [], coverage: 'unavailable' });
    });
    it('lists the canonical row inventory with bundled Agent compatibility', () => {
        publish('ready');
        expect(listSpawnProfilesForActions({ agentId: 'claude' })).toMatchObject({ coverage: 'complete',
            items: expect.arrayContaining([
                expect.objectContaining({ id: 'builtin:code' }),
                expect.objectContaining({ id: 'builtin:work' }),
                expect.objectContaining({ id: 'entity', supportedAgentIds: expect.arrayContaining(['claude']) }),
            ]) });
    });
    it('filters a configured ACP target before counting and applying the requested limit', () => {
        const backendTargetKey = 'agent:happier.agent.custom-acp/custom-acp:definition:review';
        const profiles = [false, true].map(compatible => LaunchProfileV2Schema.parse({
            v: SESSION_PRESET_BODY_VERSION, id: compatible ? 'compatible' : 'incompatible',
            name: compatible ? 'B compatible' : 'A incompatible',
            compatibilityByTargetKey: { [backendTargetKey]: compatible },
            createdAt: 1, updatedAt: 1,
        }));
        expect(listSpawnProfilesForActions({ backendTargetKey, limit: 1 }, {
            profiles, unreadableCount: 0, available: true,
        })).toMatchObject({ items: [{ id: 'compatible' }], totalCount: 1, truncated: false, coverage: 'complete' });
    });
    it('keeps readable rows while marking an incomplete entity inventory unavailable', () => {
        publish('partial');
        expect(listSpawnProfilesForActions({})).toMatchObject({ coverage: 'unavailable', items: [{ id: 'entity' }] });
    });
});
