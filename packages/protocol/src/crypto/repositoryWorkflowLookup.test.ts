import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { deriveRepositoryWorkflowLookupKeyV1 } from './keyDerivation.js';

const source = {
  homeId: 'home-a', accountId: 'account-a', projectIdentity: 'project-a', branch: 'main',
  normalizedRef: 'repo:.happier/workflows/checkout.yaml',
};
const plain = { mode: 'plain' } as const;
const contentRoot = new Uint8Array(32).fill(1);
const e2ee = { mode: 'e2ee', contentRoot } as const;

describe('repository Workflow lookup key', () => {
  it('uses the Account child only for an encrypted source and scopes the equality tag to all admitted facts', () => {
    const domain = 'happier:repository-workflow-lookup:v1';
    const input = JSON.stringify([source.homeId, source.accountId, source.projectIdentity, source.branch, source.normalizedRef]);
    const child = createHmac('sha512', contentRoot).update(domain).digest().subarray(0, 32);
    const encryptedTag = createHmac('sha256', child).update(input).digest('hex');
    const plainTag = deriveRepositoryWorkflowLookupKeyV1(source, plain);
    const plainBytes = Buffer.concat([Buffer.of(0, 0, 0, domain.length), Buffer.from(domain),
      Buffer.of(0, 0, 0, input.length), Buffer.from(input)]);
    expect(plainTag).toBe(createHash('sha256').update(plainBytes).digest('hex'));
    expect(deriveRepositoryWorkflowLookupKeyV1(source, e2ee)).toBe(encryptedTag);

    for (const account of [plain, e2ee]) {
      const tags = [
        source,
        { ...source, branch: 'release' },
        { ...source, projectIdentity: 'project-b' },
        { ...source, projectIdentity: 'project-b', branch: 'release' },
        { ...source, accountId: 'account-b' },
        { ...source, homeId: 'home-b' },
        { ...source, normalizedRef: 'repo:.happier/workflows/tests.yaml' },
      ].map(value => deriveRepositoryWorkflowLookupKeyV1(value, account));
      expect(new Set(tags).size).toBe(tags.length);
      expect(deriveRepositoryWorkflowLookupKeyV1({ ...source, branch: null }, account)).toBeUndefined();
    }

    expect(deriveRepositoryWorkflowLookupKeyV1(source, { mode: 'e2ee' })).toBeUndefined();
    expect(deriveRepositoryWorkflowLookupKeyV1(source, { mode: 'e2ee', contentRoot: new Uint8Array(32).fill(2) }))
      .not.toBe(encryptedTag);
  });
});
