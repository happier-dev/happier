import { describe, expect, it } from 'vitest';

import { createRemoteAssistantConsentProofV2, renewRemoteAssistantProfileProofV2, verifyHeldRemoteAssistantProfileProofV2,
  verifyRemoteAssistantConsentProofV2 } from './remoteAssistantConsentProof';

import { API_TOKEN_FULL_GRANT_V1, type ApiTokenGrantV1 } from '../auth/apiTokenGrantSchemaV1.js';
import { READ_ONLY_APPROVAL_PROFILE_ID } from '../actions/approvalProfileIdV1.js';

const agentTargetKey = 'agent:happier.agent.claude/claude';
const grant = {
  ...API_TOKEN_FULL_GRANT_V1,
  oauth: { resource: 'https://home.test/mcp', scope: 'mcp:tools' },
};
const subject = {
  grant,
  accountContentRoot: new Uint8Array(32).fill(7),
  serverIdentityId: 'srv_home',
  accountId: 'account-a',
  tokenId: '00000000-0000-4000-8000-000000000001',
};

describe('remote assistant consent proof', () => {
  it('verifies only for the same key, Home, Account and connection', () => {
    const proof = createRemoteAssistantConsentProofV2(subject);
    expect(verifyRemoteAssistantConsentProofV2({ ...subject, proof })).toBe(true);
    for (const changed of [
      { accountContentRoot: new Uint8Array(32).fill(8) },
      { serverIdentityId: 'srv_other' },
      { accountId: 'account-b' },
      { tokenId: '00000000-0000-4000-8000-000000000002' },
    ]) {
      expect(verifyRemoteAssistantConsentProofV2({ ...subject, ...changed, proof })).toBe(false);
    }
  });

  it('verifies the chosen rules and ignores the connection label source and stored proof', () => {
    const proof = createRemoteAssistantConsentProofV2(subject);
    expect(verifyRemoteAssistantConsentProofV2({ ...subject, proof,
      grant: { ...grant, oauth: { ...grant.oauth, labelSource: 'person', encryptedContentProof: proof } },
    })).toBe(true);
    for (const change of [
      { actions: { families: [], ids: ['projects.list'] } },
      { targets: { sessions: ['session-a'], machines: [] } },
      { approve: true },
      { automationIds: ['automation-a'] },
      { origins: ['https://app.test'] },
      { permissionModes: ['default'] },
      { models: [{ agentTargetKey, providerConnectionId: null, modelId: 'model-a' }] },
      { create: { machineId: 'machine-a', agentTargetKey, directory: 'managed', placement: { folderId: null, tagIds: [] } } },
      { actionPolicy: { 'projects.list': { approvalRequiredSurfaces: ['mcp'] } } },
      { followsApprovalSettings: true },
      { oauth: { ...grant.oauth, encryptedContent: 'via_home' } },
      { oauth: { ...grant.oauth, scope: 'mcp:other' } },
      { oauth: { ...grant.oauth, resource: 'https://other.test/mcp' } },
      { approvalProfile: { profileId: READ_ONLY_APPROVAL_PROFILE_ID } },
    ] satisfies Partial<ApiTokenGrantV1>[]) {
      expect(verifyRemoteAssistantConsentProofV2({ ...subject, proof, grant: { ...grant, ...change } })).toBe(false);
    }
  });

  it('requires a new proof when an approval profile or a current deploy choice changes', () => {
    const namedProfile: ApiTokenGrantV1 = {
      ...grant,
      approvalProfile: { profileId: 'profile-a', profileRevision: { headerVersion: 1, bodyVersion: 1 } },
      actions: { families: [], ids: ['deployments.deploy'] },
      deployApproval: 'automatic',
    };
    const proof = createRemoteAssistantConsentProofV2({ ...subject, grant: namedProfile });
    for (const changed of [
      { ...namedProfile, approvalProfileUpdating: true },
      { ...namedProfile, approvalProfileUnavailable: 'deleted' },
      { ...namedProfile, deployApproval: undefined },
    ] satisfies ApiTokenGrantV1[]) {
      expect(verifyRemoteAssistantConsentProofV2({ ...subject, proof, grant: changed })).toBe(false);
    }
    const withoutDeploy = { ...grant, actions: { families: [], ids: ['projects.list'] } };
    expect(createRemoteAssistantConsentProofV2({ ...subject, grant: { ...withoutDeploy, deployApproval: 'automatic' } }))
      .toBe(createRemoteAssistantConsentProofV2({ ...subject, grant: withoutDeploy }));
  });

  it('does not take an automatic deploy choice that the proof never covered', async () => {
    const binding = { profileId: 'profile-a', profileRevision: { headerVersion: 1, bodyVersion: 1 } };
    const signed: ApiTokenGrantV1 = { ...grant, approvalProfile: binding, actions: null };
    const proof = createRemoteAssistantConsentProofV2({ ...subject, grant: signed });
    const deploy = { families: [], ids: ['deployments.deploy'] };
    const oauth = { ...grant.oauth, encryptedContentProof: proof };
    const held = (deployApproval?: 'automatic'): ApiTokenGrantV1 => ({ ...signed, approvalProfileUpdating: true, actions: deploy,
      ...(deployApproval ? { deployApproval } : {}),
      oauth: { ...oauth, profileProofRules: { actions: null, ...(deployApproval ? { deployApproval } : {}) } } });
    expect(verifyHeldRemoteAssistantProfileProofV2({ ...subject, grant: held() })).toBe(true);
    expect(verifyHeldRemoteAssistantProfileProofV2({ ...subject, grant: held('automatic') })).toBe(false);
    const next: ApiTokenGrantV1 = { ...signed, actions: deploy, oauth };
    for (const row of [held('automatic'), { ...signed, oauth, deployApproval: 'automatic' as const }]) {
      const renewed = await renewRemoteAssistantProfileProofV2({ ...subject, grant: row }, { kind: 'retry', binding, actions: deploy });
      expect(verifyRemoteAssistantConsentProofV2({ ...subject, grant: next, proof: renewed })).toBe(true);
      expect(verifyRemoteAssistantConsentProofV2({ ...subject, grant: { ...next, deployApproval: 'automatic' }, proof: renewed })).toBe(false);
    }
  });

  it('refuses a missing, malformed or truncated proof', () => {
    const proof = createRemoteAssistantConsentProofV2(subject);
    for (const presented of [undefined, '', 'not base64url!', proof.slice(0, 20)]) {
      expect(verifyRemoteAssistantConsentProofV2({ ...subject, proof: presented })).toBe(false);
    }
  });
});
