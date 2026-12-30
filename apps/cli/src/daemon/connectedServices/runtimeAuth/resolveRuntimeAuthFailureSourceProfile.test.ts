import { describe, expect, it, vi } from 'vitest';

import { resolveRuntimeAuthFailureSourceProfile } from './resolveRuntimeAuthFailureSourceProfile';

const classification = {
  kind: 'usage_limit',
  limitCategory: 'usage_limit',
  serviceId: 'claude-subscription',
  profileId: null,
  groupId: 'claude',
  groupGeneration: 4,
  expectedCredentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
  sourceProviderAccountId: 'acct-live',
  resetsAtMs: null,
  planType: null,
  rateLimits: null,
  source: 'structured_provider_error',
} as const;

describe('resolveRuntimeAuthFailureSourceProfile', () => {
  it('maps only a unique provider-reported organization without borrowing a current provider account', async () => {
    await expect(resolveRuntimeAuthFailureSourceProfile({
      classification: { ...classification, sourceProviderAccountId: null, sourceProviderOrganizationId: null,
        providerReportedOrganizationId: 'org-live' },
      getGroupMembers: async () => [{ profileId: 'live-profile' }],
      resolveProviderAccountIdentity: async () => ({ providerAccountId: 'another-user', providerOrganizationId: 'org-live' }),
    })).resolves.toMatchObject({ profileId: 'live-profile', groupGeneration: null, expectedCredentialRevision: null });
  });

  it.each([
    { captured: 'org-live', reported: null },
    { captured: null, reported: 'org-live' },
    { captured: 'org-live', reported: 'org-live' },
  ])('keeps the captured tuple with compatible organization evidence: $captured/$reported', async ({ captured, reported }) => {
    const capturedFailure = { ...classification, profileId: 'launch-profile',
      sourceProviderOrganizationId: captured, providerReportedOrganizationId: reported };
    const getGroupMembers = vi.fn(async () => [{ profileId: 'live-profile' }]);
    await expect(resolveRuntimeAuthFailureSourceProfile({
      classification: capturedFailure,
      getGroupMembers,
      resolveProviderAccountIdentity: async () => ({ providerAccountId: 'acct-live', providerOrganizationId: 'org-live' }),
    })).resolves.toBe(capturedFailure);
    expect(getGroupMembers).not.toHaveBeenCalled();
  });

  it('leaves a contradictory report unattributed when two members match the vendor organization', async () => {
    await expect(resolveRuntimeAuthFailureSourceProfile({
      classification: { ...classification, profileId: 'launch-profile',
        sourceProviderOrganizationId: 'org-old', providerReportedOrganizationId: 'org-live' },
      getGroupMembers: async () => [{ profileId: 'a' }, { profileId: 'b' }],
      resolveProviderAccountIdentity: async () => ({ providerAccountId: 'acct-live', providerOrganizationId: 'org-live' }),
    })).resolves.toMatchObject({ profileId: null, groupGeneration: null, expectedCredentialRevision: null });
  });

  it.each(['missing', 'unreadable'])('requires every sibling identity to prove organization uniqueness: %s', async (state) => {
    await expect(resolveRuntimeAuthFailureSourceProfile({
      classification: { ...classification, sourceProviderAccountId: null, providerReportedOrganizationId: 'org-live' },
      getGroupMembers: async () => [{ profileId: 'launch-profile' }, { profileId: 'unknown' }],
      resolveProviderAccountIdentity: async (profileId) => {
        if (profileId === 'unknown') {
          if (state === 'unreadable') throw new Error('identity unavailable');
          return null;
        }
        return { providerAccountId: 'acct-live', providerOrganizationId: 'org-live' };
      },
    })).resolves.toMatchObject({ profileId: null, groupGeneration: null, expectedCredentialRevision: null });
  });

  it('keeps account-only service attribution independent of incidental organization metadata', async () => {
    await expect(resolveRuntimeAuthFailureSourceProfile({
      classification: { ...classification, serviceId: 'happier.agent.codex/openai-codex' },
      getGroupMembers: async () => [{ profileId: 'live-profile' }],
      resolveProviderAccountIdentity: async () => ({ providerAccountId: 'acct-live', providerOrganizationId: 'metadata-org' }),
    })).resolves.toMatchObject({ profileId: 'live-profile' });
  });

  it('does not substitute a user id for a missing vendor organization when the request lacks a profile', async () => {
    await expect(resolveRuntimeAuthFailureSourceProfile({ classification: { ...classification, providerReportedOrganizationId: null },
      getGroupMembers: async () => [{ profileId: 'launch-profile' }],
      resolveProviderAccountIdentity: async () => ({ providerAccountId: 'acct-live' }),
    })).resolves.toMatchObject({ profileId: null, groupGeneration: null, expectedCredentialRevision: null });
  });

  it('attributes a unique vendor organization that contradicts the captured organization', async () => {
    await expect(resolveRuntimeAuthFailureSourceProfile({
      classification: { ...classification, profileId: 'launch-profile',
        sourceProviderOrganizationId: 'org-old', providerReportedOrganizationId: 'org-live' },
      getGroupMembers: async () => [{ profileId: 'launch-profile' }, { profileId: 'live-profile' }],
      resolveProviderAccountIdentity: async (profileId) => ({
        providerAccountId: 'acct-live', providerOrganizationId: profileId === 'live-profile' ? 'org-live' : 'org-old',
      }),
    })).resolves.toMatchObject({ profileId: 'live-profile', groupGeneration: null, expectedCredentialRevision: null });
  });

  it('maps exact provider account evidence to the unique group member and drops stale tuple fields', async () => {
    await expect(resolveRuntimeAuthFailureSourceProfile({
      classification,
      getGroupMembers: async () => [{ profileId: 'launch-profile' }, { profileId: 'live-profile' }],
      resolveProviderAccountIdentity: async (profileId) => ({ providerAccountId: profileId === 'live-profile' ? 'acct-live' : 'acct-old' }),
    })).resolves.toMatchObject({
      profileId: 'live-profile',
      groupGeneration: null,
      expectedCredentialRevision: null,
    });
  });

  it('clears an ambiguous stale source tuple', async () => {
    const result = await resolveRuntimeAuthFailureSourceProfile({
      classification,
      getGroupMembers: async () => [{ profileId: 'a' }, { profileId: 'b' }],
      resolveProviderAccountIdentity: async () => ({ providerAccountId: 'acct-live' }),
    });
    expect(result).toMatchObject({ profileId: null, groupGeneration: null, expectedCredentialRevision: null });
  });

  it('does not load the group without provider account evidence', async () => {
    const getGroupMembers = vi.fn(async () => [{ profileId: 'a' }]);
    const input = { ...classification, sourceProviderAccountId: null };
    expect(await resolveRuntimeAuthFailureSourceProfile({
      classification: input,
      getGroupMembers,
      resolveProviderAccountIdentity: async () => ({ providerAccountId: 'acct-live' }),
    })).toBe(input);
    expect(getGroupMembers).not.toHaveBeenCalled();
  });
});
