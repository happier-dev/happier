import { describe, expect, it } from 'vitest';
import * as z from '../zodRuntimePolicy.js';
import { DiscussionPublicReviewDisplayV1Schema, DiscussionTextMessageContentV1Schema, readDiscussionPublicReviewPinsV1 } from '../discussions/content.js';
import { createStoredReadSchema } from '../json/storedReadSchema.js';
import { DESIGN_PREVIEW_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1 } from '../artifacts/artifactKindV1.js';
import { defaultArtifactPublicShareCommentModeV1 } from '../artifacts/artifactSharingV1.js';
import { PublicShareReviewCommentInputV1Schema, PublicShareReviewOwnerReplyV1Schema, buildStoredContentPublicShareUrlV1,
  CloudDesignPreviewPublicationCreateV1Schema,
  generateStoredContentPublicShareMaterialV1, readStoredContentPublicShareSecretV1,
  StoredContentPublicShareCreateRequestV1Schema, StoredContentPublicShareReadResponseV1Schema } from './storedContentPublicShareV1.js';
import { computeContentPublicKeyFingerprint } from '../machines/identity/contentPublicKeyFingerprint.js';

describe('stored-content fragment capabilities', () => {
  it('accepts Workflow replacement fields on Home and refuses them on the Cloud Design request', () => {
    const artifactId = 'c56a8083-6767-4e78-b36d-2f97489cf739';
    const cloud = { artifactId, lookupId: 'lookup', header: 'YQ==', body: 'YQ==', dataEncryptionKey: 'YQ==',
      encryptedDataKey: 'YQ==', hideGuestEmail: false,
      expectedOwnerContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(new Uint8Array(32)) };
    const home = { subject: { kind: 'artifact', id: artifactId }, lookupId: cloud.lookupId,
      keyDerivation: 'fragment_v1', encryptedDataKey: cloud.encryptedDataKey };
    const fields = [
      { workflowSourceArtifactId: 'live-workflow' },
      { workflowCopyMutation: { header: cloud.header, body: cloud.body, expectedHeaderVersion: 1, expectedBodyVersion: 1 } },
    ];
    expect(CloudDesignPreviewPublicationCreateV1Schema.safeParse(cloud).success).toBe(true);
    for (const field of fields) {
      expect(StoredContentPublicShareCreateRequestV1Schema.safeParse({ ...home, ...field }).success).toBe(true);
      expect(CloudDesignPreviewPublicationCreateV1Schema.safeParse({ ...cloud, ...field }).success).toBe(false);
    }
  });
  it('preserves a self-hosted Home UI path when issuing a signed-in Artifact link', () => {
    expect(buildStoredContentPublicShareUrlV1({ origin: 'https://home.example/ui/', lookupId: 'lookup', secret: 'secret', audience: 'signed_in',
      shareableServerUrl: 'https://home.example/api' }))
      .toBe('https://home.example/ui/share/artifact/lookup?server=https%3A%2F%2Fhome.example%2Fapi#k=secret');
  });
  it('preserves the explicitly confirmed network-off publication policy and opens predecessor reads with the original policy', () => {
    const request = { subject: { kind: 'session', id: 's' }, lookupId: 'lookup', keyDerivation: 'fragment_v1', networkOff: true };
    expect(StoredContentPublicShareCreateRequestV1Schema.parse(request)).toMatchObject({ networkOff: true });
    const value = { subject: { kind: 'session', id: 's' }, encryptionMode: 'plain', encryptedDataKey: null,
      keyDerivation: 'fragment_v1', isConsentRequired: false, networkOff: true,
      content: { kind: 'session', metadata: null, metadataVersion: 0, agentState: null, agentStateVersion: 0,
        messages: [], hasMore: false, nextBeforeSeq: null } };
    expect(StoredContentPublicShareReadResponseV1Schema.parse(value).networkOff).toBe(true);
    const { networkOff: _networkOff, ...predecessor } = value;
    expect(StoredContentPublicShareReadResponseV1Schema.parse(predecessor).networkOff).toBe(false);
    expect(StoredContentPublicShareReadResponseV1Schema.safeParse({ ...value, networkOff: 'off' }).success).toBe(false);
  });
  it('keeps independent capabilities in the path and fragment and rejects fragment corruption', () => {
    let value = 1;
    const material = generateStoredContentPublicShareMaterialV1(length => new Uint8Array(length).fill(value++));
    const url = new URL(buildStoredContentPublicShareUrlV1({ origin: 'https://public.example', ...material }));
    expect(url.pathname).toBe(`/s/${material.lookupId}`);
    expect(url.pathname).not.toContain(material.secret);
    expect(readStoredContentPublicShareSecretV1(url.hash)).toBe(material.secret);
    expect(readStoredContentPublicShareSecretV1('')).toBeNull();
    expect(readStoredContentPublicShareSecretV1(`#k=corrupt`)).toBeNull();
    expect(readStoredContentPublicShareSecretV1(`${url.hash}&k=${material.secret}`)).toBeNull();
    expect(StoredContentPublicShareCreateRequestV1Schema.safeParse({ subject: {kind:'artifact',id:'a'},
      lookupId:material.lookupId,keyDerivation:'fragment_v1',secret:material.secret }).success).toBe(false);
  });
  it('rejects subject substitution and mode/key disagreements in public content', () => {
    const value = { subject:{kind:'artifact',id:'a'},encryptionMode:'plain',encryptedDataKey:null,
      keyDerivation:'fragment_v1',isConsentRequired:false,
      content:{kind:'artifact',header:'header',body:'body',headerVersion:1,bodyVersion:1} };
    expect(StoredContentPublicShareReadResponseV1Schema.safeParse(value).success).toBe(true);
    expect(StoredContentPublicShareReadResponseV1Schema.safeParse({...value,subject:{kind:'session',id:'s'}}).success).toBe(false);
    expect(StoredContentPublicShareReadResponseV1Schema.safeParse({...value,encryptionMode:'e2ee'}).success).toBe(false);
  });
  it('defaults comments open for every public-link-eligible Artifact kind and off for private-only kinds (r10 OD-A1)', () => {
    expect(defaultArtifactPublicShareCommentModeV1(DESIGN_PREVIEW_ARTIFACT_KIND_V1)).toBe('open');
    expect(defaultArtifactPublicShareCommentModeV1(undefined)).toBe('open');
    expect(defaultArtifactPublicShareCommentModeV1('html')).toBe('open');
    expect(defaultArtifactPublicShareCommentModeV1('workflow-definition.v1')).toBe('open');
    expect(defaultArtifactPublicShareCommentModeV1(DESIGN_WORK_ARTIFACT_KIND_V1)).toBe('off');
  });
});

