import { afterEach, describe, expect, it, vi } from 'vitest';
import nacl from 'tweetnacl';
import { accountSettingsParse, deriveSessionCreationTagV1 } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { SessionSpawnNewInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';

// HTTP is the system boundary. The admission predicate keeps its real behaviour; the
// wrapper only records the Account mode the start decided for it.
const { httpGet, httpPost, admissionModes } = vi.hoisted(() => ({
  httpGet: vi.fn(), httpPost: vi.fn(), admissionModes: [] as string[],
}));
vi.mock('axios', () => ({ default: { defaults: {}, get: httpGet, post: httpPost,
  interceptors: { request: { use: vi.fn() } },
} }));
vi.mock('@/session/services/sessionInputAdmissionIdentity', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/session/services/sessionInputAdmissionIdentity')>();
  return { ...actual, requiresMachineAdmissionForSessionInput: (
    input: Parameters<typeof actual.requiresMachineAdmissionForSessionInput>[0],
  ) => {
    admissionModes.push(input.mode);
    return actual.requiresMachineAdmissionForSessionInput(input);
  } };
});

afterEach(() => {
  httpGet.mockReset();
  httpPost.mockReset();
  admissionModes.length = 0;
});

const homeId = 'srv_restricted_account_mode';
const machineId = 'owner-machine';
const installationId = 'owner-installation';

describe("another person's Restricted start on this Machine", () => {
  it.each([
    { label: 'a plain Account', mode: 'plain' as const },
    { label: 'an encrypted Account', mode: 'e2ee' as const },
  ])("takes $label's mode from Home's signed binding and never reads that Account", async ({ mode }) => {
    const currentnessReads: unknown[] = [];
    httpGet.mockImplementation(async (url: string, config?: { headers?: unknown }) => {
      if (url.endsWith('/v1/account/encryption/currentness')) {
        currentnessReads.push(config?.headers);
        // What Home answers the Machine owner's credential for another person's Account.
        return { status: 403, data: { error: 'credential_scope_denied' } };
      }
      return { status: 404 };
    });
    httpPost.mockImplementation(async () => ({ status: 404 }));
    // The Machine owner's installed credential.
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'machine-owner' })).toString('base64url')}.signature`;
    const spawn = vi.fn(async () => ({ type: 'error' as const, errorCode: 'SPAWN_VALIDATION_FAILED', errorMessage: 'Fixture launch refused' }));
    const deps = createCliActionDeps({ token, credentials: { token, encryption: null }, sessionId: '', serverId: homeId,
      serverIdentityId: homeId, mode: 'plain', ctx: null, serverHttpBaseUrl: 'https://restricted-account-mode.test',
      externalActionMachineInstallationId: installationId,
      externalActionMachineRequestPrivateKey: nacl.sign.keyPair().secretKey,
      actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({}) }),
      sessionSpawnDirectTargetTransport: { machineId,
        readMachineMetadataSnapshot: () => ({ status: 'ready', metadata: {}, metadataVersion: 1 }),
        prepare: async () => ({ ok: true, directory: '/guest/project', directoryKind: 'managed', directoryCreationRequired: false, checkout: null }),
        spawnedSession: { spawn, resolveSpawnSessionByNonce: async () => ({ status: 'not_found' }) },
      },
    });
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-signed-start', binding: {
      actionId: 'session.spawn_new', authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: mode,
      accountId: 'guest', custodianAccountId: 'machine-owner', serverIdentityId: homeId, machineId, installationId,
      requestId: 'guest-restricted-start', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId },
      restrictedTarget: true,
      ...(mode === 'e2ee' ? { restrictedSessionSpawnCodec: true, restrictedSpawnBeforeActionSelection: [] } : {}),
    },
    // An encrypted Account's start arrives sealed to this installation; a plain Account's carries nothing private.
    ...(mode === 'e2ee' ? { requesterAccountContext: { kind: 'installation_sealed_v1', installationId, ciphertext: 'sealed-start' } } : {}) });
    const creationKey = `restricted-${mode}`;
    const input = SessionSpawnNewInputV2Schema.parse({ creationKey, executionTarget: { serverId: homeId, machineId },
      directory: { kind: 'managed' }, agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      connectedServices: { v: 2, bindingsByServiceId: {} }, initialInput: { text: 'Start here.' },
    });
    if (!input.creationKey) throw new Error('Missing fixture creation key');

    const settled = await deps.sessionSpawnNew!({ ...input, creationKey: input.creationKey, actionCaller: { kind: 'host' }, callerSurface: 'ui',
      sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey }),
      context: { surface: 'ui', authority: 'present_user', externalActionExecutionAuthorization: authorization,
        externalActionTarget: { kind: 'machine', machineId } },
    }).catch((error: unknown) => error);

    expect(currentnessReads, JSON.stringify(settled)).toEqual([]);
    expect(admissionModes, JSON.stringify(settled)).toEqual([mode]);
  });
});
