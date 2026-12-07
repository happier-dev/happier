import { compilePluginJsonSchema, isValidPluginJsonSchemaValue } from '@happier-dev/plugin-sdk/manifest';
import { describe, expect, it } from 'vitest';

import { CHANNEL_STATE_COLLECTION } from '../collections.js';
import {
  createCurrentConversationConnectionFixture,
  type ConversationConnectionFixtureAuthority,
} from './currentConnectionFixture.js';

describe('current Channels connection fixture', () => {
  it('emits strict current connection authority', () => {
    const authority = {
      providerPluginId: 'happier.channel.fixture',
      providerContributionSelection: {
        contributionId: 'fixture-provider',
      },
      providerSetupInput: { source: 'fixture' },
      credentialRef: null,
      transportOrigin: {
        serverIdentityId: 'srv_fixture',
        materializationRef: {
          pluginId: 'happier.channel.fixture',
          machineId: 'machine-fixture',
          materializationId: 'materialization-fixture',
        },
      },
      providerConnectionKey: 'fixture:connection',
      providerConfig: { source: 'fixture' },
      routingIdentityKey: 'f'.repeat(43),
      integrationPrincipal: { id: 'fixture-principal' },
      authorityEpoch: 1,
    } as const satisfies ConversationConnectionFixtureAuthority;
    const connection = createCurrentConversationConnectionFixture({
      connectionId: 'connection-fixture',
      authority,
    });
    const validate = compilePluginJsonSchema(CHANNEL_STATE_COLLECTION.schema);
    const pendingDeleteConnection = {
      ...connection,
      payload: {
        ...connection.payload,
        enabled: false,
        deletionState: 'pendingStopReconciliation' as const,
      },
    };

    expect(isValidPluginJsonSchemaValue(validate, connection)).toBe(true);
    expect(isValidPluginJsonSchemaValue(validate, pendingDeleteConnection)).toBe(true);

    const sourceOrigin = {
      serverIdentityId: authority.transportOrigin.serverIdentityId,
      sourceRef: {
        pluginId: authority.providerPluginId,
        machineId: authority.transportOrigin.materializationRef.machineId,
        sourceCustody: { kind: 'development', registeredRootId: 'provider-root' },
      },
    } as const;
    expect(createCurrentConversationConnectionFixture({ connectionId: 'connection-source-fixture',
      authority: { ...authority, transportOrigin: sourceOrigin } }).payload.transportOrigin)
      .toEqual({ serverIdentityId: authority.transportOrigin.serverIdentityId, machineId: 'machine-fixture' });
    for (const { origin, valid } of [
      { origin: connection.payload.transportOrigin, valid: true },
      { origin: sourceOrigin, valid: false },
      { origin: { ...sourceOrigin, ...authority.transportOrigin }, valid: false },
    ]) {
      expect(isValidPluginJsonSchemaValue(validate, {
        ...connection, payload: { ...connection.payload, transportOrigin: origin },
      })).toBe(valid);
    }

    for (const field of [
      'providerPluginId',
      'providerContributionSelection',
      'providerSetupInput',
      'credentialRef',
      'transportOrigin',
      'transport',
      'providerConnectionKey',
      'providerConfig',
      'routingIdentityKey',
      'integrationPrincipal',
      'authorityEpoch',
      'deletionState',
      'pendingOldTransportStop',
      'historyGap',
      'pollFailure',
    ] as const) {
      const { [field]: _omitted, ...payload } = connection.payload;
      expect(isValidPluginJsonSchemaValue(validate, { ...connection, payload })).toBe(false);
    }
  });
});
