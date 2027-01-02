import { describe, expect, it } from 'vitest';

import { BUILT_IN_ROLE_IDS_V1, BUILT_IN_ROLES_V1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';

import { lockedArtifactLine, presentArtifactGone, presentArtifactWaitingForAccess } from '@/components/artifacts/presentLockedArtifact';
import { preloadTranslationsForSettings, setPreferredLanguageFromSettings, t } from '@/text';

import {
  buildRoleCatalog,
  findRoleDisplayName,
  parseRolesListOutput,
  resolveRoleDisplayName,
  roleDisplayName,
} from './roleCatalog';

const accountRoleId = 'ebc13380-d940-41e8-a6c4-403145c4b056';
const [accountEntry] = buildRoleCatalog({
  overrides: {},
  items:
    parseRolesListOutput({
      items: [
        {
          roleId: accountRoleId,
          role: {
            name: 'Security reviewer',
            instructions: roleInstructionsFromTextV1('Review for security issues.'),
            runsAs: { kind: 'session' },
            workspaceWrites: 'deny',
            secondOpinion: 'off',
            enabled: true,
          },
          revision: { headerVersion: 1, bodyVersion: 1 },
          shared: false,
          viewOnly: false,
          migratedFromV0_2: false,
        },
      ],
    })?.items ?? [],
});

describe('a role as people read it', () => {
  it('names an Account Role from its catalog entry and never shows its id', () => {
    if (!accountEntry)
      throw new Error('Expected the Account Role catalog entry');
    expect(
      resolveRoleDisplayName(accountRoleId, [], {
        entry: accountEntry,
        status: 'ready',
      }),
    ).toBe('Security reviewer');
    // Built-in and workflow roles name themselves without the catalog.
    expect(findRoleDisplayName('reviewer')).toBe(
      findRoleDisplayName('reviewer', [], accountEntry),
    );
    expect(findRoleDisplayName(accountRoleId)).toBeNull();
  });

  it('says the catalog is reading, or what keeps the role from this person, instead of the id', () => {
    expect(
      resolveRoleDisplayName(accountRoleId, [], {
        entry: null,
        status: 'loading',
      }),
    ).toBe(t('common.loading'));
    expect(
      resolveRoleDisplayName(accountRoleId, [], {
        entry: null,
        status: 'ready',
      }),
    ).toBe(lockedArtifactLine({ title: t('roles.rail.title'), hint: presentArtifactGone().hint }));
    // Shared with this person, but its key has not arrived: it is neither deleted nor unshared.
    expect(
      resolveRoleDisplayName(accountRoleId, [], {
        entry: null,
        status: 'ready',
        lockedArtifactIds: [accountRoleId],
      }),
    ).toBe(lockedArtifactLine({ title: t('roles.rail.title'), hint: presentArtifactWaitingForAccess().title }));
    expect(
      resolveRoleDisplayName(accountRoleId, [], {
        entry: null,
        status: 'failed',
      }),
    ).toBe(t('common.unavailable'));
  });

  it("names a built-in in the App's language and keeps the name a person gave it", async () => {
    await preloadTranslationsForSettings('de');
    setPreferredLanguageFromSettings('de');
    try {
      const names = BUILT_IN_ROLE_IDS_V1.map((roleId) => roleDisplayName({ roleId, name: BUILT_IN_ROLES_V1[roleId].name }));
      expect(roleDisplayName({ roleId: 'orchestrator', name: 'Lead' })).toBe('Leitung');
      expect(roleDisplayName({ roleId: 'orchestrator', name: 'My release lead' })).toBe('My release lead');
      expect(names[BUILT_IN_ROLE_IDS_V1.indexOf('reviewer')]).toBe('Prüfer');
      expect(names[BUILT_IN_ROLE_IDS_V1.indexOf('second_opinion')]).toBe('Unabhängige Prüfung');
      expect(new Set(names).size).toBe(BUILT_IN_ROLE_IDS_V1.length);
      expect(names.every((name) => name && !name.includes('.'))).toBe(true);
      expect(roleDisplayName({ roleId: 'reviewer', name: 'Security desk' })).toBe('Security desk');
      expect(roleDisplayName({ roleId: accountRoleId, name: 'Reviewer' })).toBe('Reviewer');
      expect(findRoleDisplayName('reviewer', [{ roleId: 'reviewer', name: 'My reader', instructions: roleInstructionsFromTextV1('Read.'), runsAs: { kind: 'session' } }])).toBe('My reader');
    } finally {
      setPreferredLanguageFromSettings('en');
    }
  });
});
