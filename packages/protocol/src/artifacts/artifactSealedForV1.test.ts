import { describe, expect, it } from 'vitest';
import { openArtifactSealedHeaderV1, sealArtifactHeaderForV1 } from './artifactSealedForV1.js';

describe('the item an Artifact header was sealed for', () => {
  it('carries the item and its Team beside the header and keeps both out of the document', () => {
    const header = { v: 1, kind: 'review.v1', title: 'Plan' };
    const sealed = sealArtifactHeaderForV1(header, { artifactId: 'one', ownerAccountId: 'owner', teamId: 'team' });
    expect(openArtifactSealedHeaderV1(sealed, 'one')).toEqual({ header, sealedFor: { artifactId: 'one', ownerAccountId: 'owner', teamId: 'team' } });
  });

  it('replaces whatever a caller put into the header', () => {
    const sealed = sealArtifactHeaderForV1({ title: 'Plan', sealedFor: { artifactId: 'other', teamId: 'team' } }, { artifactId: 'one' });
    expect(openArtifactSealedHeaderV1(sealed, 'one')).toEqual({ header: { title: 'Plan' }, sealedFor: { artifactId: 'one' } });
  });

  it('opens a header an earlier version wrote and refuses one of another item', () => {
    const header = { v: 1, kind: 'prompt_doc.v2', title: 'Old' };
    expect(openArtifactSealedHeaderV1(header, 'one')).toEqual({ header, sealedFor: null });
    expect(openArtifactSealedHeaderV1(sealArtifactHeaderForV1(header, { artifactId: 'two' }), 'one')).toBeNull();
    expect(openArtifactSealedHeaderV1({ ...header, sealedFor: 'one' }, 'one')).toBeNull();
    expect(openArtifactSealedHeaderV1([], 'one')).toBeNull();
  });
});