describe('review comment marks', () => {
  const pins = ['one', 'two', 'three'].map(frameId => ({ frameId, nodeId: 'image', x: 0.5, y: 0.5 }));
  const comment = (display: { pin: (typeof pins)[number]; pins?: typeof pins }) => ({
    localId: 'guest-draft',
    content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'All three' }], publicReview: { name: 'Guest', ...display } } },
  });

  it('accepts a legacy point or three distinct marks with the first point preserved', () => {
    expect(PublicShareReviewCommentInputV1Schema.parse(comment({ pin: pins[0]! }))).toEqual(comment({ pin: pins[0]! }));
    const multi = comment({ pin: pins[0]!, pins });
    expect(PublicShareReviewCommentInputV1Schema.parse(multi)).toEqual(multi);
    const legacy = comment({ pin: pins[0]! }).content.v;
    const previousStrictText = z.safeExtend(DiscussionTextMessageContentV1Schema, {
      publicReview: z.optional(z.omit(DiscussionPublicReviewDisplayV1Schema, { pins: true })),
    });
    expect(previousStrictText.safeParse(multi.content.v).success).toBe(false);
    expect(createStoredReadSchema(previousStrictText).parse(multi.content.v)).toEqual(legacy);
    expect(readDiscussionPublicReviewPinsV1(legacy.publicReview)).toEqual([pins[0]]);
  });

  it('refuses mismatched, repeated, and redundant marks and marked replies', () => {
    expect(PublicShareReviewCommentInputV1Schema.safeParse(comment({ pin: pins[1]!, pins })).success).toBe(false);
    expect(PublicShareReviewCommentInputV1Schema.safeParse(comment({
      pin: pins[0]!, pins: [pins[0]!, { ...pins[0]!, x: 0.2 }],
    })).success).toBe(false);
    expect(PublicShareReviewCommentInputV1Schema.safeParse(comment({ pin: pins[0]!, pins: pins.slice(0, 1) })).success).toBe(false);
    const reply = { ...comment({ pin: pins[0]!, pins }), replyTo: 'parent' };
    expect(PublicShareReviewCommentInputV1Schema.safeParse(reply).success).toBe(false);
    expect(PublicShareReviewOwnerReplyV1Schema.safeParse({ artifactId: 'design', comment: reply }).success).toBe(false);
  });
});
