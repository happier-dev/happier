import { computeCanonicalDomainSeparatedDigest } from '../crypto/canonicalDigest.js';

export function digestTodoWorkerSessionIdV1(sessionId: string): string {
  return computeCanonicalDomainSeparatedDigest('happier.task.former-worker.v1', [sessionId]);
}
