/**
 * Signs in to a Home with an Account key, for scripts that run without the workspace packages
 * (this folder is copied into containers as it is). The bytes are the ones
 * `createKeyChallengeProofSigningInputV3` in packages/protocol builds; packages/tests compares the two.
 */
const { createPrivateKey, createPublicKey, randomBytes, sign } = require('node:crypto');

const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

/** The `/v1/auth` body for one challenge from `/v1/auth/challenge`; a new key unless a 32-byte seed is given. */
function signHomeKeyChallenge(challenge, seed = randomBytes(32)) {
  const privateKey = createPrivateKey({ key: Buffer.concat([ED25519_PKCS8_PREFIX, seed]), format: 'der', type: 'pkcs8' });
  const locator = createPublicKey(privateKey).export({ format: 'jwk' }).x;
  const proofSuite = 'ed25519';
  const signingInput = canonicalJson({
    domain: 'happier:key-challenge-proof:v3', proofSuite, purpose: 'account', credentialKind: 'account', locator, challenge,
  });
  return {
    proofSuite,
    challengeId: challenge.challengeId,
    publicKey: Buffer.from(locator, 'base64url').toString('base64'),
    signature: sign(null, Buffer.from(signingInput), privateKey).toString('base64'),
  };
}

module.exports = { signHomeKeyChallenge };
