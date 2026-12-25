import { describe, expect, it } from 'vitest';

import type { RoleCatalogEntry } from '@/sync/domains/roles/roleCatalog';
import { t } from '@/text';

import { withRoleOrigins } from './useRoleRailItems';

describe('role rail origins', () => {
    it('says which Team a Role belongs to, and nothing of a Role whose name is its own', () => {
        const entry = (roleId: string, facts: Partial<RoleCatalogEntry> = {}): RoleCatalogEntry => ({ roleId, source: 'user', viewOnly: false, migratedFromV0_2: false,
            role: { roleId, name: roleId, runsAs: { kind: 'session' }, enabled: true } as unknown as RoleCatalogEntry['role'], ...facts });
        const items = [{ roleId: 'mine', name: 'Mine', purpose: '' }, { roleId: 'dock', name: 'Dock reader', purpose: '' }];
        expect(withRoleOrigins(items, [entry('mine'), entry('dock', { source: 'shared', owner: { kind: 'team', teamId: 'team-slipway' },
            ownerDisplayName: 'Slipway crew' })]).map(item => item.origin)).toEqual([undefined, t('crews.fromTeam', { name: 'Slipway crew' })]);
    });
});
