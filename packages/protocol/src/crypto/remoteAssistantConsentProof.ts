import { withCurrentApiTokenDeployChoiceV1, type ApiTokenGrantV1 } from '../auth/apiTokenGrantSchemaV1.js';
import { holdApiTokenGrantForProfileUpdateV1, resolveOwnApiTokenGrantV1 } from '../auth/apiTokenGrant.js';
import type { AccountApiTokenApprovalProfileUpdateV1 } from '../auth/accountApiTokens.js';
import { createCanonicalJsonSigningInput } from './canonicalJson.js';
import { decodeBase64, encodeBase64 } from './base64.js';
import { deriveKey, deriveRemoteAssistantConsentKeyV1 } from './keyDerivation.js';

// Keep the original key usage. The version in the proof input identifies the signed rules.
const REMOTE_ASSISTANT_CONSENT_PROOF_USAGE_V1 = 'Happier remote assistant content consent';

type ConsentProofSubject = Readonly<{
  accountContentRoot: Uint8Array;
  serverIdentityId: string;
  accountId: string;
  tokenId: string;
  grant: ApiTokenGrantV1;
}>;

function canonicalConnectionGrant(grant: ApiTokenGrantV1): string {
  const { oauth, ...rules } = withCurrentApiTokenDeployChoiceV1(grant);
  if (!oauth) return createCanonicalJsonSigningInput(rules);
  const { labelSource: _labelSource, encryptedContentProof: _proof, profileProofRules: _previous, ...connection } = oauth;
  return createCanonicalJsonSigningInput({ ...rules, oauth: connection });
}

/** Restore only the part of the proof input that Home withdrew during its profile hold. */
export function readRemoteAssistantProfileProofBaseV2(grant: ApiTokenGrantV1): ApiTokenGrantV1 {
  const rules = grant.oauth?.profileProofRules;
  if (!grant.approvalProfileUpdating && !grant.approvalProfileUnavailable) return grant;
  const { approvalProfileUpdating: _updating, approvalProfileUnavailable: _unavailable, ...unheld } = grant;
  if (!rules) return unheld;
  const { actions: _actions, actionPolicy: _policy, deployApproval: _deploy, ...rest } = unheld;
  // The proof leaves out a deploy choice its rules don't use, so none may come back from here.
  return withCurrentApiTokenDeployChoiceV1({ ...rest, ...rules });
}

/** A held connection can keep only the rules the signed grant would keep under that restriction. */
export function verifyHeldRemoteAssistantProfileProofV2(subject: ConsentProofSubject): boolean {
  const { grant } = subject;
  if (!grant.approvalProfileUpdating || grant.approvalProfileUnavailable || !grant.approvalProfile || !grant.oauth) return false;
  const base = readRemoteAssistantProfileProofBaseV2(grant);
  // When nothing was removed, Home leaves the proven rules intact and does not store a snapshot.
  return verifyRemoteAssistantConsentProofV2({ ...subject, grant: base, proof: grant.oauth.encryptedContentProof })
    && (!grant.oauth.profileProofRules || isSameRemoteAssistantGrantV2(grant, holdApiTokenGrantForProfileUpdateV1(base, grant)));
}

/** Renew a profile change prepared by this Account from its own opened profile. */
export async function renewRemoteAssistantProfileProofV2(
  subject: ConsentProofSubject,
  update: AccountApiTokenApprovalProfileUpdateV1,
): Promise<string | undefined> {
  const { grant } = subject;
  if (!grant.oauth?.encryptedContentProof) return undefined;
  const proof = grant.oauth.encryptedContentProof;
  const previous = readRemoteAssistantProfileProofBaseV2(grant);
  const proven = verifyRemoteAssistantConsentProofV2({ ...subject, grant: previous, proof }) ? previous
    : previous !== grant && verifyRemoteAssistantConsentProofV2({ ...subject, proof }) ? grant : null;
  if (!proven) return undefined;
  const applied = await resolveOwnApiTokenGrantV1({ ...withCurrentApiTokenDeployChoiceV1(proven), approvalProfile: update.binding }, async () => ({ ok: true, update }));
  return applied ? createRemoteAssistantConsentProofV2({ ...subject, grant: applied }) : undefined;
}

/** Compare the rules the requester will receive, excluding connection presentation and its proof. */
export function isSameRemoteAssistantGrantV2(left: ApiTokenGrantV1, right: ApiTokenGrantV1): boolean {
  return canonicalConnectionGrant(left) === canonicalConnectionGrant(right);
}

function deriveConnectionProof({ accountContentRoot, serverIdentityId, accountId, tokenId, grant }: ConsentProofSubject): Uint8Array {
  const key = deriveRemoteAssistantConsentKeyV1(accountContentRoot);
  try {
    return deriveKey(key, REMOTE_ASSISTANT_CONSENT_PROOF_USAGE_V1, ['v2', serverIdentityId, accountId, tokenId, canonicalConnectionGrant(grant)]);
  } finally {
    key.fill(0);
  }
}

/** Prove the rules of one connection using the person's Account content root. */
export function createRemoteAssistantConsentProofV2(subject: ConsentProofSubject): string {
  const proof = deriveConnectionProof(subject);
  try {
    return encodeBase64(proof, 'base64url');
  } finally {
    proof.fill(0);
  }
}

export function verifyRemoteAssistantConsentProofV2(subject: ConsentProofSubject & Readonly<{ proof: string | undefined }>): boolean {
  if (!subject.proof) return false;
  let presented: Uint8Array;
  let expected: Uint8Array;
  try {
    presented = decodeBase64(subject.proof, 'base64url');
    expected = deriveConnectionProof(subject);
  } catch {
    return false;
  }
  try {
    if (presented.length !== expected.length) return false;
    let difference = 0;
    for (let index = 0; index < expected.length; index += 1) difference |= presented[index]! ^ expected[index]!;
    return difference === 0;
  } finally {
    expected.fill(0);
  }
}
