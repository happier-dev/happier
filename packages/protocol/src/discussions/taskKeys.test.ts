import { describe, expect, it } from 'vitest';
import { openDiscussionArtifactWrappedKeyV1, openDiscussionTaskWrappedKeyV1, sealDiscussionArtifactWrappedKeyV1, sealDiscussionTaskWrappedKeyV1 } from './taskKeys.js';

/** Authenticated sealing as hosts supply it: only the same key opens a value, and it opens as it was sealed. */
const seal = async (value: unknown, key: Uint8Array) => Buffer.from(JSON.stringify([[...key], value])).toString('base64');
const open = async (ciphertext: string, key: Uint8Array) => {
  const [sealedWith, value] = JSON.parse(Buffer.from(ciphertext, 'base64').toString());
  return JSON.stringify(sealedWith) === JSON.stringify([...key]) ? value : null;
};
const threadKey = new Uint8Array(32).fill(1), itemKey = new Uint8Array(32).fill(2), otherKey = new Uint8Array(32).fill(3);

describe('the key of a comment thread, sealed with the key of its Artifact', () => {
  it('opens for its own thread with the Artifact key only', async () => {
    const wrapped = await sealDiscussionArtifactWrappedKeyV1('thread', threadKey, itemKey, seal);
    expect(await openDiscussionArtifactWrappedKeyV1('thread', wrapped, itemKey, open)).toEqual(threadKey);
    expect(await openDiscussionArtifactWrappedKeyV1('another', wrapped, itemKey, open)).toBeNull();
    expect(await openDiscussionArtifactWrappedKeyV1('thread', wrapped, otherKey, open)).toBeNull();
  });

  it('opens nothing else that the Artifact key sealed', async () => {
    const key = Buffer.from(threadKey).toString('base64');
    for (const value of [key, { body: key }, { v: 1, purpose: 'artifact-header', discussionId: 'thread', key },
      { v: 1, purpose: 'artifact-discussion-key', discussionId: 'thread', key, extra: true },
      { v: 1, purpose: 'artifact-discussion-key', discussionId: 'thread', key: 'c2hvcnQ=' }]) {
      expect(await openDiscussionArtifactWrappedKeyV1('thread', await seal(value, itemKey), itemKey, open)).toBeNull();
    }
  });

  it('keeps a stored Task key as it is, and neither opens as the other', async () => {
    const task = await sealDiscussionTaskWrappedKeyV1(threadKey, itemKey, seal);
    expect(task).toBe(await seal(Buffer.from(threadKey).toString('base64'), itemKey));
    expect(await openDiscussionTaskWrappedKeyV1(task, itemKey, open)).toEqual(threadKey);
    expect(await openDiscussionArtifactWrappedKeyV1('thread', task, itemKey, open)).toBeNull();
    expect(await openDiscussionTaskWrappedKeyV1(await sealDiscussionArtifactWrappedKeyV1('thread', threadKey, itemKey, seal), itemKey, open)).toBeNull();
  });
});
