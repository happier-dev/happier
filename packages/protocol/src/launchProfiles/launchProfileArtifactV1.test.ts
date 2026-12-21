import { describe, expect, it } from 'vitest';
import { SESSION_PRESET_BODY_VERSION } from '../profiles/v2/schema.js';
import { buildLaunchProfileArtifactHeaderV1, readLaunchProfileArtifactV1, readLaunchProfileArtifactForReferenceCensusV1 } from './launchProfileArtifactV1.js';

describe('Launch Profile Artifact reference census admission', () => {
  it('opens the current Preset header and keeps the transferred predecessor readable', () => {
    const currentProfile = { v: SESSION_PRESET_BODY_VERSION, id: 'release-prep', name: 'Release prep', createdAt: 1, updatedAt: 1 };
    const resource = (profile: typeof currentProfile | Readonly<{ v: 2; id: string; name: string; createdAt: number; updatedAt: number }>,
      headerIdentity: Record<string, unknown>) => ({
      artifactId: 'published', header: { kind: 'launch-profile.v1', name: profile.name, ...headerIdentity },
      body: JSON.stringify({ kind: 'launch-profile.v1', profile }),
    });
    const parsed = readLaunchProfileArtifactV1(resource(currentProfile, { presetId: 'release-prep' }));
    expect(parsed?.profile.id).toBe('release-prep');
    expect(parsed && buildLaunchProfileArtifactHeaderV1(parsed))
      .toEqual({ kind: 'launch-profile.v1', presetId: 'release-prep', name: 'Release prep', title: 'Release prep' });
    expect(readLaunchProfileArtifactV1(resource(currentProfile, { profileId: 'release-prep' }))).toBeNull();
    expect(readLaunchProfileArtifactV1(resource({ ...currentProfile, v: 2 }, { profileId: 'release-prep' }))?.profile.id)
      .toBe('release-prep');
  });

  it('retains harmless additive display fields but refuses references lost by the stored projection', () => {
    const resource = (extra: Record<string, unknown>) => ({ artifactId: 'published',
      header: { kind: 'launch-profile.v1', profileId: 'profile', name: 'Profile' },
      body: JSON.stringify({ kind: 'launch-profile.v1', profile: {
        v: 2, id: 'profile', name: 'Profile', createdAt: 1, updatedAt: 1, ...extra,
      }, secretBindings: { TOKEN: 'happier:shared-secret:v1:resource' } }),
    });
    const unknownReference = resource({ future: { bootstrapCredentialRef: 'retained-secret' } });
    expect(readLaunchProfileArtifactV1(unknownReference)?.profile.id).toBe('profile');
    expect(readLaunchProfileArtifactForReferenceCensusV1(unknownReference)).toBeNull();
    expect(readLaunchProfileArtifactForReferenceCensusV1(resource({ futureDisplay: 'harmless' })))
      .toMatchObject({ profile: { id: 'profile' }, secretBindings: { TOKEN: 'happier:shared-secret:v1:resource' } });
  });
});
