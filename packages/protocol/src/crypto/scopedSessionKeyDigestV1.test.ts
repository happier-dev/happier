import { expect, it } from 'vitest';

import { digestScopedSessionKey } from './scopedSessionKeyDigestV1.js';

it('names a Session key as computers already keep it', () => {
  expect(digestScopedSessionKey('session-\u00e9', new Uint8Array(32).fill(7))).toBe('b4e2d08a3767f2294cfc85c78678ec1302fdf31f8a34c2e97de4ba7d8bc3ef2e');
});
