import { describe, expect, it } from 'vitest';

import * as protocol from './operationProtocolCapabilitiesV1.js';

type CapabilitySchema = Readonly<{
  safeParse(value: unknown): Readonly<{ success: boolean }>;
}>;

function readCapabilitySchema(): CapabilitySchema {
  const schema = (protocol as Record<string, unknown>)
    .MachineOperationProtocolCapabilitiesV1Schema;
  expect(schema).toBeDefined();
  return schema as CapabilitySchema;
}

describe('MachineOperationProtocolCapabilitiesV1', () => {
  it.each(['connectedAccountAuthentication', 'poolSelectionBatch', 'scmComparisonIndexPaging', 'scmStatusSnapshotPaging', 'filesystemDirectoryPaging', 'guardActivityViewerDay', 'sessionHelperAccountLoans'] as const)('requires advertised %s support and isolates an unsupported leaf', (capability) => {
    const capabilities = { [capability]: { protocolVersions: [1] }, sessionSpawn: { protocolVersions: [1] } };
    expect(protocol.MachineOperationProtocolCapabilitiesV1Schema.safeParse(capabilities).success).toBe(true);
    expect(protocol.supportsMachineOperationProtocolCapabilityV1(capabilities, capability)).toBe(true);
    expect(protocol.supportsMachineOperationProtocolCapabilityV1({}, capability)).toBe(false);
    const newer = { ...capabilities, [capability]: { protocolVersions: [2] } };
    expect(protocol.MachineOperationProtocolCapabilitiesV1Schema.safeParse(newer).success).toBe(false);
    expect(protocol.supportsMachineOperationProtocolCapabilityV1(newer, capability)).toBe(false);
    expect(protocol.supportsMachineOperationProtocolCapabilityV1(newer, 'sessionSpawn')).toBe(true);
  });
  it('negotiates asleep birth and pre-Agent setup without inferring it from an older spawn epoch', () => {
    const current = { sessionSpawn: { protocolVersions: [1, 2, 3, 4] } };
    expect(protocol.MachineOperationProtocolCapabilitiesV1Schema.parse(current)).toEqual(current);
    expect(protocol.supportsMachineSessionSpawnProtocolVersionV1(current, 4)).toBe(true);
    expect(protocol.supportsMachineSessionSpawnProtocolVersionV1({ sessionSpawn: { protocolVersions: [1, 2, 3] } }, 4)).toBe(false);
    expect(protocol.supportsMachineSessionSpawnProtocolVersionV1({ sessionSpawn: { protocolVersions: [1, 2, 4] } }, 4)).toBe(false);
  });
  it('negotiates committed Session observation as spawn epoch three without changing sibling epochs', () => {
    const capabilities = { sessionSpawn: { protocolVersions: [1, 2, 3] }, pluginWebhookClaim: { protocolVersions: [1] } };
    expect(protocol.MachineOperationProtocolCapabilitiesV1Schema.parse(capabilities)).toEqual(capabilities);
    expect(protocol.supportsMachineSessionSpawnProtocolVersionV1(capabilities, 3)).toBe(true);
    expect(protocol.supportsMachineSessionSpawnProtocolVersionV1({ sessionSpawn: { protocolVersions: [1, 2] } }, 3)).toBe(false);
    expect(protocol.supportsMachineSessionSpawnProtocolVersionV1({ sessionSpawn: { protocolVersions: [1, 3] } }, 3)).toBe(false);
    expect(protocol.supportsMachineSessionSpawnProtocolVersionV1({}, 3)).toBe(false);
    expect(protocol.MachineOperationProtocolCapabilitiesV1Schema.safeParse({ pluginWebhookClaim: { protocolVersions: [1, 2, 3] } }).success).toBe(false);
    expect(protocol.MachineOperationProtocolCapabilitiesV1StoredReadSchema.parse({ ...capabilities,
      sessionSpawn: { protocolVersions: [1, 2, 3, 4, 5] },
    })).toEqual({ ...capabilities, sessionSpawn: { protocolVersions: [1, 2, 3, 4] } });
    expect(protocol.supportsMachineSessionSpawnProtocolVersionV1({
      sessionSpawn: { protocolVersions: [1, 2, 3, 4, 5] },
    }, 4)).toBe(true);
  });
  it('advertises enforce-or-refuse requester execution without treating native readiness as support', () => {
    const capabilities = { requesterExecutionIsolation: { protocolVersions: [1] }, sessionSpawn: { protocolVersions: [1] } };
    expect(protocol.MachineOperationProtocolCapabilitiesV1Schema.safeParse(capabilities).success).toBe(true);
    expect(protocol.MachineOperationProtocolCapabilitiesV1StoredReadSchema.safeParse(capabilities)).toMatchObject({
      success: true, data: capabilities,
    });
    expect(protocol.MachineOperationProtocolCapabilitiesV1Schema.safeParse({
      requesterExecutionIsolation: { protocolVersions: [1], effective: true },
    }).success).toBe(false);
    expect(protocol.MachineOperationProtocolCapabilitiesV1StoredReadSchema.safeParse({
      ...capabilities, requesterExecutionIsolation: { protocolVersions: [2] },
    })).toMatchObject({ success: true, data: { sessionSpawn: { protocolVersions: [1] } } });
  });
  it('negotiates private authoring provenance independently and fails closed on an unknown epoch', () => {
    const capability = 'sessionSpawnAuthoringOrigin';
    const capabilities = { sessionSpawnAuthoringOrigin: { protocolVersions: [1] }, sessionSpawn: { protocolVersions: [1] } };
    expect(protocol.MachineOperationProtocolCapabilitiesV1Schema.safeParse(capabilities).success).toBe(true);
    expect(protocol.supportsMachineOperationProtocolCapabilityV1(capabilities, capability)).toBe(true);
    expect(protocol.supportsMachineOperationProtocolCapabilityV1({}, capability)).toBe(false);
    expect(protocol.supportsMachineOperationProtocolCapabilityV1({ ...capabilities,
      sessionSpawnAuthoringOrigin: { protocolVersions: [2] },
    }, capability)).toBe(false);
    expect(protocol.supportsMachineOperationProtocolCapabilityV1({ ...capabilities,
      sessionSpawnAuthoringOrigin: { protocolVersions: [2] },
    }, 'sessionSpawn')).toBe(true);
  });
  it('advertises personal connection broker authority only with the supported second epoch', () => {
    expect(protocol.MachineOperationProtocolCapabilitiesV1Schema.safeParse({
      providerBrokerIngress: { protocolVersions: [1, 2] },
    }).success).toBe(true);
    expect(protocol.MachineOperationProtocolCapabilitiesV1Schema.safeParse({
      providerBrokerIngress: { protocolVersions: [2] },
    }).success).toBe(false);
  });
  it('requires an explicit strict broker ingress capability without inferring it from the Iroh endpoint', () => {
    const endpoint = { protocolVersions: [1], endpointId: 'a'.repeat(64) };
    const capabilities = {
      irohMachineEndpoint: endpoint,
      providerBrokerIngress: { protocolVersions: [1] },
    };
    expect(protocol.MachineOperationProtocolCapabilitiesV1Schema.safeParse(capabilities).success).toBe(true);
    expect(protocol.supportsMachineOperationProtocolCapabilityV1(capabilities, 'providerBrokerIngress')).toBe(true);
    expect(protocol.supportsMachineOperationProtocolCapabilityV1({ irohMachineEndpoint: endpoint }, 'providerBrokerIngress')).toBe(false);
    expect(protocol.supportsMachineOperationProtocolCapabilityV1({
      ...capabilities,
      providerBrokerIngress: { protocolVersions: [2] },
    }, 'providerBrokerIngress')).toBe(false);
    expect(protocol.supportsMachineOperationProtocolCapabilityV1({
      ...capabilities,
      providerBrokerIngress: { protocolVersions: [1], ready: true },
    }, 'providerBrokerIngress')).toBe(true);
    expect(protocol.readMachineIrohEndpointAuthorityV1({ capabilities, revision: 4 })).toEqual({
      endpointId: endpoint.endpointId,
      revision: 4,
    });
  });

  it('requires an explicit strict finite-transfer RPC capability', () => {
    const capabilities = {
      finiteTransferRpc: { protocolVersions: [1] },
    };
    expect(protocol.MachineOperationProtocolCapabilitiesV1Schema.safeParse(capabilities).success).toBe(true);
    expect(protocol.supportsMachineOperationProtocolCapabilityV1(capabilities, 'finiteTransferRpc')).toBe(true);
    expect(protocol.supportsMachineOperationProtocolCapabilityV1({}, 'finiteTransferRpc')).toBe(false);
    expect(protocol.supportsMachineOperationProtocolCapabilityV1({
      finiteTransferRpc: { protocolVersions: [2] },
    }, 'finiteTransferRpc')).toBe(false);
    expect(protocol.supportsMachineOperationProtocolCapabilityV1({
      finiteTransferRpc: { protocolVersions: [1], ready: true },
    }, 'finiteTransferRpc')).toBe(true);
  });

  it('accepts target admission V2 only on the existing input-admission leaf', () => {
    const capabilities = { sessionInputAdmission: { protocolVersions: [1, 2] } };
    expect(protocol.MachineOperationProtocolCapabilitiesV1Schema.safeParse(capabilities).success).toBe(true);
    expect(protocol.supportsMachineOperationProtocolCapabilityV1(capabilities, 'sessionInputAdmission')).toBe(true);
    expect(protocol.supportsMachineSessionInputAdmissionProtocolVersion(capabilities, 1)).toBe(true);
    expect(protocol.supportsMachineSessionInputAdmissionProtocolVersion(capabilities, 2)).toBe(true);
    expect(protocol.supportsMachineSessionInputAdmissionProtocolVersion({
      sessionInputAdmission: { protocolVersions: [1] },
    }, 2)).toBe(false);
    expect(protocol.MachineOperationProtocolCapabilitiesV1Schema.safeParse({ sessionInputAdmission: { protocolVersions: [2] } }).success).toBe(false);
    const recoveryCapabilities = { sessionInputAdmission: { protocolVersions: [1, 2, 3] } };
    expect(protocol.MachineOperationProtocolCapabilitiesV1Schema.safeParse(recoveryCapabilities).success).toBe(true);
    expect(protocol.supportsMachineSessionInputAdmissionProtocolVersion(recoveryCapabilities, 3)).toBe(true);
    expect(protocol.supportsMachineSessionInputAdmissionProtocolVersion(capabilities, 3)).toBe(false);
    expect(protocol.MachineOperationProtocolCapabilitiesV1Schema.safeParse({ sessionInputAdmission: { protocolVersions: [1, 3] } }).success).toBe(false);
  });

  it('admits Follow context only through its strict host-runtime capability leaf', () => {
    const capabilities = { sessionFollow: { contextV1: true } };
    expect(protocol.MachineOperationProtocolCapabilitiesV1Schema.safeParse(capabilities).success).toBe(true);
    expect(protocol.supportsMachineSessionFollowContextV1(capabilities)).toBe(true);
    expect(protocol.supportsMachineSessionFollowContextV1({})).toBe(false);
    expect(protocol.supportsMachineSessionFollowContextV1({ sessionFollow: { contextV1: false } })).toBe(false);
    expect(protocol.supportsMachineSessionFollowContextV1({ sessionFollow: { contextV1: true, wakeV1: false } })).toBe(true);
    expect(protocol.supportsMachineSessionFollowWakeOnHumanChangeV1(capabilities)).toBe(false);
    expect(protocol.supportsMachineSessionFollowWakeOnHumanChangeV1({
      sessionFollow: { contextV1: true, wakeOnHumanChangeV1: true },
    })).toBe(true);
    expect(protocol.supportsMachineSessionFollowWakeOnHumanChangeV1({
      sessionFollow: { contextV1: true, wakeOnHumanChangeV1: false },
    })).toBe(false);
  });
  it('admits the exact Session-spawn protocol versions without widening other operation leaves', () => {
    const schema = readCapabilitySchema();

    expect(schema.safeParse({
      sessionInputAdmission: { protocolVersions: [1] },
      sessionSpawn: { protocolVersions: [1] },
      sessionSpawnPlacementOrigin: { protocolVersions: [1] },
      pluginWebhookClaim: { protocolVersions: [1] },
      irohMachineEndpoint: { protocolVersions: [1], endpointId: 'a'.repeat(64) },
    }).success).toBe(true);
    expect(schema.safeParse({ sessionSpawn: { protocolVersions: [1] } }).success).toBe(true);
    expect(schema.safeParse({ externalActionExecutionAuthorization: { protocolVersions: [1] } }).success).toBe(true);
    expect(protocol.supportsMachineOperationProtocolCapabilityV1({
      sessionSpawnPlacementOrigin: { protocolVersions: [1] },
    }, 'sessionSpawnPlacementOrigin')).toBe(true);
    expect(schema.safeParse({ sessionSpawn: { protocolVersions: [2] } }).success).toBe(false);
    expect(schema.safeParse({ sessionSpawn: { protocolVersions: [1, 2] } }).success).toBe(true);
    expect(protocol.supportsMachineSessionSpawnProtocolVersionV1({
      sessionSpawn: { protocolVersions: [1] },
    }, 1)).toBe(true);
    expect(protocol.supportsMachineSessionSpawnProtocolVersionV1({
      sessionSpawn: { protocolVersions: [1] },
    }, 2)).toBe(false);
    expect(protocol.supportsMachineSessionSpawnProtocolVersionV1({
      sessionSpawn: { protocolVersions: [1, 2] },
    }, 2)).toBe(true);
    expect(schema.safeParse({
      pluginWebhookClaim: { protocolVersions: [1, 2] },
    }).success).toBe(false);
    expect(schema.safeParse({ sessionSpawn: { protocolVersions: [1], stale: true } }).success).toBe(false);
    expect(schema.safeParse({ sessionSpawn: { protocolVersions: [1] }, unknown: true }).success).toBe(false);
    expect(schema.safeParse({
      irohMachineEndpoint: { protocolVersions: [1], endpointId: 'not-an-iroh-endpoint' },
    }).success).toBe(false);
    expect(schema.safeParse({
      irohMachineEndpoint: { protocolVersions: [1], endpointId: 'a'.repeat(64), stale: true },
    }).success).toBe(false);
  });

  it('writes only an exact capability replacement projection', () => {
    const requestSchema = (protocol as Record<string, unknown>)
      .MachineUpdateOperationProtocolCapabilitiesRequestV1Schema as CapabilitySchema | undefined;
    expect(requestSchema).toBeDefined();

    expect(requestSchema?.safeParse({
      capabilities: {
        sessionSpawn: { protocolVersions: [1] },
      },
    }).success).toBe(true);
    expect(requestSchema?.safeParse({
      capabilities: {
        sessionSpawn: { protocolVersions: [1, 2] },
      },
    }).success).toBe(true);
    expect(requestSchema?.safeParse({
      machineId: 'machine-1',
      capabilities: {},
    }).success).toBe(true);
    expect(requestSchema?.safeParse({
      capabilities: {
        sessionSpawn: { protocolVersions: [1] },
        legacyDaemonState: 'must-not-merge',
      },
    }).success).toBe(false);
    expect(requestSchema?.safeParse({
      capabilities: { sessionSpawn: { protocolVersions: [2] } },
    }).success).toBe(false);
  });

  it('preserves known stored support while dropping unknown capability and nested fields', () => {
    const capabilities = {
      sessionSpawn: { protocolVersions: [1, 2], future: true },
      sessionInputAdmission: { protocolVersions: [1, 2], future: true },
      sessionFollow: { contextV1: true, wakeOnHumanChangeV1: true, future: true },
      irohMachineEndpoint: { protocolVersions: [1], endpointId: 'a'.repeat(64), future: true },
      futureCapability: { protocolVersions: [1] },
    };
    expect(protocol.supportsMachineOperationProtocolCapabilityV1(capabilities, 'sessionSpawn')).toBe(true);
    expect(protocol.supportsMachineSessionSpawnProtocolVersionV1(capabilities, 2)).toBe(true);
    expect(protocol.supportsMachineSessionInputAdmissionProtocolVersion(capabilities, 2)).toBe(true);
    expect(protocol.supportsMachineSessionFollowContextV1(capabilities)).toBe(true);
    expect(protocol.supportsMachineSessionFollowWakeOnHumanChangeV1(capabilities)).toBe(true);
    expect(protocol.readMachineIrohEndpointAuthorityV1({ capabilities, revision: 4 })).toEqual({
      endpointId: 'a'.repeat(64), revision: 4,
    });
    expect(protocol.supportsMachineOperationProtocolCapabilityV1(
      capabilities,
      'futureCapability' as protocol.MachineOperationProtocolCapabilityNameV1,
    )).toBe(false);
    expect(protocol.MachineUpdateOperationProtocolCapabilitiesRequestV1Schema.safeParse({ capabilities }).success).toBe(false);
    expect(protocol.MachineRuntimeFactsPublicationRequestV1ReadSchema.parse({ capabilities })).toEqual({
      capabilities: {
        sessionSpawn: { protocolVersions: [1, 2] },
        sessionInputAdmission: { protocolVersions: [1, 2] },
        sessionFollow: { contextV1: true, wakeOnHumanChangeV1: true },
        irohMachineEndpoint: { protocolVersions: [1], endpointId: 'a'.repeat(64) },
      },
    });
  });

  it('negotiates newer epochs against the same known versions at publication and retained reads', () => {
    const capabilities = {
      sessionSpawn: { protocolVersions: [1, 2, 3, 4, 5] },
      sessionInputAdmission: { protocolVersions: [1, 2, 3, 4, 17] },
      providerBrokerIngress: { protocolVersions: [1, 3, 4, 8] },
      filesystemDirectoryPaging: { protocolVersions: [1, 2] },
    };
    const known = {
      sessionSpawn: { protocolVersions: [1, 2, 3, 4] },
      sessionInputAdmission: { protocolVersions: [1, 2, 3, 4] },
      providerBrokerIngress: { protocolVersions: [1, 3, 4] },
      filesystemDirectoryPaging: { protocolVersions: [1] },
    };
    expect(protocol.MachineRuntimeFactsPublicationRequestV1ReadSchema.parse({ capabilities })).toEqual({ capabilities: known });
    expect(protocol.MachineOperationProtocolCapabilitiesV1StoredReadSchema.parse(capabilities)).toEqual(known);
    expect(protocol.MachineRuntimeFactsPublicationRequestV1Schema.safeParse({ capabilities }).success).toBe(false);
  });

  it.each([
    { sessionSpawn: { protocolVersions: [1, '5'] } },
    { sessionSpawn: { protocolVersions: [5] } },
    { sessionSpawn: { protocolVersions: [1, 3, 5] } },
    { sessionSpawn: { protocolVersions: [1, 5.5] } },
    { irohMachineEndpoint: { protocolVersions: [1], endpointId: 'not-an-endpoint' } },
    { sessionFollow: { contextV1: false } },
    { enrollmentRecovery: null },
  ])('refuses a malformed or reserved capability inside a publication: %j', (invalid) => {
    expect(protocol.MachineRuntimeFactsPublicationRequestV1ReadSchema.safeParse({
      capabilities: { finiteTransferRpc: { protocolVersions: [1] }, ...invalid },
    }).success).toBe(false);
  });

  it('preserves the separate recovery observation and exact mutation envelope', () => {
    const schema = protocol.MachineRuntimeFactsPublicationRequestV1ReadSchema;
    expect(schema.parse({ enrollmentRecovery: null })).toEqual({ enrollmentRecovery: null });
    expect(schema.safeParse({ enrollmentRecovery: null, capabilities: {} }).success).toBe(false);
    expect(schema.safeParse({ capabilities: {}, futureEnvelopeField: true }).success).toBe(false);
  });

  it.each([
    { protocolVersions: [99] },
    { protocolVersions: [2] },
    { protocolVersions: '1' },
    {},
    null,
  ])('isolates an unsupported admission leaf from valid sibling capabilities: %j', (sessionInputAdmission) => {
    const capabilities = {
      sessionInputAdmission,
      providerBrokerIngress: { protocolVersions: [1, 2] },
      sessionSpawn: { protocolVersions: [1, 2] },
      sessionFollow: { contextV1: true, wakeOnHumanChangeV1: true },
      irohMachineEndpoint: { protocolVersions: [1], endpointId: 'a'.repeat(64) },
    };
    expect(protocol.supportsMachineOperationProtocolCapabilityV1(capabilities, 'providerBrokerIngress')).toBe(true);
    expect(protocol.supportsMachineOperationProtocolCapabilityV1(capabilities, 'sessionInputAdmission')).toBe(false);
    for (const version of [1, 2, 3] as const) {
      expect(protocol.supportsMachineSessionInputAdmissionProtocolVersion(capabilities, version)).toBe(false);
    }
    expect(protocol.supportsMachineSessionSpawnProtocolVersionV1(capabilities, 2)).toBe(true);
    expect(protocol.supportsMachineSessionFollowContextV1(capabilities)).toBe(true);
    expect(protocol.supportsMachineSessionFollowWakeOnHumanChangeV1(capabilities)).toBe(true);
    expect(protocol.readMachineIrohEndpointAuthorityV1({ capabilities, revision: 4 })).toEqual({
      endpointId: 'a'.repeat(64), revision: 4,
    });
    expect(protocol.MachineUpdateOperationProtocolCapabilitiesRequestV1Schema.safeParse({ capabilities }).success).toBe(false);
  });

  it('exposes one stored projection that drops extras and isolates malformed known leaves', () => {
    const schema = protocol.MachineOperationProtocolCapabilitiesV1StoredReadSchema;
    expect(schema.safeParse({
      sessionSpawn: { protocolVersions: [1], future: true },
      futureCapability: { protocolVersions: [1] },
    })).toEqual({ success: true, data: { sessionSpawn: { protocolVersions: [1] } } });
    expect(schema.parse({
      sessionSpawn: { protocolVersions: [1] },
      sessionFollow: { contextV1: false, future: true },
    })).toEqual({ sessionSpawn: { protocolVersions: [1] }, sessionFollow: undefined });
    expect(protocol.supportsMachineSessionFollowContextV1({
      sessionFollow: { contextV1: false },
    })).toBe(false);
    for (const invalid of [null, [], 'capabilities']) {
      expect(schema.safeParse(invalid).success).toBe(false);
    }
  });

  it('recognizes finite execution only through its explicit V1 leaf', () => {
    const capability: protocol.MachineOperationProtocolCapabilityNameV1 = 'projectFiniteExecution';
    const capabilities = { projectFiniteExecution: { protocolVersions: [1] } };
    expect(protocol.MachineOperationProtocolCapabilitiesV1Schema.safeParse(capabilities).success).toBe(true);
    expect(protocol.supportsMachineOperationProtocolCapabilityV1(capabilities, capability)).toBe(true);
    expect(protocol.supportsMachineOperationProtocolCapabilityV1({}, capability)).toBe(false);
    expect(protocol.supportsMachineOperationProtocolCapabilityV1({
      projectFiniteExecution: { protocolVersions: [2] },
    }, capability)).toBe(false);
    expect(protocol.MachineUpdateOperationProtocolCapabilitiesRequestV1Schema.safeParse({
      capabilities: { projectFiniteExecution: { protocolVersions: [1], installed: true } },
    }).success).toBe(false);
  });

  it('reads endpoint authority only with a current accepted projection revision', () => {
    const readAuthority = (protocol as Record<string, unknown>)
      .readMachineIrohEndpointAuthorityV1 as ((input: Readonly<{
        capabilities: unknown;
        revision: unknown;
      }>) => unknown) | undefined;
    expect(readAuthority).toBeDefined();
    const capabilities = {
      irohMachineEndpoint: { protocolVersions: [1], endpointId: 'a'.repeat(64) },
    };

    expect(readAuthority?.({ capabilities, revision: 4 })).toEqual({
      endpointId: 'a'.repeat(64),
      revision: 4,
    });
    expect(readAuthority?.({ capabilities, revision: null })).toBeNull();
    expect(readAuthority?.({ capabilities: {}, revision: 4 })).toBeNull();
  });

  it('preserves bounded Iroh connection hints in the endpoint authority', () => {
    const endpoint = {
      protocolVersions: [1],
      endpointId: 'a'.repeat(64),
      relayUrls: ['https://relay.example.test'],
      directAddresses: ['192.0.2.10:443'],
    };
    const capabilities = { irohMachineEndpoint: endpoint };
    expect(protocol.MachineOperationProtocolCapabilitiesV1Schema.safeParse(capabilities).success).toBe(true);
    expect(protocol.readMachineIrohEndpointAuthorityV1({ capabilities, revision: 5 })).toEqual({
      endpointId: endpoint.endpointId,
      relayUrls: endpoint.relayUrls,
      directAddresses: endpoint.directAddresses,
      revision: 5,
    });
    for (const invalid of [
      { relayUrls: ['https://user:secret@relay.example.test'] },
      { relayUrls: ['https://relay.example.test', 'https://relay.example.test/'] },
      { directAddresses: ['relay.example.test:443'] },
      { directAddresses: ['192.0.2.10:0'] },
      { token: 'secret' },
    ]) {
      expect(protocol.MachineOperationProtocolCapabilitiesV1Schema.safeParse({
        irohMachineEndpoint: { ...endpoint, ...invalid },
      }).success).toBe(false);
    }
  });
});
