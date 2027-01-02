import { describe, expect, it } from 'vitest';
import { z } from 'zod/mini';

import { DEFAULT_LIVE_ACTIVITY_REMOTE_UPDATE_CAPABILITY_DIAGNOSTICS } from '../../../activity/live/remoteUpdateCapabilities.js';
import { FeaturesResponseSchema } from '../featuresResponseSchema.js';
import { DEFAULT_AUTH_CAPABILITIES } from './authCapabilities.js';
import { CapabilitiesSchema } from './capabilitiesSchema.js';
import { GuestCliIdentityV1Schema } from './guestCliIdentityV1.js';

describe('CapabilitiesSchema (server capabilities)', () => {

  const remoteUpdates = DEFAULT_LIVE_ACTIVITY_REMOTE_UPDATE_CAPABILITY_DIAGNOSTICS;
  const peerMediation = {
    grantSigningKeys: [{ keyId: 'current', publicKey: 'public' }],
    tcpTunnelRelayAuthorizationMintVersions: [2],
  };
  const simulatorPreview = { enabled: true, available: true, supportedPlatforms: ['ios'] };
  const sessionMessages = { role: true, turns: true };
  const modelCapability = { supported: true, providerToHappier: { supported: true, source: 'snapshot' } };
  const homeFeatures = { teams: { enabled: true } };
  const homeIdentity = { serverIdentityId: 'srv_newer_home' };
  const retention = {
    policyVersion: 1,
    enabled: true,
    sessions: {
      mode: 'delete_inactive',
      inactivityDays: 30,
      requires: ['updatedAt', 'lastActiveAt'],
    },
    accountChanges: { mode: 'delete_older_than', days: 30 },
    voiceSessionLeases: { mode: 'keep_forever' },
    userFeedItems: { mode: 'delete_older_than', days: 90 },
    publicShareAccessLogs: { mode: 'delete_older_than', days: 30 },
    terminalAuthRequests: { mode: 'delete_older_than', days: 7 },
    accountAuthRequests: { mode: 'delete_older_than', days: 7 },
    authPairingSessions: { mode: 'delete_older_than', days: 7 },
    repeatKeys: { mode: 'delete_older_than', days: 7 },
    globalLocks: { mode: 'delete_older_than', days: 7 },
    automationRuns: { mode: 'delete_older_than', days: 30 },
    automationRunEvents: { mode: 'delete_older_than', days: 30 },
    usageEvents: { mode: 'keep_forever' },
  };
  const publishedNeighbors = {
    serverIdentity: homeIdentity,
    server: { canonicalServerUrl: 'https://home.example.test' },
  };

  it.each([
    ['browser diagnostics', { browser: { automation: { enabled: true }, diagnostics: { bodyCapture: 'future' } } },
      { browser: { automation: { enabled: true } } }],
    ['local preview', { localServices: { preview: { enabled: true, compressionPolicy: 'future', cookiePolicy: 'future' }, inventory: { enabled: true } } },
      { localServices: { inventory: { enabled: true } } }],
    ['local actions', { localServices: { actions: { supportedKinds: ['future'], terminate: { enabled: true } } } },
      { localServices: { actions: { terminate: { enabled: true } } } }],
    ['peer observability', { machines: { peerMediation: { ...peerMediation, observability: { enabled: true, payloadCapture: 'future' } } } },
      { machines: { peerMediation } }],
    ['relay mint epoch', { machines: { peerMediation: { ...peerMediation, tcpTunnelRelayAuthorizationMintVersions: [3] } } },
      { machines: { peerMediation: { grantSigningKeys: peerMediation.grantSigningKeys } } }],
    ['simulator inventory', { devices: { simulatorPreview: { ...simulatorPreview, availableDevices: [
      { v: 2, platform: 'ios', simulatorId: 'sim', deviceId: 'device', displayName: 'iPhone',
        capture: { status: 'unavailable', reasonCode: 'not_ready' } },
    ] } } }, { devices: { simulatorPreview } }],
    ['pet sync media types', { pets: { sync: { supportedMediaTypes: ['image/future'], maxImportedPetsPerAccount: 3 } } },
      { pets: { sync: { maxImportedPetsPerAccount: 3 } } }],
    ['pet sync policy', { pets: { sync: { encryptedCustomPetSyncPolicy: 'future', maxImportedPetsPerAccount: 3 } } },
      { pets: { sync: { maxImportedPetsPerAccount: 3 } } }],
    ['session state transport', { session: { messages: sessionMessages, state: { intent: { model: {
      ...modelCapability, happierToProvider: { supported: true, transport: 'future' },
    } } } } }, { session: { messages: sessionMessages, state: { intent: { model: modelCapability } } } }],
    ['session state source', { session: { messages: sessionMessages, state: { intent: {
      model: { ...modelCapability, providerToHappier: { supported: true, source: 'future' } }, role: modelCapability,
    } } } }, { session: { messages: sessionMessages, state: { intent: {
      model: { supported: true }, role: modelCapability,
    } } } }],
    ['session records epoch', { session: { messages: sessionMessages, systemRecords: { protocolVersions: [2] }, follow: { contextVersion: 1 } } },
      { session: { messages: sessionMessages, follow: { contextVersion: 1 } } }],
    ['session Follow epoch', { session: { messages: sessionMessages, systemRecords: { protocolVersions: [1] }, follow: { contextVersion: 2 } } },
      { session: { messages: sessionMessages, systemRecords: { protocolVersions: [1] } } }],
    ['Home search', { homeSearch: { enabled: true, reason: 'future' } }, {}],
    ['usage analytics', { usageAnalytics: {
      version: 2, eventsIngest: { path: '/events' }, query: { path: '/query' },
      legacy: { usageReportsPath: '/reports', usageQueryPath: '/legacy-query' },
    } }, {}],
    ['file storage', { fileStorage: { public: { status: 'unavailable', reason: 'future' }, private: { status: 'available' } } }, {}],
    ['remote Live Activities', { liveActivities: { remoteUpdates: {
      ...remoteUpdates, capabilities: { ...remoteUpdates.capabilities, pushToStart: {
        ...remoteUpdates.capabilities.pushToStart, events: ['start', 'future'],
      } },
    } } }, {}],
    ['plugin artifact hosting', { plugins: { uiArtifactHosting: { enabled: 'future' }, homeChannelApps: ['test.app'] } },
      { plugins: { uiArtifactHosting: { enabled: false }, homeChannelApps: ['test.app'] } }],
  ])('reads an otherwise valid Home with unfamiliar %s', (_section, input, withoutSection) => {
    const expected = FeaturesResponseSchema.parse({ features: homeFeatures, capabilities: { ...publishedNeighbors, ...withoutSection } });
    const parsed = FeaturesResponseSchema.parse({ features: homeFeatures, capabilities: { ...publishedNeighbors, ...input } });
    expect(parsed.capabilities.serverIdentity).toEqual(homeIdentity);
    expect(parsed.features.teams.enabled).toBe(true);
    expect(parsed).toEqual(expected);
  });

  it.each([
    ['server identity', { serverIdentity: 'future' }],
    ['sign-in policy', { auth: { ...DEFAULT_AUTH_CAPABILITIES, mtls: { ...DEFAULT_AUTH_CAPABILITIES.mtls, mode: 'future' } } }],
    ['encryption policy', { encryption: { storagePolicy: 'future', allowAccountOptOut: false, defaultAccountMode: 'e2ee' } }],
    ['stored content protocol', { accountStoredContentCompatibility: {
      v: 2, minimumProtocolVersion: 1, currentProtocolVersion: 1, declarationTransport: 'http-header-and-socket-auth-v1',
    } }],
    ['account directory', { accountDirectory: {
      version: 2, homeDirectory: true, homeEnrollment: true,
      homeLoginAssertion: { keyId: '0'.repeat(64), publicKeyBase64Url: 'A'.repeat(2603) },
    } }],
    ['retention', { retention: { ...retention, policyVersion: 2 } }],
    ['legacy retention', { server: { retention: { ...retention, policyVersion: 2 } } }],
    ['sharing readiness', { sharing: { publicLinksReady: 'future' } }],
    ['Connected Account protocol', { connectedServices: { qualifiedAccounts: { protocolVersion: 5 } } }],
    ['Connected Account removal protocol', { connectedServices: { credentialRemovalReview: { protocolVersion: 2 } } }],
    ['Provider Broker protocol', { providerBroker: { protocolVersions: [1, 2, 5] } }],
    ['Provider Broker action protocol', { providerBroker: { protocolVersions: [1, 2], actionProtocolVersions: [5] } }],
    ['Provider Broker quota protocol', { providerBroker: { protocolVersions: [1, 2], quotaProtocolVersions: [6] } }],
  ])('refuses unreadable %s', (_section, capabilities) => {
    expect(FeaturesResponseSchema.safeParse({ features: homeFeatures, capabilities: { ...publishedNeighbors, ...capabilities } }).success)
      .toBe(false);
  });

  it('refuses a malformed feature gate even when capability diagnostics are unreadable', () => {
    const capabilities = { ...publishedNeighbors, homeSearch: { enabled: true, reason: 'future' } };
    expect(FeaturesResponseSchema.safeParse({ features: { teams: { enabled: 'future' } }, capabilities }).success)
      .toBe(false);
  });

  it('retains exact source export target and archive pins while refusing executable descriptor drift', () => {
    const payload = { target: { os: 'linux', arch: 'x64' }, sha256: 'a'.repeat(64),
      url: '/v1/runtime/guest-cli/payloads/linux/x64' };
    const guestCli = { source: 'home-payload', line: '0.3', channel: 'stable', payloads: [payload] };
    expect(CapabilitiesSchema.parse({ guestCli })).toHaveProperty('guestCli', guestCli);
    for (const invalid of [
      { ...guestCli, source: 'public-release' },
      { ...guestCli, payloads: [{ ...payload, sha256: 'A'.repeat(64) }] },
      { ...guestCli, payloads: [{ ...payload, target: { os: 'windows', arch: 'x64' } }] },
      { ...guestCli, payloads: [{ ...payload, url: 'file:///tmp/cli.tar.gz' }] },
    ]) expect(CapabilitiesSchema.parse({ guestCli: invalid }).guestCli).toBeUndefined();
    // A newer Home may say more about itself and its archive. The pins stay, the added fields go.
    expect(CapabilitiesSchema.parse({
      guestCli: { ...guestCli, zzNewField: true, payloads: [{ ...payload, zzNewField: true }] },
    }).guestCli).toEqual(guestCli);
    // What an admission keeps stays exact.
    expect(GuestCliIdentityV1Schema.safeParse({ ...guestCli, zzNewField: true }).success).toBe(false);
    expect(GuestCliIdentityV1Schema.safeParse({ ...guestCli, payloads: [{ ...payload, zzNewField: true }] }).success).toBe(false);
  });
  it('reads a newer Home whose lists name something this release does not know, and keeps what it knows', () => {
    const parsed = CapabilitiesSchema.parse({
      serverIdentity: { serverIdentityId: 'srv_newer_home' },
      browser: {
        automation: { enabled: true, supportedActions: ['snapshot', 'newerAction'], supportedAdapterKinds: ['newerAdapter'] },
        internal: { supportedStorageModes: ['session', 'newerMode'] },
      },
      localServices: { managed: { supportedRestartPolicies: ['never', 'newerPolicy'] } },
      machines: { peerMediation: { observability: { supportedFlowKinds: ['newerFlow'] } } },
      devices: { simulatorPreview: { supportedPlatforms: ['newerPlatform'] } },
    });
    expect(parsed.serverIdentity.serverIdentityId).toBe('srv_newer_home');
    expect(parsed.browser.automation).toMatchObject({ enabled: true, supportedActions: ['snapshot'], supportedAdapterKinds: [] });
    expect(parsed.machines.peerMediation.observability.supportedFlowKinds).toEqual([]);
    // A list that is no list is still refused.
    expect(CapabilitiesSchema.safeParse({ browser: { automation: { supportedActions: 'snapshot' } } }).success).toBe(false);
  });
  it('reads the Home guest CLI artifact identity independently of release diagnostics', () => {
    for (const source of ['home-payload', 'public-release']) {
      for (const channel of ['stable', 'preview', 'publicdev']) {
        const guestCli = { source, line: '0.3', channel };
        expect(Reflect.get(CapabilitiesSchema.parse({ guestCli }), 'guestCli')).toEqual(guestCli);
      }
    }
    expect(Reflect.get(CapabilitiesSchema.parse({}), 'guestCli')).toBeUndefined();
    for (const guestCli of [{ source: 'unknown', line: '0.3', channel: 'stable' }, { source: 'public-release', line: '0.3.1', channel: 'stable' }, { source: 'public-release', line: '0.3' }, { source: 'public-release', line: '0.3', channel: 'dev' }, { source: 'public-release', line: '0.3', channel: 'internaldev' }]) {
      const parsed = CapabilitiesSchema.parse({ guestCli, serverRelease: { version: '0.2.10' } });
      expect(Reflect.get(parsed, 'guestCli')).toBeUndefined();
      expect(parsed.serverRelease).toEqual({ version: '0.2.10' });
    }
  });
  it('retains the Home host fact when its answer includes new fields', () => {
    const homeHostFact = { kind: 'known', machineName: 'workstation', platform: 'linux', mobility: 'stationary' };
    const read = (fact: unknown) => FeaturesResponseSchema.parse({ features: homeFeatures, homeHostFact: fact }).homeHostFact;
    expect(read({ ...homeHostFact, zzNewField: true })).toEqual(homeHostFact);
    expect(read({ ...homeHostFact, mobility: 'future', zzNewField: true })).toBeUndefined();
  });

  it('reads Home Connected Account publication support without dropping sibling capabilities', () => {
    const machines = { connectedAccountAuthentication: { protocolVersions: [1] }, transfer: { serverRouted: { maxBytes: 42 } } };
    expect(CapabilitiesSchema.parse({
      machines: { ...machines, connectedAccountAuthentication: { protocolVersions: [1], zzNewField: true } },
    }).machines).toMatchObject(machines);
    expect(Reflect.get(CapabilitiesSchema.parse({}).machines, 'connectedAccountAuthentication')).toBeUndefined();
    const parsed = CapabilitiesSchema.parse({ machines: { ...machines, connectedAccountAuthentication: { protocolVersions: [2] } } });
    expect(Reflect.get(parsed.machines, 'connectedAccountAuthentication')).toBeUndefined();
    expect(parsed.machines.transfer.serverRouted.maxBytes).toBe(42);
  });
  it('reads Home spawn epoch support independently and withdraws only an unknown leaf', () => {
    const machines = { sessionSpawn: { protocolVersions: [1, 2, 3, 4] }, transfer: { serverRouted: { maxBytes: 42 } } };
    expect(CapabilitiesSchema.parse({
      machines: { ...machines, sessionSpawn: { protocolVersions: [1, 2, 3, 4], zzNewField: true } },
    }).machines).toMatchObject(machines);
    expect(Reflect.get(CapabilitiesSchema.parse({}).machines, 'sessionSpawn')).toBeUndefined();
    for (const malformed of [{ protocolVersions: [3] }, { protocolVersions: [1, 2, 3, 4, 5] }, { protocolVersions: [1, 2, 3, 4, 5], zzNewField: true }, true]) {
      const parsed = CapabilitiesSchema.parse({ machines: { ...machines, sessionSpawn: malformed } });
      expect(Reflect.get(parsed.machines, 'sessionSpawn')).toBeUndefined();
      expect(parsed.machines.transfer.serverRouted.maxBytes).toBe(42);
    }
  });
  it('reads the Home requester-isolation version without poisoning unrelated capabilities', () => {
    const machines = { requesterExecutionIsolation: { protocolVersions: [1] }, transfer: { serverRouted: { maxBytes: 42 } } };
    expect(CapabilitiesSchema.parse({
      machines: { ...machines, requesterExecutionIsolation: { protocolVersions: [1], effective: true } },
    }).machines.requesterExecutionIsolation).toEqual({ protocolVersions: [1] });
    for (const malformed of [{ protocolVersions: [2] }, { effective: true }, { protocolVersions: [1, 2], effective: true }, true]) {
      const parsed = CapabilitiesSchema.parse({ machines: { ...machines, requesterExecutionIsolation: malformed } });
      expect(Reflect.get(parsed.machines, 'requesterExecutionIsolation')).toBeUndefined();
      expect(parsed.machines.transfer.serverRouted.maxBytes).toBe(42);
    }
    expect(Reflect.get(CapabilitiesSchema.parse({}).machines, 'requesterExecutionIsolation')).toBeUndefined();

    // Exact relevant decoder from cli-v0.2.17 / cli-v0.2.17-preview.1,
    // a2c45c86804b24e60ac0b76146a3ef36dfcaa15b, capabilitiesSchema.ts:
    // ui-web-v0.2.19 / ui-web-v0.2.19-preview.25 at 63829e3cd6a8f1f48b10891af0c8b2313e51ac7e
    // have the same decoder. Outer and machines are z.object, not strict; the moving ../0.2
    // 285ee7c5acb3bea1489896a254e4445f2483a213 retains this same decoder.
    const predecessorMachines = z.object({
      transfer: z.object({ serverRouted: z.object({ maxBytes: z.number() }) }),
    });
    const predecessorCapabilities = z.object({ machines: predecessorMachines });
    expect(predecessorCapabilities.parse({ machines })).toEqual({
      machines: { transfer: { serverRouted: { maxBytes: 42 } } },
    });
  });

  it('reads Collection deployment limits in one optional additive top-level capability family', () => {
    const limits = {
      maxRowEncodedBytes: 262_144,
      maxBatchBytes: 1_048_576,
      maxBatchRows: 64,
      maxAccountRows: 10_000,
      maxAccountBytes: 16_777_216,
    };

    expect(CapabilitiesSchema.parse({}).pluginDataCollections).toBeUndefined();
    expect(CapabilitiesSchema.parse({ pluginDataCollections: limits }).pluginDataCollections)
      .toEqual(limits);
    expect(CapabilitiesSchema.parse({
      pluginDataCollections: { ...limits, unexpected: true },
    }).pluginDataCollections).toEqual(limits);

    // The prospective predecessor has a root-open reader. It must discard the
    // new family rather than treating it as a strict child-field extension.
    const OldCapabilitiesSchema = z.object({
      server: z._default(z.optional(z.strictObject({
        canonicalServerUrl: z.optional(z.string().check(z.trim(), z.minLength(1))),
        webappUrl: z.optional(z.string().check(z.trim(), z.minLength(1))),
      })), {}),
    });
    expect(OldCapabilitiesSchema.parse({ pluginDataCollections: limits })).toEqual({ server: {} });
  });

  it('publishes the running release beside the server object released strict readers parse', () => {
    const payload = {
      server: { canonicalServerUrl: 'https://stack.example.test' },
      serverRelease: { version: '0.3.1', flavor: 'light' },
    };
    expect(CapabilitiesSchema.parse(payload).serverRelease).toEqual({ version: '0.3.1', flavor: 'light' });
    expect(CapabilitiesSchema.parse({}).serverRelease).toBeUndefined();
    expect(CapabilitiesSchema.safeParse({ serverRelease: { flavor: 'heavy' } }).success).toBe(false);
    // Current reads strip unknown diagnostic fields; release stays its own family.
    expect(CapabilitiesSchema.parse({ server: { version: '0.3.1' } }).server).toEqual({});

    // Released reader, pinned from tag `cli-v0.2.11` (commit 98ea8fb767, also `ui-web-v0.2.11-preview.186`):
    // `packages/protocol/src/features/payload/capabilities/serverCapabilities.ts` is a strict object of
    // exactly these keys, under a root `z.object` that drops families it does not know. The 0.3
    // `retention`/`usageAnalytics` leaves are omitted from the payload because released readers of
    // 0.3 servers are not a supported direction (one-way 0.3 upgrade); this pins only the new family.
    const ReleasedCapabilitiesSchema = z.object({
      server: z.optional(z.strictObject({
        canonicalServerUrl: z.optional(z.string().check(z.trim(), z.minLength(1))),
        webappUrl: z.optional(z.string().check(z.trim(), z.minLength(1))),
        retention: z.optional(z.unknown()),
      })),
    });
    expect(ReleasedCapabilitiesSchema.safeParse(payload)).toMatchObject({
      success: true,
      data: { server: { canonicalServerUrl: 'https://stack.example.test' } },
    });
    expect(ReleasedCapabilitiesSchema.safeParse({ server: { ...payload.server, version: '0.3.1' } }).success).toBe(false);
  });

  it('parses server identity capabilities outside the strict server capability object', () => {
    const parsed = CapabilitiesSchema.parse({
      server: {
        canonicalServerUrl: 'https://stack.example.test',
      },
      serverIdentity: {
        serverIdentityId: 'srv_identity_123',
      },
    });

    expect(parsed.server.canonicalServerUrl).toBe('https://stack.example.test');
    expect(parsed.serverIdentity.serverIdentityId).toBe('srv_identity_123');
  });

  it('parses the host Follow context capability as an additive versioned session child', () => {
    expect(CapabilitiesSchema.parse({
      session: { follow: { contextVersion: 1 } },
    }).session.follow).toEqual({ contextVersion: 1 });
    expect(CapabilitiesSchema.parse({
      session: { follow: { contextVersion: 1, extra: true } },
    }).session.follow).toEqual({ contextVersion: 1 });
  });

  it('recognizes positive Project Source metadata support and ignores malformed or absent declarations', () => {
    const follow = { contextVersion: 1 };
    const session = { follow, projectSourceId: true };
    expect(CapabilitiesSchema.parse({ session }).session).toMatchObject({ follow, projectSourceId: true });

    for (const projectSourceId of [undefined, false, 'true', {}]) {
      const parsed = CapabilitiesSchema.parse({ session: { follow, projectSourceId } }).session;
      expect(parsed.projectSourceId).toBeUndefined();
      expect(parsed.follow).toEqual(follow);
    }
  });

  it('defaults missing server identity capabilities for older servers', () => {
    const parsed = CapabilitiesSchema.parse({});

    expect(parsed.serverIdentity.serverIdentityId).toBeNull();
  });

  it('normalizes unsafe server identity capabilities to null', () => {
    const parsed = CapabilitiesSchema.parse({
      serverIdentity: {
        serverIdentityId: 'relay.example.test',
      },
    });

    expect(parsed.serverIdentity.serverIdentityId).toBeNull();
  });

  it('keeps new server identity payloads parseable for old strict server capability shapes', () => {
    const OldCapabilitiesSchema = z.object({
      server: z._default(z.optional(z.strictObject({
        canonicalServerUrl: z.optional(z.string().check(z.trim(), z.minLength(1))),
        webappUrl: z.optional(z.string().check(z.trim(), z.minLength(1))),
      })), {}),
    });

    const parsed = OldCapabilitiesSchema.parse({
      server: {
        canonicalServerUrl: 'https://stack.example.test',
      },
      serverIdentity: {
        serverIdentityId: 'srv_identity_123',
      },
    });

    expect(parsed).toEqual({
      server: {
        canonicalServerUrl: 'https://stack.example.test',
      },
    });
  });

  it('parses tunnel limits under machine capabilities without treating them as gates', () => {
    const parsed = CapabilitiesSchema.parse({
      machines: {
        tunnel: {
          directPeer: {
            allowedPorts: [3000, 5173],
          },
          serverRouted: {
            maxActiveTunnelsPerSocket: 2,
            maxFrameBytes: 1024,
            supportedEncodings: ['binary_frame_v2'],
            preferredEncoding: 'binary_frame_v2',
            maxBinaryHeaderBytes: 512,
            maxRawPayloadBytes: 2048,
            maxFramedMessageBytes: 4096,
            substreams: {
              maxConcurrentSubstreams: 8,
            },
            disabledReason: 'relay_disabled_by_server_policy',
          },
        },
      },
    });

    expect(parsed.machines.tunnel.directPeer.allowedPorts).toEqual([3000, 5173]);
    expect(parsed.machines.tunnel.serverRouted).toMatchObject({
      maxActiveTunnelsPerSocket: 2,
      maxFrameBytes: 1024,
      preferredEncoding: 'binary_frame_v2',
      maxBinaryHeaderBytes: 512,
      maxRawPayloadBytes: 2048,
      maxFramedMessageBytes: 4096,
      disabledReason: 'relay_disabled_by_server_policy',
    });
    expect(parsed.machines.tunnel.serverRouted.supportedEncodings).toEqual([
      'binary_frame_v2',
    ]);
    expect(parsed.machines.tunnel.serverRouted.substreams).toMatchObject({
      maxConcurrentSubstreams: 8,
    });
  });

  it('parses peer mediation grant signing keys from machine capabilities', () => {
    const parsed = CapabilitiesSchema.parse({
      machines: {
        peerMediation: {
          grantSigningKeys: [
            {
              keyId: 'route-grant-key-1',
              publicKey: 'AbCdEf012_-',
              expiresAt: 1_900_000_000_000,
            },
          ],
        },
      },
    });

    expect(parsed.machines.peerMediation.grantSigningKeys).toEqual([
      {
        keyId: 'route-grant-key-1',
        publicKey: 'AbCdEf012_-',
        expiresAt: 1_900_000_000_000,
      },
    ]);
  });

  it('parses live-stream relay caps and diagnostics from machine capabilities', () => {
    const parsed = CapabilitiesSchema.parse({
      machines: {
        liveStream: {
          serverRouted: {
            caps: {
              maxBitrateBps: 64_000,
              maxFramesPerSecond: 12,
              maxFrameBytes: 32_000,
              maxDurationMs: 60_000,
              maxTotalBytes: 128_000,
              maxConcurrentStreamsPerAccount: 2,
              maxConcurrentStreamsPerSocket: 1,
              maxConcurrentStreamsPerMachine: 1,
            },
            disabledReason: null,
          },
        },
      },
    });

    expect(parsed.machines.liveStream.serverRouted.caps).toMatchObject({
      maxBitrateBps: 64_000,
      maxFramesPerSecond: 12,
      maxFrameBytes: 32_000,
      maxDurationMs: 60_000,
      maxTotalBytes: 128_000,
    });
    expect(parsed.machines.liveStream.serverRouted.disabledReason).toBeNull();
  });

  it('parses pet companion and sync capabilities when provided', () => {
    const parsed = CapabilitiesSchema.parse({
      pets: {
        companion: {
          builtInPetIds: ['blink', 'milo'],
        },
        limits: {
          maxManifestBytes: 4096,
          maxCanonicalSpritesheetBytes: 5000,
          maxCanonicalPackageBytes: 6000,
          maxPreCanonicalImportBytes: 7000,
          maxImportedPetsPerAccount: 2,
          maxImportedPetBytesPerAccount: 8000,
          maxImportedPetsPerDevice: 3,
          maxImportedPetBytesPerDevice: 9000,
        },
        sync: {
          maxManifestBytes: 4096,
          maxCanonicalSpritesheetBytes: 5000,
          maxCanonicalPackageBytes: 6000,
          maxPreCanonicalImportBytes: 7000,
          maxImportedPetsPerAccount: 2,
          maxImportedPetBytesPerAccount: 8000,
          maxImportedPetsPerDevice: 3,
          maxImportedPetBytesPerDevice: 9000,
          supportedMediaTypes: ['image/webp', 'image/png'],
          encryptedCustomPetSyncPolicy: 'disabled',
        },
      },
    });

    expect(parsed.pets.companion.builtInPetIds).toEqual(['blink', 'milo']);
    expect(parsed.pets.limits).toMatchObject({
      maxManifestBytes: 4096,
      maxCanonicalSpritesheetBytes: 5000,
      maxImportedPetsPerAccount: 2,
      maxImportedPetsPerDevice: 3,
    });
    expect(parsed.pets.sync).toMatchObject({
      maxManifestBytes: 4096,
      maxCanonicalSpritesheetBytes: 5000,
      maxImportedPetsPerAccount: 2,
      supportedMediaTypes: ['image/webp', 'image/png'],
      encryptedCustomPetSyncPolicy: 'disabled',
    });
  });

  it('defaults pet companion ids and conservative custom-pet sync policy', () => {
    const parsed = CapabilitiesSchema.parse({});

    expect(parsed.pets.companion.builtInPetIds).toEqual(['blink', 'fury', 'milo', 'oli', 'titi']);
    expect(parsed.pets.sync.supportedMediaTypes).toEqual(['image/webp', 'image/png']);
    expect(parsed.pets.sync.encryptedCustomPetSyncPolicy).toBe('disabled');
    expect(parsed.pets.sync.maxCanonicalPackageBytes).toBe(parsed.pets.limits.maxCanonicalPackageBytes);
  });

  it('parses session message role capabilities while preserving session state capabilities', () => {
    const parsed = CapabilitiesSchema.parse({
      session: {
        state: {
          identity: {
            runtimeDescriptor: {
              supported: true,
              happierToProvider: { supported: true, transport: 'runtime-hook' },
            },
          },
        },
        messages: {
          role: true,
        },
      },
    });

    expect(parsed.session.messages.role).toBe(true);
    expect(parsed.session.state.identity?.runtimeDescriptor?.supported).toBe(true);
  });

  it('defaults session message role capabilities to unsupported', () => {
    const parsed = CapabilitiesSchema.parse({});

    expect(parsed.session.messages.role).toBe(false);
    expect(parsed.session.state).toEqual({});
  });

  it('parses independently advertised session protocol capabilities', () => {
    const parsed = CapabilitiesSchema.parse({
      session: {
        runtimeActivity: { protocolVersion: 2 },
        pendingInput: { protocolVersion: 1 },
        publisherAuthority: { protocolVersion: 1 },
        externalImport: { publicationFenceVersion: 3 },
      },
    });

    expect(parsed.session).toMatchObject({
      runtimeActivity: { protocolVersion: 2 },
      pendingInput: { protocolVersion: 1 },
      publisherAuthority: { protocolVersion: 1 },
      externalImport: { publicationFenceVersion: 3 },
    });
  });

  it('keeps usage analytics capability optional so newer clients remain compatible with older servers', () => {
    const parsed = CapabilitiesSchema.parse({
      server: {
        canonicalServerUrl: 'https://stack.example.test',
      },
    });

    expect(parsed.server.canonicalServerUrl).toBe('https://stack.example.test');
    expect(parsed.usageAnalytics).toBeUndefined();
  });

  it('preserves server url capabilities when provided', () => {
    const parsed = CapabilitiesSchema.parse({
      server: {
        canonicalServerUrl: 'https://stack.example.test',
        webappUrl: 'https://app.example.test',
      },
    });

    expect(parsed).toMatchObject({
      server: {
        canonicalServerUrl: 'https://stack.example.test',
        webappUrl: 'https://app.example.test',
      },
    });
  });

  it('parses server retention capabilities when provided', () => {
    const parsed = CapabilitiesSchema.parse({
      retention,
    });

    expect(parsed.retention).toMatchObject({
      policyVersion: 1,
      enabled: true,
      sessions: {
        mode: 'delete_inactive',
        inactivityDays: 30,
        requires: ['updatedAt', 'lastActiveAt'],
      },
      accountChanges: { mode: 'delete_older_than', days: 30 },
      voiceSessionLeases: { mode: 'keep_forever' },
      usageEvents: { mode: 'keep_forever' },
    });
  });

  it('keeps retention capabilities backward-compatible when usageEvents is absent', () => {
    const parsed = CapabilitiesSchema.parse({
      server: {
        retention: {
          policyVersion: 1,
          enabled: true,
          sessions: {
            mode: 'delete_inactive',
            inactivityDays: 30,
            requires: ['updatedAt', 'lastActiveAt'],
          },
          accountChanges: { mode: 'delete_older_than', days: 30 },
          voiceSessionLeases: { mode: 'keep_forever' },
          userFeedItems: { mode: 'delete_older_than', days: 90 },
          publicShareAccessLogs: { mode: 'delete_older_than', days: 30 },
          terminalAuthRequests: { mode: 'delete_older_than', days: 7 },
          accountAuthRequests: { mode: 'delete_older_than', days: 7 },
          authPairingSessions: { mode: 'delete_older_than', days: 7 },
          repeatKeys: { mode: 'delete_older_than', days: 7 },
          globalLocks: { mode: 'delete_older_than', days: 7 },
          automationRuns: { mode: 'delete_older_than', days: 30 },
          automationRunEvents: { mode: 'delete_older_than', days: 30 },
        },
      },
    });

    expect(parsed.server.retention).toMatchObject({
      policyVersion: 1,
      enabled: true,
      accountChanges: { mode: 'delete_older_than', days: 30 },
    });
    expect(parsed.server.retention?.usageEvents).toBeUndefined();
  });

  it('parses usage analytics capabilities when provided', () => {
    const parsed = CapabilitiesSchema.parse({
      usageAnalytics: {
        version: 1,
        eventsIngest: { path: '/v2/usage-events' },
        query: { path: '/v2/usage/query' },
        legacy: {
          usageReportsPath: '/v2/usage-reports',
          usageQueryPath: '/v1/usage/query',
        },
      },
    });

    expect(parsed.usageAnalytics).toMatchObject({
      version: 1,
      query: { path: '/v2/usage/query' },
    });
  });

  it('accepts additive usage analytics capabilities alongside existing server capabilities', () => {
    const parsed = CapabilitiesSchema.parse({
      server: {
        canonicalServerUrl: 'https://stack.example.test',
      },
      usageAnalytics: {
        version: 1,
        eventsIngest: { path: '/v2/usage-events' },
        query: { path: '/v2/usage/query' },
        legacy: {
          usageReportsPath: '/v2/usage-reports',
          usageQueryPath: '/v1/usage/query',
        },
      },
    });

    expect(parsed).toMatchObject({
      server: { canonicalServerUrl: 'https://stack.example.test' },
      usageAnalytics: {
        legacy: {
          usageReportsPath: '/v2/usage-reports',
        },
      },
    });
  });
});
