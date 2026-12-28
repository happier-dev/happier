import { describe, expect, it } from 'vitest';
import { BUILT_IN_ROLES_V1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';

import type { RoleCatalogEntry } from '@/sync/domains/roles/roleCatalog';
import { t } from '@/text';

import { withRoleOrigins } from './useRoleRailItems';

describe('role rail origins', () => {
    it('says which Team a Role belongs to, and nothing of a Role whose name is its own', () => {
        const entry = (roleId: string, facts: Partial<RoleCatalogEntry> = {}): RoleCatalogEntry => {
            const originalRole = { ...BUILT_IN_ROLES_V1.builder, name: roleId };
            return { roleId, source: 'user', viewOnly: false, migratedFromV0_2: false,
                originalRole, role: { ...originalRole, roleId, changedAt: 'settings' }, ...facts };
        };
        const items = [{ roleId: 'mine', name: 'Mine', purpose: '' }, { roleId: 'dock', name: 'Dock reader', purpose: '' }];
        expect(withRoleOrigins(items, [entry('mine'), entry('dock', { source: 'shared', owner: { kind: 'team', teamId: 'team-slipway' },
            ownerDisplayName: 'Slipway crew' })]).map(item => item.origin)).toEqual([undefined, t('crews.fromTeam', { name: 'Slipway crew' })]);
    });
});
