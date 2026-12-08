import { describe, expect, it } from 'vitest';
import { t } from '@/text';
import { describeDeploymentPlatformRefusal } from './deploymentPlatformRefusal';

// AUTO-LIVE-REVIEW #186 row R4: Use existing on a Vercel project that another Environment already links was refused
// `provider_scope_already_linked`, and Review said "Couldn't create the Vercel project … Vercel didn't create the project".
// Assertions name which copy was chosen (its key), not its wording.
describe('describeDeploymentPlatformRefusal', () => {
  it('names a taken name when the platform refuses the project it was asked to create', () => {
    const copy = describeDeploymentPlatformRefusal({
      platform: 'Vercel',
      name: 'storefront',
      resource: 'create',
      code: 'provider_request_failed',
      cause: { httpStatus: 409, errorCode: 'conflict' },
    });
    expect(copy.title).toBe(t('newApp.deploy.plan.platformRefusedTitle', { name: 'storefront', platform: 'Vercel' }));
    expect(copy.row).toBe(t('newApp.deploy.plan.nameTaken'));
    expect(copy.specific).toBe(true);
  });

  it('names a link refusal for an already-linked project and leaves its reason to the shared recovery owner', () => {
    const copy = describeDeploymentPlatformRefusal({
      platform: 'Vercel',
      name: 'storefront',
      resource: 'existing',
      code: 'provider_scope_already_linked',
    });
    expect(copy.title).toBe(t('newApp.deploy.plan.platformLinkRefusedTitle', { name: 'storefront', platform: 'Vercel' }));
    expect(copy.row).toBe(t('newApp.deploy.plan.alreadyLinked'));
    // deploymentFailureRecoveryV1 owns the sentence for `provider_scope_already_linked` (REVIEW-DELTA6 F3).
    expect(copy.specific).toBe(false);
  });

  it('names any other refused link of an existing project as a link refusal, never a creation', () => {
    const copy = describeDeploymentPlatformRefusal({
      platform: 'Vercel',
      name: 'storefront',
      resource: 'existing',
      code: 'provider_request_failed',
    });
    expect(copy.title).toBe(t('newApp.deploy.plan.platformLinkRefusedTitle', { name: 'storefront', platform: 'Vercel' }));
    expect(copy.row).toBe(t('newApp.deploy.plan.linkRefusedRow'));
    expect(copy.specific).toBe(false);
  });

  // R3 D1/D6: configuring an existing resource's Git build is never told as creating it.
  it('names a refused build trigger on an existing resource by that resource, never as a creation', () => {
    const copy = describeDeploymentPlatformRefusal({ platform: 'Cloudflare Workers', name: 'field-guide', resource: 'addBuild',
      code: 'provider_request_failed' });
    expect(copy.title).toBe(t('newApp.deploy.plan.addBuildRefusedTitle', { name: 'field-guide' }));
    expect(copy.title).not.toBe(t('newApp.deploy.plan.platformRefusedTitle', { name: 'field-guide', platform: 'Cloudflare Workers' }));
  });
});
