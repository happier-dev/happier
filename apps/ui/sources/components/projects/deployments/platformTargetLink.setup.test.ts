import { describe, expect, it } from 'vitest';
import { t } from '@/text';
import {
  describePreparedPlatformSetup,
  type PreparedPlatformTargetLink,
} from './platformTargetLink';

const principal = {
  kind: 'account',
  accountId: 'owner',
  purpose: { consumer: { pluginId: 'p', localId: 'c' }, purpose: 'deploy' },
  target: {
    kind: 'account',
    account: { service: { pluginId: 'p', localId: 'a' }, accountId: 'a' },
  },
} as const;
const create = (
  providerCreate: Record<string, unknown>,
): PreparedPlatformTargetLink =>
  ({
    kind: 'create',
    requestKey: 'k',
    reviewNotice: null,
    providerCreate: { credentialPrincipal: principal, ...providerCreate },
  }) as PreparedPlatformTargetLink;

// DESIGN-ACCEPT-WIZARD-R3-1201 D1/D7: Setup says what its one press does with what was prepared, by the resource's name,
// never by a field label used as a noun ("A new Service…", "A new Project…"). An existing resource whose Git build the
// Create configures (`existingResource`) is never described as made new.
describe('describePreparedPlatformSetup', () => {
  it('says an existing resource gets a build trigger: heading, press and result line', () => {
    const setup = describePreparedPlatformSetup(
      create({ existingResource: true, resourceName: 'field-guide' }),
      { platform: 'Cloudflare Workers', what: 'main' },
    );
    expect(setup).toEqual({
      kind: 'addBuild',
      heading: t('newApp.deploy.setupTitleAddBuild', {
        resource: 'field-guide',
      }),
      primary: t('newApp.deploy.addBuildAndDeploy'),
      result: t('newApp.deploy.resultAddBuild', {
        resource: 'field-guide',
        what: 'main',
      }),
    });
  });

  it('names a new resource by its name and leaves the heading to the host', () => {
    const setup = describePreparedPlatformSetup(
      create({ resourceName: 'field-guide-site' }),
      { platform: 'Railway', what: 'main' },
    );
    expect(setup).toEqual({
      kind: 'create',
      heading: null,
      primary: t('newApp.deploy.createAndDeploy'),
      result: t('newApp.deploy.resultCreate', {
        resource: 'field-guide-site',
        platform: 'Railway',
        what: 'main',
      }),
    });
  });

  it('deploys when nothing is prepared yet, and says no result', () => {
    expect(
      describePreparedPlatformSetup(null, { platform: 'Vercel', what: 'main' }),
    ).toEqual({
      kind: 'deploy',
      heading: null,
      primary: t('newApp.deploy.deploy'),
      result: null,
    });
  });
});
