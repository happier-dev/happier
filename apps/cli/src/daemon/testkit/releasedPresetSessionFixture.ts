import { prepareRetainedProfileAttachmentsV1 } from '@happier-dev/protocol/profiles/convertRetainedProfileAttachmentsV1';
import type { ProfileCatalogSnapshotV1 } from '@happier-dev/protocol/profiles/profileCatalogV1';
import { prepareLegacyProfileRecordsV1 } from '@happier-dev/protocol/profiles/read';
import { readProfilesFromAccountSettings } from '@/settings/profiles/readProfilesFromAccountSettings';

// Projected from 0.2 (ad0d8a628a49) createSessionMetadata, with HAPPIER_SESSION_PROFILE_ID=launch-b.
export const releasedPresetSessionMetadata = {
  profileId: 'launch-b', flavor: 'codex', machineId: 'machine-local', path: '/retained/workspace',
} as const;

export async function openReleasedPresetForSessionFixture(converted: boolean, localSqliteHome?: string) {
  const id = releasedPresetSessionMetadata.profileId;
  const rawSettings = {
    profiles: [{ id, name: 'Retained Preset', createdAt: 1, updatedAt: 2, defaultEnabled: true,
      defaultPermissionMode: 'read-only', compatibility: { codex: true },
      environmentVariables: [{ name: 'SCOPE_PROFILE', value: '  release-b  ', isSecret: false },
        ...(localSqliteHome ? [{ name: 'CODEX_SQLITE_HOME', value: localSqliteHome, isSecret: false }] : [])] }],
    promptStacksV1: { v: 1, surfaces: { profilesById: { [id]: [
      { id: 'release-guidance', enabled: true, placement: 'system_append', ref: { kind: 'doc', artifactId: 'release-doc' } },
    ] } } },
  };
  const predecessor = prepareLegacyProfileRecordsV1(rawSettings).records[0];
  if (!predecessor) throw new Error('0.2 Preset could not be opened');
  const prepared = converted ? await prepareRetainedProfileAttachmentsV1(predecessor, {
    accountId: 'retained-owner',
    artifactStore: {
      read: async () => null,
      create: async () => { throw new Error('Attachment preparation cannot write'); },
    },
    readArtifactHeaders: async () => [],
  }) : null;
  if (converted && !prepared?.roleArtifact) throw new Error('Released guidance did not convert to a Role');
  // The Account row port supplies the opened row. The real Profile reader
  // projects both versions, including the pending attachments or converted Role.
  const profileCatalog: ProfileCatalogSnapshotV1 = {
    status: 'ready', source: 'destination', authority: 'active', control: null, controlRevision: 'absent',
    referenceGuardRevision: 1, records: [{ record: prepared?.record ?? predecessor, revision: 1 }], diagnostics: [],
  };
  return { rawSettings: {}, profileCatalog, roleArtifact: prepared?.roleArtifact,
    profilesSnapshot: readProfilesFromAccountSettings({}, undefined, undefined, profileCatalog) };
}
