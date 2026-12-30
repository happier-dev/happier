import { describe, expect, it } from 'vitest';
import { t } from '@/text';

import {
  describeRegistrySourceFailure,
  describeRegistrySourceSubmitFailure,
  readRegistryFailureStatus,
  registrySourceFailureLine,
} from './describeRegistrySourceStatus';

describe('registry outage words', () => {
  it('names an unreachable source in one sentence, never "this registry" after a name', () => {
    expect(
      describeRegistrySourceFailure(
        { state: 'unreachable' },
        'Happier catalog',
      ),
    ).toBe('Couldn’t reach Happier catalog');
    expect(describeRegistrySourceFailure(null, 'MCP Registry')).toBe(
      'Couldn’t reach MCP Registry',
    );
  });

  it('keeps a typed reason other than unreachable beside the source', () => {
    expect(
      describeRegistrySourceFailure({ state: 'auth_failed' }, 'Acme'),
    ).toBe('Acme · Token rejected. Replace the token.');
  });

  it('says that an address without a registry is not a valid source', () => {
    expect(describeRegistrySourceFailure({ state: 'not_found' }, 'Acme')).toBe(
      describeRegistrySourceFailure({ state: 'invalid_source' }, 'Acme'),
    );
  });

  it('offers the requester’s GitHub sign-in when a shared Machine cannot use its native sign-in', () => {
    const status = readRegistryFailureStatus({ registryStatus: { state: 'github_account_required' } });
    expect(registrySourceFailureLine({ status }, 'Acme').message).toContain('Connect your GitHub account');
  });

  it('says why a shared computer refuses a private registry instead of calling it unreachable', () => {
    const status = readRegistryFailureStatus({ requirement: 'requester_account_settings' }, 'requester_account_material_unavailable');
    expect(registrySourceFailureLine({ status }, 'Private Git').message).toContain('Try it on your own computer');
  });

  it('an outage line without a known source says the catalogs, and always has Details to reveal', () => {
    const line = registrySourceFailureLine(
      { status: { state: 'unreachable' } },
      null,
    );
    expect(line.message).toBe('Couldn’t reach the catalogs');
    expect(line.details.length).toBeGreaterThan(0);
  });

  it('keeps what the producer said about held rows behind Details, under the named line', () => {
    const line = registrySourceFailureLine(
      {
        status: { state: 'unreachable' },
        message: 'Updated earlier · Couldn’t reach this registry.',
      },
      'skills.sh',
    );
    expect(line.message).toBe('Couldn’t reach skills.sh');
    expect(line.details).toContain(
      'Updated earlier · Couldn’t reach this registry.',
    );
  });
});

describe('adding a registry source', () => {
  it.each([
    ['needs_machine', 'promptLibrary.registriesStatus.needsMachine'],
    ['invalid_source', 'promptLibrary.registriesStatus.invalidSource'],
    ['auth_failed', 'capabilities.registries.add.tokenRejected'],
  ] as const)('reports %s from the Add Action', async (state, message) => {
    const failure = Object.assign(new Error('Action failure'), { result: { details: { registryStatus: { state } } } });
    expect(await describeRegistrySourceSubmitFailure(failure)).toBe(t(message));
  });

  it('keeps an unknown Action failure generic', async () => {
    expect(await describeRegistrySourceSubmitFailure(new Error('Internal error'))).toBe(t('capabilities.registries.add.failed'));
  });
});
