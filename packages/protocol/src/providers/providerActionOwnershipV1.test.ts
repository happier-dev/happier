import { expect, it } from 'vitest';

import { PROVIDER_ACTION_IDS_V1 } from './providerActionIdsV1.js';
import { readRequesterProviderMachineActionRoleV1, requesterProviderConnectionReaderV1 } from './providerActionOwnershipV1.js';

const read = (actionId: string, input: unknown) => requesterProviderConnectionReaderV1(actionId)?.(input);

it('names the one saved connection in every Provider Action that a guest runs with it', () => {
  const bringsNothing = PROVIDER_ACTION_IDS_V1.filter(actionId => readRequesterProviderMachineActionRoleV1(actionId) === 'use'
    && !requesterProviderConnectionReaderV1(actionId));
  // Describe brings its own projection of the saved rows; cancelling a load needs no connection and no key.
  expect(bringsNothing).toEqual(['providers.connections.describe', 'providers.models.cancel_load']);
  expect(read('providers.usage.refresh', { machineId: 'friend', connectionId: 'pc_mine' })).toBe('pc_mine');
  expect(read('providers.batch.results', { machineId: 'friend', connectionId: 'pc_mine', batch: {} })).toBe('pc_mine');
  expect(read('providers.models.projection', { sourceConnectionId: 'pc_mine' })).toBe('pc_mine');
  // Testing a Provider before saving it brings the one being set up.
  expect(read('providers.probe', { kind: 'draft', draftConnectionId: 'pc_draft', machineId: 'friend' })).toBe('pc_draft');
  // Refreshing models from the Provider page and from a model list.
  expect(read('providers.models.refresh', { machineId: 'friend', connectionId: 'pc_mine', forceRefresh: true })).toBe('pc_mine');
  expect(read('providers.models.refresh', { machineId: 'friend', sourceConnectionId: 'pc_mine', forceRefresh: true })).toBe('pc_mine');
  expect(read('providers.binding.status', { machineId: 'friend', selection: { v: 1, updatedAt: 1,
    ref: { agentTargetKey: 'agent:a/b', providerConnectionId: 'pc_mine', modelId: 'model-a' } } })).toBe('pc_mine');
});

it('names no connection for what stays with the computer\'s owner or has none', () => {
  expect(requesterProviderConnectionReaderV1('providers.connections.start_local')).toBeUndefined();
  expect(requesterProviderConnectionReaderV1('session.send')).toBeUndefined();
  expect(read('providers.usage.refresh', { machineId: 'friend', connectedAccountSource: {} })).toBeUndefined();
  expect(read('providers.binding.status', { machineId: 'friend', sessionId: 'session' })).toBeUndefined();
});
