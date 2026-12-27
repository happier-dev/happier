import { describe, expect, it } from 'vitest';

import {
  HOME_ADMINISTRATION_ACTIONS_V1,
  HomeAuditListResultV1Schema,
  parseHomeAdministrationEventDetailV1,
  type HomeAdministrationActionV1,
} from './audit.js';

const setting = { secret: true, key: 'secret-setting', from: 'unset', to: 'set' };
const listing = { slug: 'fixture-listing', reason: 'tested' };
const provider = { displayName: 'Fixture sign-in' };
const github = { name: 'fixture-app', organization: 'fixture-org' };
const reset = { meter: 'credits', amount: 1 };
const summaries = {
  'home.owner.claim': { via: 'claim_code' },
  'home.policy.set': { revision: 1, changes: [{ field: 'teamCreationPolicy', from: 'owner', to: 'member' }] },
  'home.settings.set': setting,
  'home.settings.discard': { ...setting, from: 'set', to: 'unset' },
  'hosted_worker.secret_used': { resourceId: 'secret-1', service: 'fixture', purpose: 'test' },
  'machine.infrastructure_action': { operation: 'start' },
  'account.role.set': { from: 'member', to: 'admin' },
  'account.status.set': { from: 'active', to: 'suspended' },
  'account.delete': { outcome: 'deleted' },
  'account.sign_out_everywhere': {},
  'public_profile.restricted': { reason: 'tested' },
  'public_profile.restored': { reason: 'tested' },
  'public_profile.handle_reclaimed': { username: 'fixture', reason: 'tested', notice: 'fixture notice' },
  'community_index.listing.restricted': listing,
  'community_index.listing.restored': listing,
  'community_index.listing.verification.granted': listing,
  'community_index.listing.verification.revoked': listing,
  'community_index.listing.purged': listing,
  'community_index.report.dismissed': { ...listing, reportId: 'report-1' },
  'billing.plan.set': { planId: 'fixture' },
  'billing.plan.cancel': { revoked: 1 },
  'billing.credits.adjust': { ...reset, key: 'fixture' },
  'billing.resync': { changed: true },
  'billing.reset.grant': reset,
  'billing.reset.token.issue': { ...reset, grantId: 'grant-1' },
  'billing.bulk.apply': { ...reset, affectedCount: 1 },
  'economics.rates.apply': { version: 1 },
  'economics.fixedCosts.apply': { id: 'cost-1', operation: 'set' },
  'teams.members.remove': { teamId: 'team-1', membershipId: 'member-1', teamName: 'Fixture' },
  'identity_provider.create': provider,
  'identity_provider.update': provider,
  'identity_provider.secret.replace': provider,
  'identity_provider.enable': provider,
  'identity_provider.disable': provider,
  'identity_provider.remove': provider,
  'github_app.create': { name: github.name },
  'github_app.update': { name: github.name, secretsReplaced: true },
  'github_app.installation.verify': github,
  'github_app.installation.remove': github,
  'github_app.installation.token_issue': { name: github.name, installationId: 'install-1', repositoryId: '10', machineId: 'machine-1' },
} satisfies Record<HomeAdministrationActionV1, unknown>;

describe('Home Activity audit transport', () => {
  it('round-trips the strict stored summary for each declared action', () => {
    const items = HOME_ADMINISTRATION_ACTIONS_V1.map((action, index) => {
      const detail = parseHomeAdministrationEventDetailV1(action, summaries[action]);
      expect(detail, action).toEqual({ action, summary: summaries[action] });
      return {
        ...detail,
        id: `event-${index}`,
        at: index,
        actor: { kind: 'account', accountId: 'account-1', profile: null },
        target: null,
      };
    });

    const page = { items, nextCursor: null };
    expect(HomeAuditListResultV1Schema.parse(JSON.parse(JSON.stringify(page)))).toEqual(page);
  });
});
