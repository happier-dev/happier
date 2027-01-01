import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { buildConfiguredAcpAgentSelectionV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { createHash } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { decodeBase64, encodeBase64 } from '@/api/encryption';
import {
  createPlainSessionOwnerMetadataEnvelopeV1,
  nameSessionInOwnerMetadataV1,
  sealEncryptedDataKeyEnvelopeV1,
  sealSessionOwnerMetadataEnvelopeV1,
  type SessionOwnerMetadataV1,
} from '@happier-dev/protocol';

import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { encryptStoredSessionPayload, resolveSessionEncryptionContextFromCredentials } from '@/session/transport/encryption/sessionEncryptionContext';

vi.mock('@/session/transport/http/sessionsHttp', () => ({
  fetchSessionByIdCompat: vi.fn(async () => null),
}));

vi.mock('@/api/session/external/linking/qualifiedLinkIdentityRegistry', () => ({
  resolveCurrentExternalSessionAgentIdentity: vi.fn(async () => null),
}));

import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';
import { resolveCurrentExternalSessionAgentIdentity } from '@/api/session/external/linking/qualifiedLinkIdentityRegistry';
import axios from '@/api/client/credentialAxios';

import type { Credentials } from '@/persistence';
import { createBaseSessionForAttach } from '@/agent/runtime/createBaseSessionForAttach';
import type { SessionAttachSecret } from '@/agent/runtime/sessionAttach';
import { SessionAttachPayloadSchema } from '@/agent/runtime/sessionAttachPayload';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { resolveExistingSessionAttachContext } from './resolveExistingSessionAttachContext';
import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';

function deterministicRandomBytesFactory(): (length: number) => Uint8Array {
  let counter = 1;
  return (length: number) => {
    const out = new Uint8Array(length);
    for (let i = 0; i < length; i++) {
      out[i] = counter & 0xff;
      counter++;
    }
    return out;
  };
}

describe('resolveExistingSessionAttachContext', () => {
  const originalClientEncryptionRequirement = configuration.clientEncryptionRequirement;
  let accountMode: 'e2ee' | 'plain';
  beforeEach(() => {
    accountMode = 'e2ee';
    vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      expect(url).toMatch(/\/v1\/account\/encryption\/currentness$/u);
      const data = accountMode === 'plain' ? createAccountEncryptionCurrentnessFixture() : createAccountEncryptionCurrentnessFixture({
        mode: 'e2ee',
        signingKeyFingerprint: 'signing-fingerprint',
        contentKeyFingerprint: 'content-fingerprint',
        recipientEnvelopeReadiness: { status: 'available' },
      });
      return { status: 200, data };
    });
  });
  afterEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
    vi.mocked(resolveCurrentExternalSessionAgentIdentity).mockResolvedValue(null);
    Object.assign(configuration, { clientEncryptionRequirement: originalClientEncryptionRequirement });
  });

  it('rejects a plaintext session before attaching when this client requires E2EE', async () => {
    vi.mocked(fetchSessionByIdCompat).mockResolvedValueOnce(
      createSessionRecordFixture({
        id: 'sess_plain_blocked',
        encryptionMode: 'plain',
        metadata: JSON.stringify({ path: '/must-not-attach' }),
        dataEncryptionKey: null,
      }),
    );
    Object.assign(configuration, { clientEncryptionRequirement: 'require_e2ee' });
    await expect(resolveExistingSessionAttachContext({
      token: 't',
      sessionId: 'sess_plain_blocked',
      credentials: null,
    })).resolves.toEqual({ ok: false, reason: 'clientE2eeRequired' });
  });

  it('refuses a plain detail that conflicts with the sealed Session owner record', async () => {
    const sessionId = 'sess_owner_binding';
    const machineKey = new Uint8Array(32).fill(11);
    const credentials: Credentials = { token: 't', encryption: {
      type: 'dataKey', machineKey, publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey,
    } };
    const ownerMetadata = sealSessionOwnerMetadataEnvelopeV1({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      material: { type: 'dataKey', machineKey },
      ownerMetadata: { v: 1, workspace: { path: '/tmp/owner' },
        ...nameSessionInOwnerMetadataV1(sessionId, new Uint8Array(32).fill(4)) },
      randomBytes: deterministicRandomBytesFactory(),
    });
    vi.mocked(fetchSessionByIdCompat).mockResolvedValueOnce(createSessionRecordFixture({
      id: sessionId, encryptionMode: 'plain', metadataLayoutVersion: 1, dataEncryptionKey: null, share: null,
      metadata: JSON.stringify({ v: 1, agentPresentation: { agentId: 'codex' } }), ownerMetadata,
    }));

    await expect(resolveExistingSessionAttachContext({ token: 't', sessionId, credentials }))
      .resolves.toMatchObject({ ok: false, modeRefusal: { code: 'account_mode_downgrade_unverified' } });
    expect(vi.mocked(fetchSessionByIdCompat)).toHaveBeenCalledTimes(1);
  });

  it('returns a missing-session-id failure (and does not fetch) when sessionId is blank', async () => {
    const credentials: Credentials = {
      token: 't',
      encryption: { type: 'dataKey', publicKey: new Uint8Array(32).fill(1), machineKey: new Uint8Array(32).fill(2) },
    };

    const out = await resolveExistingSessionAttachContext({ token: 't', sessionId: '   ', credentials });
    expect(out).toEqual({ ok: false, reason: 'missingSessionId' });
    expect(vi.mocked(fetchSessionByIdCompat)).not.toHaveBeenCalled();
  });

  it('returns a v2 plain attach payload and vendorResumeId for plaintext sessions', async () => {
    vi.mocked(fetchSessionByIdCompat).mockResolvedValueOnce(
      createSessionRecordFixture({
        id: 'sess_plain',
        seq: 42,
        pendingExecutionRunIds: ['run-offline', 'run-offline'],
        metadataVersion: 7,
        agentStateVersion: 3,
        encryptionMode: 'plain',
        metadata: JSON.stringify({ flavor: 'codex', path: '/tmp', codexSessionId: 'vendor-plain-1' }),
        agentState: JSON.stringify({ controlledByUser: true }),
        dataEncryptionKey: null,
      }),
    );

    const out = await resolveExistingSessionAttachContext({ token: 't', sessionId: 'sess_plain', credentials: null });
    expect(out).toMatchObject({
      ok: true,
      attachPayload: {
        v: 2,
        encryptionMode: 'plain',
        lastObservedMessageSeq: 42,
        snapshot: {
          metadata: { flavor: 'codex', path: '/tmp', codexSessionId: 'vendor-plain-1' },
          metadataVersion: 7,
          agentState: { controlledByUser: true },
          agentStateVersion: 3,
          pendingExecutionRunIds: ['run-offline'],
        },
      },
      vendorResumeId: 'vendor-plain-1',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
    });
    expect(vi.mocked(fetchSessionByIdCompat)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(fetchSessionByIdCompat)).toHaveBeenCalledWith({
      token: 't',
      sessionId: 'sess_plain',
      reason: 'manual-recovery',
    });
  });

  it('hands the runner how deep in delegated work its Session was started', async () => {
    vi.mocked(fetchSessionByIdCompat).mockResolvedValueOnce(createSessionRecordFixture({
      id: 'sess_member', encryptionMode: 'plain', metadata: JSON.stringify({ flavor: 'codex', path: '/tmp' }),
      dataEncryptionKey: null, workDepth: 2,
    }));
    const out = await resolveExistingSessionAttachContext({ token: 't', sessionId: 'sess_member', credentials: null });
    if (!out.ok || out.attachPayload.encryptionMode !== 'plain') throw new Error('The plain Session did not attach');
    const attach = SessionAttachPayloadSchema.parse(JSON.parse(JSON.stringify(out.attachPayload)));
    if (attach.v !== 2 || attach.encryptionMode !== 'plain') throw new Error('The attach handoff did not survive its file');
    const session = await createBaseSessionForAttach({
      existingSessionId: 'sess_member', metadata: createTestMetadata({ flavor: 'codex' }), state: { controlledByUser: false },
      sessionAttachSecret: attach as SessionAttachSecret,
    });
    expect(session.workDepth).toBe(2);
  });

  it('hands the runner where the conversation of its Session is kept', async () => {
    vi.mocked(fetchSessionByIdCompat).mockResolvedValueOnce({ ...createSessionRecordFixture({
      id: 'sess_outside', encryptionMode: 'plain', metadata: JSON.stringify({ flavor: 'codex', path: '/tmp' }),
      dataEncryptionKey: null,
    }), currentStorageState: 'machine_only' });
    const out = await resolveExistingSessionAttachContext({ token: 't', sessionId: 'sess_outside', credentials: null });
    if (!out.ok || out.attachPayload.encryptionMode !== 'plain') throw new Error('The plain Session did not attach');
    const attach = SessionAttachPayloadSchema.parse(JSON.parse(JSON.stringify(out.attachPayload)));
    if (attach.v !== 2 || attach.encryptionMode !== 'plain') throw new Error('The attach handoff did not survive its file');
    const session = await createBaseSessionForAttach({
      existingSessionId: 'sess_outside', metadata: createTestMetadata({ flavor: 'codex' }), state: { controlledByUser: false },
      sessionAttachSecret: attach as SessionAttachSecret,
    });
    expect(session.currentStorageState).toBe('machine_only');
  });

  it('does not project a nested customAcp flavor placeholder as a configured backend target', async () => {
    vi.mocked(fetchSessionByIdCompat).mockResolvedValueOnce(
      createSessionRecordFixture({
        id: 'sess_nested_custom_acp',
        encryptionMode: 'plain',
        metadata: JSON.stringify({ flavor: 'acp:customAcp', path: '/tmp' }),
        dataEncryptionKey: null,
      }),
    );

    const out = await resolveExistingSessionAttachContext({
      token: 't',
      sessionId: 'sess_nested_custom_acp',
      credentials: null,
    });

    expect(out).toMatchObject({
      ok: true,
      backendTarget: null,
    });
  });

  it('uses token-only credentials for a plaintext session attach without requiring account encryption material', async () => {
    accountMode = 'plain';
    const ownerMetadata: SessionOwnerMetadataV1 = {
      v: 1,
      workspace: { path: '/tmp/plain-token-only' },
      runtime: { hostPid: 1234, hostProcessStartTimeMs: 5678 },
      nativeSession: { codexSessionId: 'vendor-plain-token-only' },
    };
    const ownerMetadataEnvelope =
      createPlainSessionOwnerMetadataEnvelopeV1(ownerMetadata);
    vi.mocked(fetchSessionByIdCompat).mockResolvedValueOnce(
      createSessionRecordFixture({
        id: 'sess_plain_token_only',
        encryptionMode: 'plain',
        metadataLayoutVersion: 1,
        metadata: JSON.stringify({
          v: 1,
          agentPresentation: { agentId: 'codex' },
        }),
        ownerMetadata: ownerMetadataEnvelope,
        agentState: null,
        dataEncryptionKey: null,
      }),
    );

    await expect(resolveExistingSessionAttachContext({
      token: 'plain-token',
      sessionId: 'sess_plain_token_only',
      credentials: { token: 'plain-token', encryption: null },
    })).resolves.toMatchObject({
      ok: true,
      metadata: { path: '/tmp/plain-token-only', hostPid: 1234, hostProcessStartTimeMs: 5678 },
      attachPayload: {
        encryptionMode: 'plain',
        snapshot: {
          metadataLayoutVersion: 1,
          ownerMetadata,
          ownerMetadataEnvelope,
        },
      },
      vendorResumeId: 'vendor-plain-token-only',
    });
  });

  it('reports missing encryption material for a retained e2ee session with token-only credentials', async () => {
    vi.mocked(fetchSessionByIdCompat).mockResolvedValueOnce(
      createSessionRecordFixture({
        id: 'sess_e2ee_token_only',
        encryptionMode: 'e2ee',
        metadata: 'retained-ciphertext',
        dataEncryptionKey: null,
      }),
    );

    await expect(resolveExistingSessionAttachContext({
      token: 'plain-token',
      sessionId: 'sess_e2ee_token_only',
      credentials: { token: 'plain-token', encryption: null },
    })).resolves.toEqual({
      ok: false,
      reason: 'missingCredentials',
    });
  });

  it.each([
    ['missing', null],
    ['malformed', 'not-an-account-owner-envelope'],
  ] as const)(
    'fails closed when split-layout owner metadata is %s before deriving resume authority',
    async (_caseName, ownerMetadata) => {
      const credentials: Credentials = {
        token: 't',
        encryption: {
          type: 'dataKey',
          publicKey: new Uint8Array(32).fill(1),
          machineKey: new Uint8Array(32).fill(2),
        },
      };
      vi.mocked(fetchSessionByIdCompat).mockResolvedValueOnce(
        createSessionRecordFixture({
          id: 'sess_split_invalid_owner',
          encryptionMode: 'plain',
          metadataLayoutVersion: 1,
          metadata: JSON.stringify({
            v: 1,
            summary: { text: 'Recipient-safe title', updatedAt: 10 },
          }),
          ownerMetadata,
          agentState: JSON.stringify({}),
          dataEncryptionKey: null,
        } as any),
      );

      const out = await resolveExistingSessionAttachContext({
        token: 't',
        sessionId: 'sess_split_invalid_owner',
        credentials,
      });

      expect(out).toEqual({ ok: false, reason: 'invalidOwnerMetadata' });
    },
  );

  it('limits concurrent session-detail reads during existing-session reattach bursts', async () => {
    let active = 0;
    let maxActive = 0;
    vi.mocked(fetchSessionByIdCompat).mockImplementation(async ({ sessionId }) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      active -= 1;
      return createSessionRecordFixture({
        id: sessionId,
        encryptionMode: 'plain',
        metadata: JSON.stringify({ flavor: 'codex', path: '/tmp' }),
        dataEncryptionKey: null,
      });
    });

    const results = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        resolveExistingSessionAttachContext({
          token: 't',
          sessionId: `sess_${index}`,
          credentials: null,
        }),
      ),
    );

    expect(results.every((result) => result.ok)).toBe(true);
    expect(maxActive).toBeLessThanOrEqual(4);
  });

  it.each([
    {
      name: 'missing current Agent identity',
      qualifiedIdentity: {
        v: 1,
        agent: {
          pluginId: 'happier.agent.antigravity',
          localId: 'antigravity',
        },
        source: {
          kind: 'antigravityCliPrint',
          contractVersion: 1,
        },
      },
      currentAgent: null,
    },
    {
      name: 'missing qualified identity',
      qualifiedIdentity: undefined,
      currentAgent: {
        identity: {
          pluginId: 'happier.agent.antigravity',
          localId: 'antigravity',
        },
        sourceKinds: ['antigravityCliPrint'],
      },
    },
    {
      name: 'replaced current source contract',
      qualifiedIdentity: {
        v: 1,
        agent: {
          pluginId: 'happier.agent.antigravity',
          localId: 'antigravity',
        },
        source: {
          kind: 'antigravityCliPrint',
          contractVersion: 1,
        },
      },
      currentAgent: {
        identity: {
          pluginId: 'happier.agent.antigravity',
          localId: 'antigravity',
        },
        sourceKinds: ['someOtherSource'],
      },
    },
    {
      name: 'replaced current Agent identity',
      qualifiedIdentity: {
        v: 1,
        agent: {
          pluginId: 'happier.agent.antigravity',
          localId: 'antigravity',
        },
        source: {
          kind: 'antigravityCliPrint',
          contractVersion: 1,
        },
      },
      currentAgent: {
        identity: {
          pluginId: 'replacement.agent.antigravity',
          localId: 'antigravity',
        },
        sourceKinds: ['antigravityCliPrint'],
      },
    },
    {
      name: 'malformed qualified identity',
      qualifiedIdentity: {
        v: 1,
        agent: {
          pluginId: 'happier.agent.antigravity',
        },
        source: {
          kind: 'antigravityCliPrint',
          contractVersion: 1,
        },
      },
      currentAgent: {
        identity: {
          pluginId: 'happier.agent.antigravity',
          localId: 'antigravity',
        },
        sourceKinds: ['antigravityCliPrint'],
      },
    },
  ])('fails attach admission for a linked session with $name', async ({ qualifiedIdentity, currentAgent }) => {
    vi.mocked(resolveCurrentExternalSessionAgentIdentity).mockResolvedValueOnce(currentAgent);
    vi.mocked(fetchSessionByIdCompat).mockResolvedValueOnce(
      createSessionRecordFixture({
        id: 'sess_linked_antigravity_invalid',
        encryptionMode: 'plain',
        metadata: JSON.stringify({
          externalSessionV1: {
            v: 1,
            agentId: 'antigravity',
            machineId: 'machine-1',
            remoteSessionId: 'conversation-1',
            source: {
              kind: 'antigravityCliPrint',
              brainDir: '/tmp/antigravity-brain',
            },
            ...(qualifiedIdentity ? { qualifiedIdentity } : {}),
          },
          antigravitySessionId: 'conversation-1',
        }),
        dataEncryptionKey: null,
      }),
    );

    const out = await resolveExistingSessionAttachContext({
      token: 't',
      sessionId: 'sess_linked_antigravity_invalid',
      credentials: null,
    });

    expect(out).toEqual({ ok: false, reason: 'linkedResumeIdentityUnavailable' });
  });

  it('admits an exact-current qualified linked identity and derives its vendor resume id', async () => {
    vi.mocked(resolveCurrentExternalSessionAgentIdentity).mockResolvedValueOnce({
      identity: {
        pluginId: 'happier.agent.antigravity',
        localId: 'antigravity',
      },
      sourceKinds: ['antigravityCliPrint'],
    });
    vi.mocked(fetchSessionByIdCompat).mockResolvedValueOnce(
      createSessionRecordFixture({
        id: 'sess_linked_antigravity_current',
        encryptionMode: 'plain',
        metadata: JSON.stringify({
          externalSessionV1: {
            v: 1,
            agentId: 'antigravity',
            machineId: 'machine-1',
            remoteSessionId: 'conversation-1',
            source: {
              kind: 'antigravityCliPrint',
              brainDir: '/tmp/antigravity-brain',
            },
            qualifiedIdentity: {
              v: 1,
              agent: {
                pluginId: 'happier.agent.antigravity',
                localId: 'antigravity',
              },
              source: {
                kind: 'antigravityCliPrint',
                contractVersion: 1,
              },
            },
          },
          antigravitySessionId: 'conversation-1',
        }),
        dataEncryptionKey: null,
      }),
    );

    const out = await resolveExistingSessionAttachContext({
      token: 't',
      sessionId: 'sess_linked_antigravity_current',
      credentials: null,
    });

    expect(out).toMatchObject({
      ok: true,
      attachPayload: {
        v: 2,
        encryptionMode: 'plain',
        lastObservedMessageSeq: 0,
        snapshot: {
          metadata: {
            externalSessionV1: {
              v: 1,
              agentId: 'antigravity',
              machineId: 'machine-1',
              remoteSessionId: 'conversation-1',
              source: {
                kind: 'antigravityCliPrint',
                brainDir: '/tmp/antigravity-brain',
              },
              qualifiedIdentity: {
                v: 1,
                agent: {
                  pluginId: 'happier.agent.antigravity',
                  localId: 'antigravity',
                },
                source: {
                  kind: 'antigravityCliPrint',
                  contractVersion: 1,
                },
              },
            },
            antigravitySessionId: 'conversation-1',
          },
          metadataVersion: 1,
          agentState: null,
          agentStateVersion: 0,
        },
      },
      vendorResumeId: 'conversation-1',
      linkedVendorResumeId: 'conversation-1',
      backendTarget: { kind: 'builtInAgent', agentId: 'antigravity' },
    });
  });

  it('preserves released directSessionV1 resume without current qualified identity resolution', async () => {
    vi.mocked(fetchSessionByIdCompat).mockResolvedValueOnce(
      createSessionRecordFixture({
        id: 'sess_released_direct_antigravity',
        encryptionMode: 'plain',
        metadata: JSON.stringify({
          directSessionV1: {
            v: 1,
            providerId: 'antigravity',
            machineId: 'machine-1',
            remoteSessionId: 'conversation-1',
            source: {
              kind: 'antigravityCliPrint',
              brainDir: '/tmp/antigravity-brain',
            },
          },
          antigravitySessionId: 'conversation-1',
        }),
        dataEncryptionKey: null,
      }),
    );

    const out = await resolveExistingSessionAttachContext({
      token: 't',
      sessionId: 'sess_released_direct_antigravity',
      credentials: null,
    });

    expect(out).toMatchObject({
      ok: true,
      vendorResumeId: 'conversation-1',
      linkedVendorResumeId: 'conversation-1',
      backendTarget: { kind: 'builtInAgent', agentId: 'antigravity' },
    });
    expect(vi.mocked(resolveCurrentExternalSessionAgentIdentity)).not.toHaveBeenCalled();
  });

  it('rejects released directSessionV1 when its remote session id does not match resume state', async () => {
    vi.mocked(fetchSessionByIdCompat).mockResolvedValueOnce(
      createSessionRecordFixture({
        id: 'sess_released_direct_antigravity_mismatch',
        encryptionMode: 'plain',
        metadata: JSON.stringify({
          directSessionV1: {
            v: 1,
            providerId: 'antigravity',
            machineId: 'machine-1',
            remoteSessionId: 'conversation-2',
            source: {
              kind: 'antigravityCliPrint',
              brainDir: '/tmp/antigravity-brain',
            },
          },
          antigravitySessionId: 'conversation-1',
        }),
        dataEncryptionKey: null,
      }),
    );

    await expect(resolveExistingSessionAttachContext({
      token: 't',
      sessionId: 'sess_released_direct_antigravity_mismatch',
      credentials: null,
    })).resolves.toEqual({
      ok: false,
      reason: 'linkedResumeIdentityUnavailable',
    });
    expect(vi.mocked(resolveCurrentExternalSessionAgentIdentity)).not.toHaveBeenCalled();
  });

  it('fails malformed released directSessionV1 attach metadata closed', async () => {
    vi.mocked(fetchSessionByIdCompat).mockResolvedValueOnce(
      createSessionRecordFixture({
        id: 'sess_malformed_released_direct_antigravity',
        encryptionMode: 'plain',
        metadata: JSON.stringify({
          directSessionV1: {
            v: 1,
            providerId: 'antigravity',
          },
          antigravitySessionId: 'conversation-1',
        }),
        dataEncryptionKey: null,
      }),
    );

    await expect(resolveExistingSessionAttachContext({
      token: 't',
      sessionId: 'sess_malformed_released_direct_antigravity',
      credentials: null,
    })).resolves.toEqual({
      ok: false,
      reason: 'linkedResumeIdentityUnavailable',
    });
  });

  it('returns the configured ACP backend target from stored session metadata', async () => {
    vi.mocked(fetchSessionByIdCompat).mockResolvedValueOnce(
      createSessionRecordFixture({
        id: 'sess_acp',
        encryptionMode: 'plain',
        metadata: JSON.stringify({
          flavor: 'acp:review-bot',
          path: '/tmp',
          acpConfiguredBackendV1: {
            v: 1,
            updatedAt: 1,
            backendId: 'review-bot',
            title: 'Review Bot',
          },
        }),
        dataEncryptionKey: null,
      }),
    );

    const out = await resolveExistingSessionAttachContext({
      token: 't',
      sessionId: 'sess_acp',
      credentials: null,
    });

    expect(out).toMatchObject({
      ok: true,
      attachPayload: {
        v: 2,
        encryptionMode: 'plain',
        lastObservedMessageSeq: 0,
        snapshot: {
          metadata: {
            flavor: 'acp:review-bot',
            path: '/tmp',
            acpConfiguredBackendV1: {
              v: 1,
              updatedAt: 1,
              backendId: 'review-bot',
              title: 'Review Bot',
            },
          },
          metadataVersion: 1,
          agentState: null,
          agentStateVersion: 0,
        },
      },
      vendorResumeId: null,
      backendTarget: { kind: 'configuredAcpBackend', backendId: 'review-bot' },
    });
  });

  it('opens the conversation of a 0.2 Antigravity Session', async () => {
    accountMode = 'plain';
    const sessionId = 'released-antigravity-session';
    vi.mocked(fetchSessionByIdCompat).mockResolvedValueOnce(createSessionRecordFixture({
      id: sessionId, encryptionMode: 'plain', dataEncryptionKey: null,
      metadata: JSON.stringify({ path: '/tmp', flavor: 'agy', agySessionId: 'released-conversation' }),
    }));
    await expect(resolveExistingSessionAttachContext({ token: 't', sessionId, credentials: { token: 't', encryption: null } }))
      .resolves.toMatchObject({ ok: true, vendorResumeId: 'released-conversation' });
  });

  describe('configured ACP native resume', () => {
    const released = {
      flavor: 'acp:review-bot',
      path: '/tmp',
      acpConfiguredBackendV1: { v: 1 as const, updatedAt: 1, backendId: 'review-bot', title: 'Review Bot' },
      customAcpSessionId: 'released-native-conversation',
    };
    const { customAcpSessionId: _releasedId, ...withoutReleasedId } = released;
    const currentDescriptor = buildConfiguredAcpAgentSelectionV1('review-bot').runtimeDescriptorV1;
    const current = {
      ...withoutReleasedId,
      flavor: currentDescriptor.agentId,
      runtimeDescriptorV1: currentDescriptor,
      nativeResumeIdentityV1: { v: 1, vendorResumeId: 'current-native-conversation' },
    };

    function stageAttach(metadata: object, layout?: 'owner') {
      accountMode = 'plain';
      const sessionId = 'configured-acp-session';
      const ownerMetadata = layout === 'owner' ? {
        v: 1 as const,
        workspace: { path: released.path, flavor: released.flavor },
        nativeSession: { nativeResumeIdentityV1: { v: 1 as const, vendorResumeId: released.customAcpSessionId } },
        runtime: { acpConfiguredBackendV1: released.acpConfiguredBackendV1 },
      } : undefined;
      const response = createSessionRecordFixture({
        id: sessionId,
        encryptionMode: 'plain',
        dataEncryptionKey: null,
        metadata: JSON.stringify(ownerMetadata ? { v: 1 } : metadata),
        ...(ownerMetadata ? { metadataLayoutVersion: 1, ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(ownerMetadata) } : {}),
      });
      return () => {
        vi.mocked(fetchSessionByIdCompat).mockResolvedValueOnce(response);
        return resolveExistingSessionAttachContext({ token: 't', sessionId, credentials: { token: 't', encryption: null } });
      };
    }

    it.each([undefined, 'owner'] as const)('opens the same released conversation twice (layout: %s)', async (layout) => {
      const open = stageAttach(released, layout);
      const first = await open();
      expect(first).toMatchObject({
        ok: true,
        backendTarget: { kind: 'configuredAcpBackend', backendId: 'review-bot' },
        vendorResumeId: released.customAcpSessionId,
      });
      expect(await open()).toEqual(first);
    });

    it.each([
      ['missing', { ...released, acpConfiguredBackendV1: undefined }, 'configuredAcpResumeDefinitionMissing'],
      ['conflicting', { ...released, flavor: 'acp:different-bot' }, 'configuredAcpResumeDefinitionConflict'],
    ] as const)('refuses a released conversation with %s definition metadata', async (_label, metadata, reason) => {
      await expect(stageAttach(metadata)()).resolves.toEqual({ ok: false, reason });
    });

    it('opens a 0.2.29 Goose Session with its original native id and the ACP Registry target', async () => {
      const open = stageAttach({
        path: '/work',
        host: 'machine',
        flavor: 'goose',
        acpTransportV1: { v: 1, provider: 'goose' },
        gooseSessionId: '20261229_7',
      });
      const first = await open();
      expect(first).toMatchObject({
        ok: true,
        backendTarget: { kind: 'configuredAcpBackend', backendId: 'registry-f6f3c5c8f04a-goose' },
        vendorResumeId: '20261229_7',
      });
      expect(await open()).toEqual(first);
    });

    it('keeps the descriptor and native id written by 0.3', async () => {
      await expect(stageAttach(current)()).resolves.toMatchObject({
        ok: true,
        metadata: current,
        vendorResumeId: current.nativeResumeIdentityV1.vendorResumeId,
      });
    });

    it('does not recover a 0.3 native id without exact runtime attribution', async () => {
      await expect(stageAttach({ ...current, runtimeDescriptorV1: undefined })()).resolves.toMatchObject({
        ok: true, vendorResumeId: null,
      });
    });
  });

  it('returns a v2 e2ee attach payload with an opened DEK and vendorResumeId for encrypted sessions', async () => {
    const seed = new Uint8Array(32).fill(11);
    const compatSecretKey = createHash('sha512').update(seed).digest().subarray(0, 32);
    const recipientPublicKey = tweetnacl.box.keyPair.fromSecretKey(compatSecretKey).publicKey;
    const dataKey = new Uint8Array(32).fill(4);

    const envelope = sealEncryptedDataKeyEnvelopeV1({
      purpose: 'session',
      suite: 'legacy',
      dataKey,
      recipientPublicKey,
      randomBytes: deterministicRandomBytesFactory(),
    });
    const encryptedEnvelopeBase64 = encodeBase64(envelope, 'base64');

    const credentials: Credentials = {
      token: 't',
      encryption: {
        type: 'dataKey',
        publicKey: new Uint8Array(32).fill(8),
        machineKey: seed,
      },
    };

    const ctx = resolveSessionEncryptionContextFromCredentials(credentials, { dataEncryptionKey: encryptedEnvelopeBase64 });
    if (!ctx) throw new Error('Expected the fixture Session envelope to open');
    const metadataCiphertext = encryptStoredSessionPayload({
      mode: 'e2ee',
      ctx,
      payload: {
        v: 1,
        agentPresentation: { agentId: 'codex' },
      },
    });
    const ownerMetadata: SessionOwnerMetadataV1 = {
      v: 1,
      workspace: { path: '/tmp/e2ee' },
      runtime: { hostPid: 2345, hostProcessStartTimeMs: 6789 },
      nativeSession: { codexSessionId: 'vendor-e2ee-1' },
    };
    const ownerMetadataEnvelope = sealSessionOwnerMetadataEnvelopeV1({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      material: {
        type: 'dataKey',
        machineKey: seed,
      },
      ownerMetadata,
      randomBytes: deterministicRandomBytesFactory(),
    });

    vi.mocked(fetchSessionByIdCompat).mockResolvedValueOnce(
      createSessionRecordFixture({
        id: 'sess_e2ee',
        seq: 77,
        encryptionMode: 'e2ee',
        metadataLayoutVersion: 1,
        metadata: metadataCiphertext,
        ownerMetadata: ownerMetadataEnvelope,
        dataEncryptionKey: encryptedEnvelopeBase64,
      }),
    );

    const out = await resolveExistingSessionAttachContext({ token: 't', sessionId: 'sess_e2ee', credentials });
    expect(out).toMatchObject({ ok: true, metadata: { path: '/tmp/e2ee', hostPid: 2345, hostProcessStartTimeMs: 6789 } });

    if (!out || !('ok' in out) || out.ok !== true) {
      throw new Error('Expected successful attach context');
    }

    expect(out.attachPayload.v).toBe(2);
    expect(out.attachPayload.encryptionMode).toBe('e2ee');
    expect(out.attachPayload.lastObservedMessageSeq).toBe(77);
    expect(out.attachPayload.snapshot).toEqual({
      metadataLayoutVersion: 1,
      metadata: {
        v: 1,
        agentPresentation: { agentId: 'codex' },
      },
      ownerMetadata,
      ownerMetadataEnvelope,
      metadataVersion: 1,
      agentState: null,
      agentStateVersion: 0,
    });
    expect(out.vendorResumeId).toBe('vendor-e2ee-1');
    expect(out.backendTarget).toEqual({ kind: 'builtInAgent', agentId: 'codex' });

    if (out.attachPayload.encryptionMode !== 'e2ee') {
      throw new Error('Expected e2ee attach payload');
    }

    const opened = decodeBase64(out.attachPayload.encryptionKeyBase64, 'base64');
    expect(Array.from(opened)).toEqual(Array.from(dataKey));
    expect(out.attachPayload.encryptionVariant).toBe('dataKey');
    expect(vi.mocked(fetchSessionByIdCompat)).toHaveBeenCalledTimes(1);

    vi.mocked(fetchSessionByIdCompat).mockResolvedValueOnce(createSessionRecordFixture({
      id: 'sess_e2ee',
      encryptionMode: 'plain',
      dataEncryptionKey: null,
      metadata: JSON.stringify({ path: '/tmp/e2ee', codexSessionId: 'vendor-e2ee-1' }),
    }));
    await expect(resolveExistingSessionAttachContext({
      token: 't',
      sessionId: 'sess_e2ee',
      credentials,
      admittedE2ee: out.attachPayload.encryptionMode === 'e2ee',
    })).resolves.toMatchObject({
      ok: false,
      modeRefusal: { code: 'account_mode_downgrade_unverified' },
    });
  });

  it('returns a missing-credentials failure when an encrypted session needs a DEK but credentials are unavailable', async () => {
    vi.mocked(fetchSessionByIdCompat).mockResolvedValueOnce(
      createSessionRecordFixture({
        id: 'sess_e2ee',
        encryptionMode: 'e2ee',
        metadata: 'ciphertext',
        dataEncryptionKey: 'encrypted-dek',
      }),
    );

    const out = await resolveExistingSessionAttachContext({
      token: 't',
      sessionId: 'sess_e2ee',
      credentials: null,
    });

    expect(out).toEqual({ ok: false, reason: 'missingCredentials' });
  });

  it('returns a fetch-failed reason when session lookup throws', async () => {
    const failure = Object.assign(new Error('private response detail'), {
      code: 'session_detail_invalid_response',
    });
    vi.mocked(fetchSessionByIdCompat).mockRejectedValueOnce(failure);
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    const credentials: Credentials = {
      token: 't',
      encryption: { type: 'dataKey', publicKey: new Uint8Array(32).fill(1), machineKey: new Uint8Array(32).fill(2) },
    };

    const out = await resolveExistingSessionAttachContext({ token: 't', sessionId: 'sess_throw', credentials });

    expect(out).toMatchObject({
      ok: false,
      reason: 'fetchFailed',
      diagnostic: {
        errorClass: 'Error',
        errorCode: 'session_detail_invalid_response',
        httpStatus: null,
      },
    });
    expect(warn).toHaveBeenCalledWith('[DAEMON RUN] Existing Session attach read failed', expect.objectContaining({
      sessionId: 'sess_throw',
      errorClass: 'Error',
      errorCode: 'session_detail_invalid_response',
      httpStatus: null,
    }));
    expect(JSON.stringify(warn.mock.calls)).not.toContain('private response detail');
  });

});
