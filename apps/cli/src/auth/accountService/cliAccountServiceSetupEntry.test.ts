import { createDirectoryEnrollmentFixture } from '@/testkit/auth/directoryEnrollment';
import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createHomeCredentialDestinationDigestV1,
  encodeBase64,
  type AccountDirectoryHomeEntryV1,
} from '@happier-dev/protocol';
import {
  ACCOUNT_DIRECTORY_MAX_HOME_LOGIN_CREDENTIAL_PLAINTEXT_BYTES,
  getHomeLoginAdmissionId,
  type HomeLoginAssertionV1,
} from '@happier-dev/protocol/auth/accountDirectory';
import {
  ACCOUNT_RECOVERY_HISTORY_PATH_V1,
  computeAccountRecoveryHistoryDigestV1,
  createAccountRecoveryRotationPossessionSigningInputV1,
} from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountSignIns';
import { sealAccountRecoveryHistoryV1 } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { sealHomeEnrollmentTokenOther } from '@happier-dev/protocol/crypto/homeEnrollmentTokenOther';
import { readHomeEnrollmentTokenRecipient } from '@happier-dev/protocol/crypto/homeEnrollmentTokenRecipient';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { sealPrivateLabelV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { deriveAccountXWingDraft11PublicKey, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import { configuration, reloadConfiguration } from '@/configuration';
import { readSettings, readStoredCredentialCustodyForServerId, readStoredCredentials, updateSettings, writeCredentialsTokenOnly, type StoredCredentials } from '@/persistence';
import { captureConsoleText } from '@/testkit/logger/captureOutput';
import { setStdioTtyForTest } from '@/testkit/process/stdio';
import {
  addServerProfile,
  adoptServerProfileHomeConnectionDescriptor,
  listServerProfiles,
} from '@/server/serverProfiles';
import {
  createCliAccountServiceSessionOwner,
  resolveCliAccountServiceSessionRecordPath,
  type CliAccountServiceSelection,
} from './cliAccountServiceSession';
import type { CliAuthEntryFetchResult, fetchCliHomeAuthEntry } from './cliAuthEntryClient';
import type {
  CliAccountServiceHomeEntryInput,
  CliAccountServiceHomeEntryPorts,
} from './cliAccountServiceHomeEntry';
import { runCliAccountServiceSetupEntry } from './cliAccountServiceSetupEntry';

const fetchServerFeaturesSnapshotMock = vi.hoisted(() => vi.fn());
const fetchCliHomeAuthEntryMock = vi.hoisted(() => vi.fn(
  async (_input: Parameters<typeof fetchCliHomeAuthEntry>[0]): Promise<CliAuthEntryFetchResult> => ({
    kind: 'unsupported',
  }),
));
const acquireTerminalAuthEnrollmentRuntimeMock = vi.hoisted(() => vi.fn());
const authAndSetupMachineIfNeededMock = vi.hoisted(() => vi.fn(async (_opts?: unknown) => {}));
const registerMachineWithAuthenticatedHomeRuntimeMock = vi.hoisted(() => vi.fn(async (_opts?: unknown) => ({
  machineId: 'machine-account-service',
})));
const closeHomeTransportMock = vi.hoisted(() => vi.fn(async () => {}));
const promptMultipleChoiceMock = vi.hoisted(() => vi.fn(async (
  _message: string,
  _choices: unknown,
  _options: unknown,
) => 'key:login:keyed'));
const authenticateCliAccountServiceMock = vi.hoisted(() => vi.fn(
  async (_input: unknown, _deps?: unknown): Promise<unknown> => ({ kind: 'failed' }),
));
const authenticateCliAccountServiceActual = vi.hoisted(() => ({
  fn: undefined as undefined | typeof import('./cliAccountServiceAuth')['authenticateCliAccountService'],
}));
const runCliAccountServiceHomeEntryActual = vi.hoisted(() => ({
  fn: undefined as undefined | typeof import('./cliAccountServiceHomeEntry')['runCliAccountServiceHomeEntry'],
}));
const runCliAccountServiceHomeEntryMock = vi.hoisted(() => vi.fn(
  (input: CliAccountServiceHomeEntryInput, ports: CliAccountServiceHomeEntryPorts) =>
    runCliAccountServiceHomeEntryActual.fn!(input, ports),
));
const writeCredentialsTokenOnlyForServerIdMock = vi.hoisted(() => vi.fn(
  async (_serverId: string, _credentials: StoredCredentials) => {},
));
const settingsReadFault = vi.hoisted(() => ({
  failReads: false,
  failAfterNextActiveServerChange: false,
  afterNextActiveServerChange: null as (() => void) | null,
}));

vi.mock('@/features/serverFeaturesClient', async importOriginal => ({
  ...await importOriginal<typeof import('@/features/serverFeaturesClient')>(),
  fetchServerFeaturesSnapshot: (...args: unknown[]) => fetchServerFeaturesSnapshotMock(...args),
}));
vi.mock('./cliAuthEntryClient', () => ({
  fetchCliHomeAuthEntry: (input: Parameters<typeof fetchCliHomeAuthEntry>[0]) => fetchCliHomeAuthEntryMock(input),
}));
vi.mock('@/auth/terminalAuthEnrollmentRuntime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/auth/terminalAuthEnrollmentRuntime')>();
  return {
    ...actual,
    acquireTerminalAuthEnrollmentRuntime: (...args: Parameters<typeof actual.acquireTerminalAuthEnrollmentRuntime>) =>
      'descriptor' in args[0] && !args[0].descriptor
        ? actual.acquireTerminalAuthEnrollmentRuntime(...args)
        : acquireTerminalAuthEnrollmentRuntimeMock(...args),
  };
});
vi.mock('@/ui/auth', () => ({
  authAndSetupMachineIfNeeded: (opts?: unknown) => authAndSetupMachineIfNeededMock(opts),
  registerMachineWithAuthenticatedHomeRuntime: (opts?: unknown) =>
    registerMachineWithAuthenticatedHomeRuntimeMock(opts),
}));
vi.mock('@/terminal/prompts/promptMultipleChoice', () => ({
  promptMultipleChoice: (message: string, choices: unknown, options: unknown) => promptMultipleChoiceMock(
    message,
    choices,
    options,
  ),
}));
vi.mock('./cliAccountServiceAuth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./cliAccountServiceAuth')>();
  authenticateCliAccountServiceActual.fn = actual.authenticateCliAccountService;
  return {
    ...actual,
    authenticateCliAccountService: (input: unknown, deps?: unknown) => authenticateCliAccountServiceMock(input, deps),
  };
});
vi.mock('./cliAccountServiceHomeEntry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./cliAccountServiceHomeEntry')>();
  runCliAccountServiceHomeEntryActual.fn = actual.runCliAccountServiceHomeEntry;
  return {
    ...actual,
    runCliAccountServiceHomeEntry: (
      input: CliAccountServiceHomeEntryInput,
      ports: CliAccountServiceHomeEntryPorts,
    ) => runCliAccountServiceHomeEntryMock(input, ports),
  };
});
vi.mock('@/persistence', async (importOriginal) => {
  const persistence = await importOriginal<typeof import('@/persistence')>();
  return {
    ...persistence,
    readSettings: async () => {
      if (settingsReadFault.failReads) throw new Error('injected post-commit settings read failure');
      return await persistence.readSettings();
    },
    updateSettings: async (updater: Parameters<typeof persistence.updateSettings>[0]) => {
      let activeServerChanged = false;
      const updated = await persistence.updateSettings(async (current) => {
        const next = await updater(current);
        activeServerChanged = next.activeServerId !== current.activeServerId;
        return next;
      });
      if (settingsReadFault.failAfterNextActiveServerChange && activeServerChanged) {
        settingsReadFault.failAfterNextActiveServerChange = false;
        settingsReadFault.failReads = true;
        settingsReadFault.afterNextActiveServerChange?.();
        settingsReadFault.afterNextActiveServerChange = null;
      }
      return updated;
    },
    writeCredentialsTokenOnlyForServerId: (
      serverId: string,
      credentials: StoredCredentials,
    ) => Promise.all([
      writeCredentialsTokenOnlyForServerIdMock(serverId, credentials),
      persistence.writeCredentialsTokenOnlyForServerId(serverId, credentials),
    ]).then(() => undefined),
    writeStoredCredentialsForServerId: async (...args: Parameters<typeof persistence.writeStoredCredentialsForServerId>) => {
      const saved = await persistence.writeStoredCredentialsForServerId(...args);
      if (saved) await writeCredentialsTokenOnlyForServerIdMock(args[0], args[1]);
      return saved;
    },
  };
});

const nowMs = 1_700_000_000_000;
const accountService = {
  endpoint: 'https://accounts.example.test',
  serverIdentityId: 'srv_account_service',
  canonicalServerUrl: 'https://accounts.example.test',
  advertisedMethods: {
    keyLoginAvailable: true,
    oauthProviderIds: [],
    preferredProvisionProviderId: null,
  },
} as const;

const accountServiceAuthority = {
  endpoint: accountService.endpoint,
  serverIdentityId: accountService.serverIdentityId,
  canonicalServerUrl: accountService.canonicalServerUrl,
} as const;
const homeLabel = 'Home A';
const preferredOtherHomeLabel = 'Home B';

function directoryAccountSummary(encryptionMode: 'plain' | 'e2ee' = 'plain') {
  return {
    v: 1,
    accountId: 'account-1',
    encryptionMode,
    displayName: null,
    avatar: null,
    linkedAuthenticationMethods: [],
  };
}

function plainDirectoryLabel(value: string) {
  return {
    content: { t: 'plain' as const, v: value },
    recipientEnvelope: null,
  };
}

async function encryptedDirectoryLabelForAccountKey(accountContentPrivateKey: Uint8Array, contentRoot?: Uint8Array) {
  const recipientPublicKey = contentRoot
    ? await deriveAccountXWingDraft11PublicKey(contentRoot)
    : tweetnacl.box.keyPair.fromSecretKey(accountContentPrivateKey).publicKey;
  const dataKey = new Uint8Array(32).fill(29);
  try {
    const envelope = sealEncryptedDataKeyEnvelopeV1({
      purpose: 'private-label',
      ...(contentRoot ? { suite: 'other', kem: await loadXWingDraft11() } : { suite: 'legacy' }),
      dataKey,
      recipientPublicKey,
      randomBytes: (length) => new Uint8Array(length).fill(31),
    });
    const stored = sealPrivateLabelV1({
      mode: 'e2ee',
      binding: {
        entity: 'account_directory_home',
        field: 'label',
        id: home.homeServerIdentityId,
      },
      value: 'Private Home',
      dataKey,
      recipients: [{
        accountId: 'account-1',
        envelope: {
          encryptedDataKey: encodeBase64(envelope, 'base64'),
          recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(recipientPublicKey),
        },
      }],
      randomBytes: (length) => new Uint8Array(length).fill(37),
    });
    return {
      content: stored.content,
      recipientEnvelope: stored.recipients[0]!.envelope,
    };
  } finally {
    dataKey.fill(0);
  }
}

const home: AccountDirectoryHomeEntryV1 = {
  v: 1,
  homeServerIdentityId: 'srv_home_a',
  canonicalServerUrl: 'https://home-a.example.test',
  label: plainDirectoryLabel(homeLabel),
  preferred: true,
  connectionDescriptor: {
    v: 1,
    homeServerIdentityId: 'srv_home_a',
    canonicalServerUrl: 'https://home-a.example.test',
    revision: 1,
    endpoints: [{ kind: 'https', url: 'https://home-a.example.test' }],
  },
  createdAtMs: nowMs - 10_000,
  updatedAtMs: nowMs - 5_000,
};
const preferredOtherHome: AccountDirectoryHomeEntryV1 = {
  ...home,
  homeServerIdentityId: 'srv_home_b',
  canonicalServerUrl: 'https://home-b.example.test',
  label: plainDirectoryLabel(preferredOtherHomeLabel),
  connectionDescriptor: {
    ...home.connectionDescriptor,
    homeServerIdentityId: 'srv_home_b',
    canonicalServerUrl: 'https://home-b.example.test',
    endpoints: [{ kind: 'https', url: 'https://home-b.example.test' }],
  },
};

function readyAccountServiceFeatures(
  service: CliAccountServiceSelection,
  serverIdentityId: string = service.serverIdentityId,
  keyAction: 'login' | 'provision' = 'login',
) {
  return {
    status: 'ready' as const,
    provenance: 'authenticated' as const,
    features: {
      features: {},
      capabilities: {
        accountDirectory: {
          version: 1,
          homeDirectory: true,
          homeEnrollment: true,
          deviceApproval: true,
          homeLoginAssertion: {
            keyId: 'a'.repeat(64),
            publicKeyBase64Url: 'A'.repeat(2603),
          },
        },
        server: { canonicalServerUrl: service.canonicalServerUrl },
        ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId },
        auth: { methods: [{ id: 'key_challenge', actions: [{ id: keyAction, enabled: true, mode: 'keyed' }] }], keyChallenge: { v2: true } },
        oauth: { providers: {} },
      },
    },
  };
}

function createJwtWithSub(sub: string, marker: string, sid?: string): string {
  return [
    Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url'),
    Buffer.from(JSON.stringify({ sub, marker, ...(sid ? { sid } : {}) })).toString('base64url'),
    'signature',
  ].join('.');
}

const roots: string[] = [];
const originalHome = process.env.HAPPIER_HOME_DIR;

function setStderrTtyForTest(isTTY: boolean): () => void {
  const descriptor = Object.getOwnPropertyDescriptor(process.stderr, 'isTTY');
  Object.defineProperty(process.stderr, 'isTTY', { value: isTTY, configurable: true });
  return () => {
    if (descriptor) Object.defineProperty(process.stderr, 'isTTY', descriptor);
    else delete (process.stderr as { isTTY?: boolean }).isTTY;
  };
}

async function configureProductionJourney(options: Readonly<{
  mode?: 'plain' | 'e2ee';
  directoryEncryptionMode?: 'plain' | 'e2ee';
  modeStatus?: number;
  onHomeLogout?: (token: string | null) => void;
  modeTransportFailure?: boolean;
  homeToken?: string;
  accountContentPrivateKey?: Uint8Array;
  accountContentRoot?: Uint8Array;
  directoryLabel?: AccountDirectoryHomeEntryV1['label'];
  linkedHome?: AccountDirectoryHomeEntryV1;
  liveHome?: AccountDirectoryHomeEntryV1;
  sameServiceProvision?: boolean;
  directorySignIn?: (path: string, init?: RequestInit) => Response | undefined | Promise<Response>;
  selection?: 'explicit' | 'preferred' | 'sole' | 'chooser' | 'other_only';
  recommendService?: boolean;
  authenticatedObservationProvenance?: 'authenticated' | 'public';
  /** Redeem on the first attempt instead of requiring Home approval first. */
  immediateRedemption?: boolean;
  redirectPath?: string;
  requests?: string[];
  redirectedRequests?: Array<{ authorizationPresent: boolean; bodyPresent: boolean }>;
}> = {}): Promise<Readonly<{
  redemptionCount(): number;
  redemptionUrls: readonly string[];
  assertionRequestCount(): number;
  redeemedAssertions(): readonly unknown[];
  waitForApproval(): Promise<void>;
  readPersistedSession(): Promise<Record<string, unknown>>;
  continueMachineAndService: Mock;
  activeServerIdBeforeJourney: string;
  modeRequests: readonly Readonly<{
    url: string;
    authorization: string | null;
    activeServerId: string;
  }>[];
  setModeStatus(status: number): void;
  setAuthenticatedObservationProvenance(provenance: 'authenticated' | 'public'): void;
}>> {
  const service = options.sameServiceProvision
    ? { ...accountService, endpoint: home.canonicalServerUrl, canonicalServerUrl: home.canonicalServerUrl,
        serverIdentityId: home.homeServerIdentityId }
    : accountService;
  const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-account-service-approval-'));
  roots.push(happyHomeDir);
  process.env.HAPPIER_HOME_DIR = happyHomeDir;
  reloadConfiguration();
  const activeServerIdBeforeJourney = configuration.activeServerId;
  const session = createCliAccountServiceSessionOwner({ happyHomeDir });
  await session.selectService(service);
  if (!options.directorySignIn) await session.replaceCredential({
    service,
    credential: {
      token: 'account-service-token',
      ...(options.accountContentPrivateKey
        ? { accountContentPrivateKey: options.accountContentPrivateKey }
        : {}),
      ...(options.accountContentRoot ? { accountContentRoot: options.accountContentRoot } : {}),
    },
  });

  const linkedHome = options.linkedHome ?? home;
  const liveHome = options.liveHome ?? linkedHome;
  const signInService = options.recommendService
    ? { v: 1 as const, mode: 'external' as const, endpoint: service.endpoint, expectedServerIdentityId: service.serverIdentityId }
    : undefined;
  let authenticatedObservationProvenance = options.authenticatedObservationProvenance ?? 'authenticated';
  fetchServerFeaturesSnapshotMock.mockImplementation(async (input: Readonly<{ serverUrl: string; token?: string }>) => {
    if (input.serverUrl === service.endpoint) {
      if (options.sameServiceProvision) {
        const ready = readyAccountServiceFeatures(service, service.serverIdentityId, 'provision');
        return { ...ready, features: { ...ready.features, homeConnectionDescriptor: home.connectionDescriptor } };
      }
      if (options.directorySignIn) return readyAccountServiceFeatures(service);
      return {
        status: 'ready',
        provenance: 'authenticated',
        serverIdentityId: service.serverIdentityId,
        features: {
          features: {},
          capabilities: {
            accountDirectory: {
              version: 1,
              homeDirectory: true,
              homeEnrollment: true,
              deviceApproval: true,
              homeLoginAssertion: {
                keyId: 'a'.repeat(64),
                publicKeyBase64Url: 'A'.repeat(2603),
              },
            },
            server: { canonicalServerUrl: service.canonicalServerUrl },
            ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: service.serverIdentityId },
            auth: { methods: [{ id: 'key_challenge', actions: [{ id: 'provision', enabled: true, mode: 'keyed' }] }], keyChallenge: { v2: true } },
            oauth: { providers: {} },
          },
        },
      };
    }
    const observedHome = input.serverUrl === preferredOtherHome.canonicalServerUrl ? preferredOtherHome : liveHome;
    return {
      status: 'ready',
      provenance: input.token ? authenticatedObservationProvenance : 'public',
      serverIdentityId: observedHome.homeServerIdentityId,
      features: {
        features: {},
        capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: observedHome.homeServerIdentityId } },
        homeConnectionDescriptor: observedHome.connectionDescriptor,
        ...(signInService ? { signInService } : {}),
      },
    };
  });
  acquireTerminalAuthEnrollmentRuntimeMock.mockImplementation(async (target: AccountDirectoryHomeEntryV1['connectionDescriptor']) => {
    const runtimeOrigin = target.homeServerIdentityId === preferredOtherHome.homeServerIdentityId
      ? preferredOtherHome.canonicalServerUrl
      : home.canonicalServerUrl;
    return {
      ok: true,
      runtime: {
        runtimeOrigin,
        carrier: 'https',
        authenticatedCredentialDestination: { kind: 'https', applicationUrl: runtimeOrigin },
      },
      close: closeHomeTransportMock,
    };
  });

  let requesterPublicKeyBase64 = '';
  let assertionRequests = 0;
  const redeemedAssertions: unknown[] = [];
  const redemptionUrls: string[] = [];
  const directoryHomeBase = {
    ...linkedHome,
    ...(options.directoryLabel !== undefined ? { label: options.directoryLabel } : {}),
  };
  const directoryHome = options.selection === 'sole' || options.selection === 'explicit' || options.selection === 'chooser'
    ? { ...directoryHomeBase, preferred: false }
    : directoryHomeBase;
  let redemptions = 0;
  let modeStatus = options.modeStatus ?? 200;
  let resolveApproval!: () => void;
  const approvalIssued = new Promise<void>((resolve) => { resolveApproval = resolve; });
  const modeRequests: Array<Readonly<{
    url: string;
    authorization: string | null;
    activeServerId: string;
  }>> = [];
  vi.stubGlobal('fetch', vi.fn(async (urlInput: string | URL | Request, init?: RequestInit) => {
    const url = String(urlInput);
    const path = new URL(url).pathname;
    options.requests?.push(path);
    if (path === '/v1/features' && options.linkedHome) {
      const observedHome = new URL(url).origin === preferredOtherHome.canonicalServerUrl ? preferredOtherHome : liveHome;
      return Response.json({
        features: {},
        capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: observedHome.homeServerIdentityId } },
        homeConnectionDescriptor: observedHome.connectionDescriptor,
        ...(signInService ? { signInService } : {}),
      });
    }
    const signInResponse = await options.directorySignIn?.(path, init);
    if (signInResponse) return signInResponse;
    const redirected = new URL(url).origin === 'https://other.example.test';
    if (path === options.redirectPath && !redirected) {
      return new Response(null, { status: 307, headers: { Location: `https://other.example.test${path}` } });
    }
    if (redirected) {
      options.redirectedRequests?.push({
        authorizationPresent: new Headers(init?.headers).has('Authorization'),
        bodyPresent: init?.body != null,
      });
    }
    if (url.endsWith('/v1/account-directory/me')) {
      return Response.json(directoryAccountSummary(options.directoryEncryptionMode));
    }
    if (url.endsWith('/v1/account-directory/homes')) {
      return Response.json({
        v: 1,
        homes: options.selection === 'explicit'
          ? [directoryHome, preferredOtherHome]
          : options.selection === 'chooser'
            ? [directoryHome, { ...preferredOtherHome, preferred: false }]
            : options.selection === 'other_only'
              ? [{ ...preferredOtherHome, preferred: false }]
              : [directoryHome],
        preferredHomeServerIdentityId: options.selection === 'sole' || options.selection === 'chooser' || options.selection === 'other_only'
          ? null
          : options.selection === 'explicit'
            ? preferredOtherHome.homeServerIdentityId
            : linkedHome.homeServerIdentityId,
      });
    }
    const assertionHome = [linkedHome, preferredOtherHome].find(({ homeServerIdentityId }) =>
      path === `/v1/account-directory/homes/${homeServerIdentityId}/login-assertion`);
    if (assertionHome) {
      assertionRequests += 1;
      const body = JSON.parse(String(init?.body)) as { clientBoxPublicKeyBase64: string };
      requesterPublicKeyBase64 = body.clientBoxPublicKeyBase64;
      return Response.json({
        v: 1,
        purpose: 'happier.home-login',
        issuerServerIdentityId: service.serverIdentityId,
        issuerSubjectId: 'account-1',
        audienceHomeServerIdentityId: assertionHome.homeServerIdentityId,
        credentialDestinationDigestBase64Url: createHomeCredentialDestinationDigestV1(assertionHome.connectionDescriptor),
        clientBoxPublicKeyBase64: requesterPublicKeyBase64,
        issuedAtMs: nowMs,
        expiresAtMs: nowMs + 120_000,
        keyId: 'a'.repeat(64),
        signatureBase64Url: 'A'.repeat(4412),
      });
    }
    if (url.endsWith('/v1/auth/home-login')) {
      redemptions += 1;
      redemptionUrls.push(url);
      const redemption = JSON.parse(String(init?.body)) as { assertion: HomeLoginAssertionV1; approvalId?: string };
      const admittedHome = [linkedHome, preferredOtherHome].find(({ canonicalServerUrl }) =>
        url === `${canonicalServerUrl}/v1/auth/home-login`);
      const { homeServerIdentityId } = admittedHome ?? linkedHome;
      redeemedAssertions.push(redemption.assertion);
      const recipient = readHomeEnrollmentTokenRecipient(requesterPublicKeyBase64);
      if (!recipient) throw new Error('Invalid CLI Home-login test requester key');
      const homeAccountId = 'account-1';
      if (redemptions === 1 && !options.immediateRedemption) {
        resolveApproval();
        return Response.json({
          v: 1,
          outcome: 'approval_required',
          homeServerIdentityId: homeServerIdentityId,
          homeAccountId,
          approvalId: 'approval-1',
          deviceLabel: null,
          expiresAtMs: nowMs + 60_000,
        }, { status: 202 });
      }
      const plaintext = new TextEncoder().encode(JSON.stringify({ token: options.homeToken ?? 'home-token' }));
      const envelope = await sealHomeEnrollmentTokenOther({
        purpose: 'home-directory-approval',
        admission: {
          homeId: homeServerIdentityId,
          accountId: homeAccountId,
          admissionId: getHomeLoginAdmissionId(redemption.assertion, redemption.approvalId),
        },
        plaintext,
        maxPlaintextBytes: ACCOUNT_DIRECTORY_MAX_HOME_LOGIN_CREDENTIAL_PLAINTEXT_BYTES,
        recipientPublicKey: recipient.publicKey,
        randomBytes: tweetnacl.randomBytes,
      });
      return Response.json({
        v: 1,
        homeServerIdentityId: homeServerIdentityId,
        homeAccountId,
        sealedHomeTokenBase64Url: encodeBase64(envelope, 'base64url'),
        issuedAtMs: nowMs + 1_000,
        expiresAtMs: nowMs + 30_000,
      });
    }
    if (path === ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1 && options.onHomeLogout) {
      options.onHomeLogout(new Headers(init?.headers).get('Authorization'));
      return Response.json({ status: 'signed_out' });
    }
    if (url.endsWith('/v1/account/encryption')) {
      if (options.modeTransportFailure) throw new TypeError('Home mode transport unavailable');
      modeRequests.push({
        url,
        authorization: new Headers(init?.headers).get('Authorization'),
        activeServerId: configuration.activeServerId,
      });
      return Response.json(
        { mode: options.mode ?? 'plain', updatedAt: nowMs },
        { status: modeStatus },
      );
    }
    return new Response(null, { status: 404 });
  }));

  return {
    redemptionCount: () => redemptions,
    redemptionUrls,
    assertionRequestCount: () => assertionRequests,
    redeemedAssertions: () => redeemedAssertions,
    waitForApproval: async () => await approvalIssued,
    readPersistedSession: async () => JSON.parse(
      await readFile(resolveCliAccountServiceSessionRecordPath(happyHomeDir), 'utf8'),
    ) as Record<string, unknown>,
    continueMachineAndService: vi.fn(async () => ({ kind: 'continued' as const })),
    activeServerIdBeforeJourney,
    modeRequests,
    setModeStatus: (status) => { modeStatus = status; },
    setAuthenticatedObservationProvenance: (provenance) => {
      authenticatedObservationProvenance = provenance;
    },
  };
}

async function createDuplicateStoredHomeIdentity(
  entry: AccountDirectoryHomeEntryV1,
  label: string,
): Promise<void> {
  await updateSettings((current) => {
    const now = Date.now();
    const firstId = `${entry.homeServerIdentityId}-duplicate-1`;
    const secondId = `${entry.homeServerIdentityId}-duplicate-2`;
    const profile = (id: string, descriptor: AccountDirectoryHomeEntryV1['connectionDescriptor']) => ({
      id,
      name: label,
      serverUrl: descriptor.canonicalServerUrl,
      webappUrl: descriptor.canonicalServerUrl,
      createdAt: now,
      updatedAt: now,
      lastUsedAt: 0,
      homeConnectionDescriptor: descriptor,
    });
    const alternateUrl = `${entry.canonicalServerUrl}/alternate`;
    const alternateDescriptor = {
      ...entry.connectionDescriptor,
      canonicalServerUrl: alternateUrl,
      endpoints: [{ kind: 'https' as const, url: alternateUrl }],
    };
    return {
      ...current,
      servers: {
        ...current.servers,
        [firstId]: profile(firstId, entry.connectionDescriptor),
        [secondId]: profile(secondId, alternateDescriptor),
      },
    };
  });
}

describe('production CLI Account Service approval continuation', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(nowMs);
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    fetchServerFeaturesSnapshotMock.mockReset();
    fetchCliHomeAuthEntryMock.mockReset().mockResolvedValue({ kind: 'unsupported' });
    acquireTerminalAuthEnrollmentRuntimeMock.mockReset();
    authAndSetupMachineIfNeededMock.mockClear();
    registerMachineWithAuthenticatedHomeRuntimeMock.mockClear();
    closeHomeTransportMock.mockClear();
    promptMultipleChoiceMock.mockReset();
    authenticateCliAccountServiceMock.mockClear();
    runCliAccountServiceHomeEntryMock.mockReset().mockImplementation(
      (...args) => runCliAccountServiceHomeEntryActual.fn!(...args),
    );
    writeCredentialsTokenOnlyForServerIdMock.mockClear();
    settingsReadFault.failReads = false;
    settingsReadFault.failAfterNextActiveServerChange = false;
    settingsReadFault.afterNextActiveServerChange = null;
    if (originalHome === undefined) delete process.env.HAPPIER_HOME_DIR;
    else process.env.HAPPIER_HOME_DIR = originalHome;
    reloadConfiguration();
    await Promise.all(roots.splice(0).map(async (root) => await rm(root, { recursive: true, force: true })));
  });

  it.each([0, 2])('scopes service guidance to the linked Home after %i material retries', async (retries) => {
    const harness = await configureProductionJourney({ modeStatus: retries ? 503 : 200, immediateRedemption: true });
    const prefix = await addServerProfile({
      name: 'Starting Home', serverUrl: 'https://starting-home.example.test',
      webappUrl: 'https://starting-home.example.test',
    });
    const { runWithServerProfileSelection } = await import('@/server/serverSelection');
    const { handleSetupCommand } = await import('@/cli/commands/setup');
    const choices: string[] = [];
    promptMultipleChoiceMock.mockImplementation(async (message) => {
      if (message.includes('This Home is connected, but its encryption mode could not be checked.')) {
        choices.push('retry');
        if (choices.length === retries) harness.setModeStatus(200);
        return 'retry';
      }
      return choices.length === 0 ? 'find' : 'exit';
    });
    const guidance = vi.fn<typeof import('@happier-dev/cli-common/systemTasks').readBackgroundServiceSetupGuidance>(
      async (input) => ({
        targetReleaseChannel: 'stable',
        targetServerUrl: input.targetServerUrl,
        currentHappierHomeDir: null,
        currentDefaultReleaseChannel: 'stable',
        managedReleaseChannels: [],
        manualRelayOwner: null,
        exactDefaultServiceExists: false,
        exactDefaultServiceRunning: false,
        conflictingServices: [],
        foreignHomeConflictingServices: [],
        shouldOfferDefaultReleaseChannelSwitch: false,
        shouldPromptForManualRelayTakeover: false,
        shouldPromptForServiceReplacement: false,
      }),
    );
    const previousExitCode = process.exitCode;
    process.exitCode = undefined;
    try {
      await runWithServerProfileSelection(prefix.id, async () => {
        await handleSetupCommand(['--skip-providers'], {
          isInteractiveTerminalFn: () => true,
          promptInputFn: async () => '',
          listInstalledAgentIdsFn: async () => [],
          readBackgroundServiceSetupGuidanceFn: guidance,
          isUserServiceManagerAvailableFn: () => false,
          runHappyCliStepFn: async () => 0,
        });
        expect(process.env.HAPPIER_ACTIVE_SERVER_ID).toBe(prefix.id);
      });
      const entered = (await listServerProfiles()).find(profile => profile.homeConnectionDescriptor?.homeServerIdentityId === home.homeServerIdentityId);
      expect(entered?.id).toBeTruthy();
      expect.soft(choices).toHaveLength(retries);
      expect.soft(guidance.mock.calls[0]?.[0]).toMatchObject({
        targetServerUrl: home.canonicalServerUrl,
        serviceTarget: { targetMode: 'default-following', followedServerId: entered?.id },
      });
      expect(harness.redemptionCount()).toBe(1);
      expect((await readSettings()).activeServerId).toBe(entered?.id);
    } finally {
      process.exitCode = previousExitCode;
    }
  });

  it('polls an approval-required Home to completion before focusing and continuing setup', async () => {
    const harness = await configureProductionJourney();
    const result = runCliAccountServiceSetupEntry({
      endpoint: accountService.endpoint,
      promptInputFn: async () => 'k',
      promptSecretInputFn: async () => encodeBase64(new Uint8Array(32), 'base64url'),
      timeoutMs: 10_000,
      continueMachineAndService: harness.continueMachineAndService,
    });

    await harness.waitForApproval();
    const persistedWhilePending = await harness.readPersistedSession();
    expect(persistedWhilePending).not.toHaveProperty('approval');
    expect(persistedWhilePending).not.toHaveProperty('requesterSecretKey');
    expect(persistedWhilePending).not.toHaveProperty('continuation');
    await vi.advanceTimersByTimeAsync(1_250);

    await expect(result).resolves.toMatchObject({
      kind: 'home_entered',
      homeServerIdentityId: home.homeServerIdentityId,
    });
    expect(harness.redemptionCount()).toBe(2);
    expect(writeCredentialsTokenOnlyForServerIdMock).toHaveBeenCalledWith(
      expect.any(String),
      { token: 'home-token', encryption: null },
    );
    expect(registerMachineWithAuthenticatedHomeRuntimeMock).toHaveBeenCalledWith({
      credentials: expect.objectContaining({ token: 'home-token', encryption: null }),
      forceNew: true,
      runtimeOrigin: home.canonicalServerUrl,
    });
    expect(closeHomeTransportMock).toHaveBeenCalledTimes(2);
    expect(registerMachineWithAuthenticatedHomeRuntimeMock.mock.invocationCallOrder[0])
      .toBeLessThan(closeHomeTransportMock.mock.invocationCallOrder.at(-1)!);
    expect(authAndSetupMachineIfNeededMock).not.toHaveBeenCalled();
    expect((await listServerProfiles()).find(
      (profile) => profile.homeConnectionDescriptor?.homeServerIdentityId === home.homeServerIdentityId,
    )?.homeConnectionDescriptorAuthority).toBe('exact');
    expect(vi.getTimerCount()).toBe(0);
    expect(harness.continueMachineAndService).toHaveBeenCalledOnce();
  });

  it.each(['classic', 'rotated'] as const)('opens a %s Directory Home label from stored custody before shared selection', async (kind) => {
    const accountContentPrivateKey = new Uint8Array(32).fill(43);
    const accountContentRoot = kind === 'rotated' ? new Uint8Array(32).fill(41) : undefined;
    const harness = await configureProductionJourney({
      immediateRedemption: true,
      accountContentPrivateKey,
      accountContentRoot,
      directoryEncryptionMode: 'e2ee',
      directoryLabel: await encryptedDirectoryLabelForAccountKey(accountContentPrivateKey, accountContentRoot),
    });

    await expect(runCliAccountServiceSetupEntry({
      endpoint: accountService.endpoint,
      promptInputFn: async () => 'k',
      promptSecretInputFn: async () => encodeBase64(new Uint8Array(32), 'base64url'),
      timeoutMs: 10_000,
      continueMachineAndService: harness.continueMachineAndService,
    })).resolves.toMatchObject({ kind: 'home_entered', homeServerIdentityId: home.homeServerIdentityId });

    expect((await listServerProfiles()).find(
      (profile) => profile.homeConnectionDescriptor?.homeServerIdentityId === home.homeServerIdentityId,
    )?.name).toBe('Private Home');
  });

  it('uses recovered Directory history to open the existing Home name during setup', async () => {
    const oldSecret = new Uint8Array(32).fill(42);
    const recoverySecret = new Uint8Array(32).fill(43);
    const predecessorRoot = deriveAccountContentRootV2(oldSecret);
    const currentRoot = deriveAccountContentRootV2(recoverySecret);
    const signingSeed = deriveAccountSigningSeedV2(recoverySecret);
    const locator = tweetnacl.sign.keyPair.fromSeed(oldSecret).publicKey;
    const legacyContentKey = new Uint8Array(32).fill(41);
    const scope = { homeId: accountService.serverIdentityId, accountId: 'account-1', locator };
    const capsule = sealAccountRecoveryHistoryV1({ scope, recoverySecret, legacyContentKey, legacySecretboxKey: oldSecret,
      predecessorContentRoots: [predecessorRoot], randomBytes: tweetnacl.randomBytes });
    const jwt = (kind: string) => `e30.${Buffer.from(JSON.stringify({ sub: scope.accountId, extras: { kind } })).toString('base64url')}.signature`;
    const binding = { v: 2 as const, homeId: scope.homeId, accountId: scope.accountId, ed25519Pk: encodeBase64(locator, 'base64url'),
      mlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(signingSeed), 'base64url'),
      xWingDraft11Pk: encodeBase64(await deriveAccountXWingDraft11PublicKey(currentRoot), 'base64url'),
      previousBindingDigest: computeAccountRecoveryHistoryDigestV1(predecessorRoot),
      historyDigest: computeAccountRecoveryHistoryDigestV1(capsule), expectedPasswordRevision: null, passwordEnvelopeDigest: null };
    const possessionSignature = encodeBase64(await signAccountMlDsa65(createAccountRecoveryRotationPossessionSigningInputV1(binding),
      signingSeed, tweetnacl.randomBytes), 'base64url');
    authenticateCliAccountServiceMock.mockImplementation(async (auth, deps) =>
      await authenticateCliAccountServiceActual.fn!(auth as Parameters<NonNullable<typeof authenticateCliAccountServiceActual.fn>>[0],
        deps as Parameters<NonNullable<typeof authenticateCliAccountServiceActual.fn>>[1]));
    const harness = await configureProductionJourney({
      immediateRedemption: true, directoryEncryptionMode: 'e2ee',
      directoryLabel: await encryptedDirectoryLabelForAccountKey(legacyContentKey, predecessorRoot),
      directorySignIn(path, init) {
        if (path.endsWith('/challenge')) return Response.json({
          challengeId: 'rotation-directory-challenge', nonce: 'bm9uY2U',
          audience: { origin: accountService.canonicalServerUrl, serverIdentityId: accountService.serverIdentityId },
          issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
        });
        if (path === '/v1/auth/account-directory') return Response.json({ token: jwt('account_directory') });
        if (path === '/v1/auth') return Response.json({ token: jwt('terminal') });
        if (path === ACCOUNT_RECOVERY_HISTORY_PATH_V1) {
          expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${jwt('terminal')}`);
          return Response.json({ binding, possessionSignature, historyCapsule: encodeBase64(capsule, 'base64url') });
        }
        return undefined;
      },
    });
    await expect(runCliAccountServiceSetupEntry({
      endpoint: accountService.endpoint, promptInputFn: async () => 'k',
      promptSecretInputFn: async () => formatRecoveryKey(recoverySecret, locator),
      timeoutMs: 10_000, continueMachineAndService: harness.continueMachineAndService,
    })).resolves.toMatchObject({ kind: 'home_entered', homeServerIdentityId: home.homeServerIdentityId });
    expect((await listServerProfiles()).find(
      profile => profile.homeConnectionDescriptor?.homeServerIdentityId === home.homeServerIdentityId,
    )?.name).toBe('Private Home');
  });

  it('preserves the account-mode refusal for a retained Directory credential before enrollment', async () => {
    const harness = await configureProductionJourney({
      accountContentPrivateKey: new Uint8Array(32).fill(43),
      directoryEncryptionMode: 'plain',
    });

    await expect(runCliAccountServiceSetupEntry({
      endpoint: accountService.endpoint,
      timeoutMs: 10_000,
      continueMachineAndService: harness.continueMachineAndService,
    })).rejects.toMatchObject({
      code: 'account_mode_downgrade_unverified',
      message: expect.stringContaining('sign-in service'),
    });

    expect(harness.assertionRequestCount()).toBe(0);
    expect(acquireTerminalAuthEnrollmentRuntimeMock).not.toHaveBeenCalled();
  });

  it.each(['plain', 'e2ee'] as const)('uses the address for a Home with no Directory label on a saved %s sign-in', async (mode) => {
    const requests: string[] = [];
    const harness = await configureProductionJourney({ immediateRedemption: true, directoryEncryptionMode: mode, directoryLabel: null, requests });

    await expect(runCliAccountServiceSetupEntry({
      timeoutMs: 10_000,
      continueMachineAndService: harness.continueMachineAndService,
    })).resolves.toMatchObject({ kind: 'home_entered', homeServerIdentityId: home.homeServerIdentityId });

    expect(requests.filter(path => path === '/v1/account-directory/me')).toHaveLength(1);
    expect(requests.filter(path => path === '/v1/account-directory/homes')).toHaveLength(1);
    expect((await listServerProfiles()).find(
      (profile) => profile.homeConnectionDescriptor?.homeServerIdentityId === home.homeServerIdentityId,
    )?.name).toBe(new URL(home.canonicalServerUrl).hostname);
  });

  it('lists Homes after certificate sign-in and only requests material when entering the encrypted Home', async () => {
    const requests: string[] = [];
    const harness = await configureProductionJourney({
      selection: 'chooser',
      immediateRedemption: true,
      mode: 'e2ee',
      directoryEncryptionMode: 'e2ee',
      directoryLabel: await encryptedDirectoryLabelForAccountKey(new Uint8Array(32).fill(47)),
      requests,
      directorySignIn: (path) => path === '/v1/auth/mtls'
        ? Response.json({ success: true, token: 'account-service-token' })
        : undefined,
    });
    fetchCliHomeAuthEntryMock.mockResolvedValue({
      kind: 'ready',
      projection: {
        v: 1, scope: { kind: 'home' }, state: 'ready',
        actions: [{ kind: 'authenticate', origin: 'home', methodId: 'mtls', action: 'login', mode: 'keyed', presentation: { displayName: 'Certificate' } }],
        autoRedirect: { methodId: 'mtls', action: 'login', mode: 'keyed' },
      },
    });
    const signIn = authenticateCliAccountServiceActual.fn!;
    const promptSecretInputFn = vi.fn(async () => { throw new Error('Unexpected Account Service unlock'); });
    const input = {
      promptInputFn: async () => '1',
      promptSecretInputFn,
      timeoutMs: 10_000,
      continueMachineAndService: harness.continueMachineAndService,
    };
    const previousAuth = authenticateCliAccountServiceMock.getMockImplementation();
    const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    authenticateCliAccountServiceMock.mockImplementation((auth, deps) =>
      signIn(auth as Parameters<typeof signIn>[0], deps as Parameters<typeof signIn>[1]));
    try {
      promptMultipleChoiceMock.mockResolvedValueOnce('cancel');
      await expect(runCliAccountServiceSetupEntry(input)).resolves.toEqual({ kind: 'cancelled' });
      expect(harness.assertionRequestCount()).toBe(0);
      expect(promptMultipleChoiceMock.mock.calls[0]?.[0]).toContain(home.canonicalServerUrl);
      expect(stdout.mock.calls.map(([line]) => String(line)).join('')).toMatch(/listed by address/i);

      promptMultipleChoiceMock.mockResolvedValueOnce(home.homeServerIdentityId);
      await expect(runCliAccountServiceSetupEntry(input)).resolves.toMatchObject({
        kind: 'home_material_required',
        homeServerIdentityId: home.homeServerIdentityId,
        reason: 'missing_material',
      });
      expect(requests.filter(path => path === '/v1/auth/mtls')).toHaveLength(1);
      expect(requests.filter(path => path === '/v1/account-directory/homes')).toHaveLength(2);
      expect(harness.assertionRequestCount()).toBe(1);
      expect(promptSecretInputFn).not.toHaveBeenCalled();
      expect(registerMachineWithAuthenticatedHomeRuntimeMock).not.toHaveBeenCalled();
    } finally {
      stdout.mockRestore();
      authenticateCliAccountServiceMock.mockReset();
      if (previousAuth) authenticateCliAccountServiceMock.mockImplementation(previousAuth);
    }
  });

  it.each(['wrong mode', 'missing recipient envelope'] as const)('uses the address when a Directory label has %s', async (reason) => {
    const accountContentPrivateKey = new Uint8Array(32).fill(43);
    const encrypted = reason === 'missing recipient envelope'
      ? await encryptedDirectoryLabelForAccountKey(accountContentPrivateKey)
      : null;
    const harness = await configureProductionJourney({
      immediateRedemption: true,
      accountContentPrivateKey,
      directoryEncryptionMode: 'e2ee',
      directoryLabel: encrypted
        ? { ...encrypted, recipientEnvelope: null }
        : plainDirectoryLabel('Stale Home label'),
    });

    await expect(runCliAccountServiceSetupEntry({
      timeoutMs: 10_000,
      continueMachineAndService: harness.continueMachineAndService,
    })).resolves.toMatchObject({ kind: 'home_entered', homeServerIdentityId: home.homeServerIdentityId });

    expect((await listServerProfiles()).find(
      (profile) => profile.homeConnectionDescriptor?.homeServerIdentityId === home.homeServerIdentityId,
    )?.name).toBe(new URL(home.canonicalServerUrl).hostname);
  });

  it.each([
    '/v1/account-directory/me',
    '/v1/account-directory/homes',
    '/v1/account/encryption',
  ])('follows a redirected %s read without forwarding credentials', async redirectPath => {
    const requests: string[] = [];
    const redirectedRequests: Array<{ authorizationPresent: boolean; bodyPresent: boolean }> = [];
    const harness = await configureProductionJourney({ immediateRedemption: true, redirectPath, requests, redirectedRequests });
    await expect(runCliAccountServiceSetupEntry({
      endpoint: accountService.endpoint,
      promptInputFn: async () => 'k',
      promptSecretInputFn: async () => encodeBase64(new Uint8Array(32), 'base64url'),
      timeoutMs: 10_000,
      continueMachineAndService: harness.continueMachineAndService,
    })).resolves.toMatchObject({ kind: 'home_entered', homeServerIdentityId: home.homeServerIdentityId });
    expect(requests.filter(path => path === redirectPath)).toHaveLength(2);
    expect(redirectedRequests).toEqual([{ authorizationPresent: false, bodyPresent: false }]);
    expect(harness.continueMachineAndService).toHaveBeenCalledOnce();
  });

  it.each([
    `/v1/account-directory/homes/${home.homeServerIdentityId}/login-assertion`,
    '/v1/auth/home-login',
  ])('refuses cross-origin secret-body replay for %s without retrying', async (redirectPath) => {
    const requests: string[] = [];
    const harness = await configureProductionJourney({ immediateRedemption: true, redirectPath, requests });
    await expect(runCliAccountServiceSetupEntry({
      endpoint: accountService.endpoint,
      promptInputFn: async () => 'k',
      promptSecretInputFn: async () => encodeBase64(new Uint8Array(32), 'base64url'),
      timeoutMs: 10_000,
      continueMachineAndService: harness.continueMachineAndService,
    })).rejects.toMatchObject({ code: 'credential_request_redirect_refused', retryable: false, status: 307 });
    expect(requests.filter((path) => path === redirectPath)).toHaveLength(1);
    expect(harness.continueMachineAndService).not.toHaveBeenCalled();
    expect(registerMachineWithAuthenticatedHomeRuntimeMock).not.toHaveBeenCalled();
  });

  it('preserves committed Home focus when the next settings read fails and caller cancellation races', async () => {
    const harness = await configureProductionJourney();
    const controller = new AbortController();
    const result = runCliAccountServiceSetupEntry({
      endpoint: accountService.endpoint,
      promptInputFn: async () => 'k',
      promptSecretInputFn: async () => encodeBase64(new Uint8Array(32), 'base64url'),
      timeoutMs: 10_000,
      signal: controller.signal,
      continueMachineAndService: harness.continueMachineAndService,
    });

    await harness.waitForApproval();
    settingsReadFault.failAfterNextActiveServerChange = true;
    settingsReadFault.afterNextActiveServerChange = () => controller.abort();
    await vi.advanceTimersByTimeAsync(1_250);

    const outcome = await result;
    expect(outcome).toMatchObject({
      kind: 'home_entered',
      homeServerIdentityId: home.homeServerIdentityId,
      selection: 'preferred',
    });
    expect(harness.continueMachineAndService).toHaveBeenCalledOnce();

    settingsReadFault.failReads = false;
    expect(configuration.activeServerId).toBe(harness.activeServerIdBeforeJourney);
    await expect((await import('@/persistence')).readSettings()).resolves.toMatchObject({
      activeServerId: outcome.kind === 'home_entered' ? outcome.profileId : expect.any(String),
    });
  });

  it('does not request or redeem an assertion when selected-Home profile adoption fails', async () => {
    const harness = await configureProductionJourney();
    await createDuplicateStoredHomeIdentity(home, homeLabel);

    await expect(runCliAccountServiceSetupEntry({
      endpoint: accountService.endpoint,
      promptInputFn: async () => 'k',
      promptSecretInputFn: async () => encodeBase64(new Uint8Array(32), 'base64url'),
      timeoutMs: 10_000,
      continueMachineAndService: harness.continueMachineAndService,
    })).resolves.toMatchObject({
      kind: 'failure',
      stage: 'refresh',
      homeServerIdentityId: home.homeServerIdentityId,
      homeCredentialCommitted: false,
    });

    expect(harness.redemptionCount()).toBe(0);
    expect(acquireTerminalAuthEnrollmentRuntimeMock).not.toHaveBeenCalled();
    expect(harness.continueMachineAndService).not.toHaveBeenCalled();
  });

  it('enters an explicit selected Home and reports another Home adoption failure', async () => {
    const harness = await configureProductionJourney({ selection: 'explicit' });
    await createDuplicateStoredHomeIdentity(preferredOtherHome, preferredOtherHomeLabel);
    const result = runCliAccountServiceSetupEntry({
      endpoint: accountService.endpoint,
      intent: {
        kind: 'enter',
        target: { kind: 'explicit', homeServerIdentityId: home.homeServerIdentityId },
      },
      promptInputFn: async () => 'k',
      promptSecretInputFn: async () => encodeBase64(new Uint8Array(32), 'base64url'),
      timeoutMs: 10_000,
      continueMachineAndService: harness.continueMachineAndService,
    });

    await harness.waitForApproval();
    await vi.advanceTimersByTimeAsync(1_250);

    await expect(result).resolves.toMatchObject({
      kind: 'home_entered',
      homeServerIdentityId: home.homeServerIdentityId,
      directoryAdoptionFailures: [{
        homeServerIdentityId: preferredOtherHome.homeServerIdentityId,
        label: preferredOtherHomeLabel,
      }],
    });
    expect(harness.redemptionCount()).toBe(2);
    expect(harness.continueMachineAndService).toHaveBeenCalledOnce();
  });

  it('does not report Home entry when the post-focus machine/service continuation fails', async () => {
    const harness = await configureProductionJourney();
    const continuation = vi.fn(async () => ({ kind: 'failed' as const }));
    const result = runCliAccountServiceSetupEntry({
      endpoint: accountService.endpoint,
      promptInputFn: async () => 'k',
      promptSecretInputFn: async () => encodeBase64(new Uint8Array(32), 'base64url'),
      timeoutMs: 10_000,
      continueMachineAndService: continuation,
    });

    await harness.waitForApproval();
    await vi.advanceTimersByTimeAsync(1_250);

    await expect(result).resolves.toMatchObject({
      kind: 'failure',
      stage: 'enter',
      homeServerIdentityId: home.homeServerIdentityId,
      homeCredentialCommitted: true,
      recovery: 'retry_stage',
    });
    expect(continuation).toHaveBeenCalledWith(expect.objectContaining({
      homeServerIdentityId: home.homeServerIdentityId,
      profileId: expect.any(String),
    }));
  });

  it('rejects a public fallback after redemption before reconciling or committing the credential', async () => {
    const harness = await configureProductionJourney({ authenticatedObservationProvenance: 'public' });
    const result = runCliAccountServiceSetupEntry({
      endpoint: accountService.endpoint,
      promptInputFn: async () => 'k',
      promptSecretInputFn: async () => encodeBase64(new Uint8Array(32), 'base64url'),
      timeoutMs: 10_000,
      continueMachineAndService: harness.continueMachineAndService,
    });

    await harness.waitForApproval();
    await vi.advanceTimersByTimeAsync(1_250);

    await expect(result).resolves.toMatchObject({
      kind: 'failure',
      stage: 'enter',
      homeServerIdentityId: home.homeServerIdentityId,
      homeCredentialCommitted: false,
      recovery: 'retry_stage',
    });
    expect(writeCredentialsTokenOnlyForServerIdMock).not.toHaveBeenCalled();
    const persisted = (await listServerProfiles()).find(
      (profile) => profile.homeConnectionDescriptor?.homeServerIdentityId === home.homeServerIdentityId,
    );
    expect(persisted?.homeConnectionDescriptorAuthority).toBe('advisory');
  });

  it('retries a post-redemption observation failure with the same bounded invocation and commits once', async () => {
    const harness = await configureProductionJourney({
      authenticatedObservationProvenance: 'public',
      immediateRedemption: true,
    });
    const controller = new AbortController();
    const failed = await runCliAccountServiceSetupEntry({
      endpoint: accountService.endpoint,
      promptInputFn: async () => 'k',
      promptSecretInputFn: async () => encodeBase64(new Uint8Array(32), 'base64url'),
      signal: controller.signal,
      timeoutMs: 10_000,
      continueMachineAndService: harness.continueMachineAndService,
    });

    expect(failed).toMatchObject({
      kind: 'failure',
      stage: 'enter',
      homeServerIdentityId: home.homeServerIdentityId,
      homeCredentialCommitted: false,
      recovery: 'retry_stage',
      retry: expect.any(Function),
    });
    expect(harness.assertionRequestCount()).toBe(1);
    expect(harness.redemptionCount()).toBe(1);
    expect(writeCredentialsTokenOnlyForServerIdMock).not.toHaveBeenCalled();
    if (failed.kind !== 'failure' || !failed.retry) throw new Error('Expected post-redemption retry');

    harness.setAuthenticatedObservationProvenance('authenticated');
    const retried = await failed.retry();

    expect(retried).toMatchObject({
      kind: 'home_entered',
      homeServerIdentityId: home.homeServerIdentityId,
    });
    expect(harness.assertionRequestCount()).toBe(1);
    expect(harness.redemptionCount()).toBe(2);
    expect(harness.redeemedAssertions()[1]).toEqual(harness.redeemedAssertions()[0]);
    expect(writeCredentialsTokenOnlyForServerIdMock).toHaveBeenCalledOnce();
    expect(harness.continueMachineAndService).toHaveBeenCalledOnce();
  });

  it('does not re-enter a retained post-redemption invocation after caller cancellation', async () => {
    const harness = await configureProductionJourney({
      authenticatedObservationProvenance: 'public',
      immediateRedemption: true,
    });
    const controller = new AbortController();
    const failed = await runCliAccountServiceSetupEntry({
      endpoint: accountService.endpoint,
      promptInputFn: async () => 'k',
      promptSecretInputFn: async () => encodeBase64(new Uint8Array(32), 'base64url'),
      signal: controller.signal,
      timeoutMs: 10_000,
    });
    if (failed.kind !== 'failure' || !failed.retry) throw new Error('Expected post-redemption retry');

    controller.abort();
    await expect(failed.retry()).resolves.toEqual({ kind: 'cancelled' });
    expect(harness.assertionRequestCount()).toBe(1);
    expect(harness.redemptionCount()).toBe(1);
    expect(writeCredentialsTokenOnlyForServerIdMock).not.toHaveBeenCalled();
  });

  it('uses the exact self Home carrier for discovery, authentication, and Directory requests', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-account-service-self-carrier-'));
    roots.push(happyHomeDir);
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    reloadConfiguration();
    const descriptor = {
      v: 1 as const,
      homeServerIdentityId: accountService.serverIdentityId,
      canonicalServerUrl: accountService.canonicalServerUrl,
      revision: 1,
      endpoints: [{ kind: 'iroh' as const, endpointId: 'b'.repeat(64) }],
    };
    const runtimeOrigin = 'http://127.0.0.1:47831';
    acquireTerminalAuthEnrollmentRuntimeMock.mockResolvedValue({
      ok: true,
      runtime: {
        runtimeOrigin,
        carrier: 'iroh',
        authenticatedCredentialDestination: { kind: 'iroh', endpointId: 'b'.repeat(64) },
      },
      close: closeHomeTransportMock,
    });
    fetchServerFeaturesSnapshotMock.mockImplementation(async (request: Readonly<{ serverUrl: string }>) => {
      expect(request.serverUrl).toBe(runtimeOrigin);
      const ready = readyAccountServiceFeatures(accountService);
      return {
        ...ready,
        features: { ...ready.features, homeConnectionDescriptor: descriptor },
      };
    });
    authenticateCliAccountServiceMock.mockImplementation(async (_authInput, depsValue) => {
      const deps = depsValue as Readonly<{ request(path: string, init?: RequestInit): Promise<Response> }>;
      await deps.request('/v1/auth/probe');
      return { kind: 'authenticated', credential: { token: 'account-service-token' } };
    });
    const requestedUrls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (urlInput: string | URL | Request) => {
      const url = String(urlInput);
      requestedUrls.push(url);
      if (url.endsWith('/v1/auth/probe')) return Response.json({});
      if (url.endsWith('/v1/account-directory/me')) return Response.json(directoryAccountSummary());
      if (url.endsWith('/v1/account-directory/homes')) {
        return Response.json({ v: 1, homes: [], preferredHomeServerIdentityId: null });
      }
      return new Response(null, { status: 404 });
    }));
    promptMultipleChoiceMock.mockResolvedValueOnce('service');

    await expect(runCliAccountServiceSetupEntry({
      context: {
        kind: 'explicit',
        target: { kind: 'descriptor', descriptor, authority: 'current_connection' },
        policy: { v: 1, mode: 'self' },
      },
      promptInputFn: async () => 'k',
      promptSecretInputFn: async () => encodeBase64(new Uint8Array(32), 'base64url'),
      timeoutMs: 10_000,
    })).resolves.toEqual({
      kind: 'explicit_target_not_linked',
      homeServerIdentityId: descriptor.homeServerIdentityId,
    });

    expect(requestedUrls).toEqual([
      `${runtimeOrigin}/v1/auth/probe`,
      `${runtimeOrigin}/v1/account-directory/me`,
      `${runtimeOrigin}/v1/account-directory/homes`,
    ]);
    expect(requestedUrls.every((url) => !url.startsWith(accountService.endpoint))).toBe(true);
    expect(closeHomeTransportMock).toHaveBeenCalledOnce();
  });

  it('does not probe a named service when the exact Home policy disables it', async () => {
    await expect(runCliAccountServiceSetupEntry({
      context: {
        kind: 'explicit',
        target: { kind: 'descriptor', descriptor: home.connectionDescriptor, authority: 'current_connection' },
        policy: { v: 1, mode: 'disabled' },
      },
      timeoutMs: 10_000,
    })).resolves.toEqual({ kind: 'account_service_unavailable' });

    expect(fetchServerFeaturesSnapshotMock).not.toHaveBeenCalled();
    expect(acquireTerminalAuthEnrollmentRuntimeMock).not.toHaveBeenCalled();
    expect(authenticateCliAccountServiceMock).not.toHaveBeenCalled();
  });

  it('signs in directly to a private HTTP Home that is its own sign-in service', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-account-service-private-home-'));
    roots.push(happyHomeDir);
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    reloadConfiguration();
    const homeUrl = 'http://10.200.95.2:3005';
    const snapshot = readyAccountServiceFeatures({ ...accountService, canonicalServerUrl: homeUrl });
    fetchServerFeaturesSnapshotMock.mockResolvedValue({
      ...snapshot,
      features: { ...snapshot.features, signInService: { v: 1, mode: 'self' } },
    });

    await expect(runCliAccountServiceSetupEntry({
      context: {
        kind: 'explicit',
        target: { kind: 'https_url', url: homeUrl },
      },
      promptInputFn: async () => 'd',
    })).resolves.toEqual({ kind: 'direct_home_selected' });
    // A plain private address can't be a sign-in service, so there is nothing to choose.
    expect(promptMultipleChoiceMock).not.toHaveBeenCalled();
    expect(fetchCliHomeAuthEntryMock).toHaveBeenCalledWith(expect.objectContaining({ serverUrl: homeUrl, purpose: 'home' }));
    expect(authenticateCliAccountServiceMock).not.toHaveBeenCalled();
  });

  it('requires an explicit targeted choice before reading a valid stored service credential', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-account-service-target-choice-'));
    roots.push(happyHomeDir);
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    reloadConfiguration();
    const session = createCliAccountServiceSessionOwner({ happyHomeDir });
    await session.selectService(accountService);
    await session.replaceCredential({ service: accountService, credential: { token: 'stored-service-token' } });
    promptMultipleChoiceMock.mockResolvedValueOnce('direct');

    await expect(runCliAccountServiceSetupEntry({
      context: {
        kind: 'explicit',
        target: { kind: 'descriptor', descriptor: home.connectionDescriptor, authority: 'current_connection' },
        policy: {
          v: 1,
          mode: 'external',
          endpoint: accountService.endpoint,
          expectedServerIdentityId: accountService.serverIdentityId,
        },
      },
      promptInputFn: async () => 'd',
      timeoutMs: 10_000,
    })).resolves.toEqual({ kind: 'direct_home_selected' });

    expect(fetchServerFeaturesSnapshotMock).not.toHaveBeenCalled();
    expect(authenticateCliAccountServiceMock).not.toHaveBeenCalled();
  });

  it('derives an external service only from the exact Home policy and releases its carrier before probing it', async () => {
    const serviceEndpoint = 'https://accounts.home-policy.example.test';
    const observedEndpoints: string[] = [];
    acquireTerminalAuthEnrollmentRuntimeMock.mockResolvedValue({
      ok: true,
      runtime: {
        runtimeOrigin: home.canonicalServerUrl,
        carrier: 'https',
        authenticatedCredentialDestination: {
          kind: 'https',
          applicationUrl: home.canonicalServerUrl,
        },
      },
      close: closeHomeTransportMock,
    });
    fetchServerFeaturesSnapshotMock.mockImplementation(async (input: Readonly<{ serverUrl: string }>) => {
      observedEndpoints.push(input.serverUrl);
      if (input.serverUrl === home.canonicalServerUrl) {
        return {
          status: 'ready',
          provenance: 'authenticated',
          serverIdentityId: home.homeServerIdentityId,
          features: {
            features: {},
            capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: home.homeServerIdentityId } },
            homeConnectionDescriptor: home.connectionDescriptor,
            signInService: { v: 1, mode: 'external', endpoint: serviceEndpoint },
          },
        };
      }
      return { status: 'error', reason: 'network' };
    });
    promptMultipleChoiceMock.mockResolvedValueOnce('service');

    await expect(runCliAccountServiceSetupEntry({
      context: {
        kind: 'explicit',
        target: { kind: 'descriptor', descriptor: home.connectionDescriptor, authority: 'current_connection' },
      },
      promptInputFn: async () => 's',
      timeoutMs: 10_000,
    })).resolves.toEqual({ kind: 'account_service_unavailable' });

    expect(observedEndpoints).toEqual([home.canonicalServerUrl, serviceEndpoint]);
    expect(closeHomeTransportMock).toHaveBeenCalledOnce();
    expect(authenticateCliAccountServiceMock).not.toHaveBeenCalled();
  });

  it('does not replace the device-selected service when an exact Home offers another service', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-account-service-home-policy-selection-'));
    roots.push(happyHomeDir);
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    reloadConfiguration();
    const session = createCliAccountServiceSessionOwner({ happyHomeDir });
    await session.selectService(accountService);
    await session.replaceCredential({ service: accountService, credential: { token: 'device-service-token' } });
    const homeService = {
      ...accountService,
      endpoint: 'https://accounts.exact-home.example.test',
      canonicalServerUrl: 'https://canonical.accounts.exact-home.example.test',
      serverIdentityId: 'srv_exact_home_account_service',
    };
    fetchServerFeaturesSnapshotMock.mockResolvedValue(readyAccountServiceFeatures(homeService));
    authenticateCliAccountServiceMock.mockResolvedValue({
      kind: 'authenticated',
      credential: { token: 'transient-home-service-token' },
    });
    vi.stubGlobal('fetch', vi.fn(async (urlInput: string | URL | Request) => {
      const url = String(urlInput);
      if (url.endsWith('/v1/account-directory/me')) return Response.json(directoryAccountSummary());
      if (url.endsWith('/v1/account-directory/homes')) {
        return Response.json({ v: 1, homes: [], preferredHomeServerIdentityId: null });
      }
      return new Response(null, { status: 404 });
    }));
    promptMultipleChoiceMock.mockResolvedValueOnce('service');

    await expect(runCliAccountServiceSetupEntry({
      context: {
        kind: 'explicit',
        target: { kind: 'descriptor', descriptor: home.connectionDescriptor, authority: 'current_connection' },
        policy: {
          v: 1,
          mode: 'external',
          endpoint: homeService.endpoint,
          expectedServerIdentityId: homeService.serverIdentityId,
        },
      },
      promptInputFn: async () => 'k',
      promptSecretInputFn: async () => encodeBase64(new Uint8Array(32), 'base64url'),
      timeoutMs: 10_000,
    })).resolves.toEqual({
      kind: 'explicit_target_not_linked',
      homeServerIdentityId: home.homeServerIdentityId,
    });

    await expect(session.readSelection()).resolves.toEqual(accountServiceAuthority);
    await expect(session.readCredential(accountService)).resolves.toEqual({ token: 'device-service-token' });
  });

  it('reads the selected Home mode through its exact transport with only the Home bearer', async () => {
    const harness = await configureProductionJourney();
    const result = runCliAccountServiceSetupEntry({
      endpoint: accountService.endpoint,
      promptInputFn: async () => 'k',
      promptSecretInputFn: async () => encodeBase64(new Uint8Array(32), 'base64url'),
      timeoutMs: 10_000,
      continueMachineAndService: harness.continueMachineAndService,
    });
    await harness.waitForApproval();
    await vi.advanceTimersByTimeAsync(1_250);

    await expect(result).resolves.toMatchObject({ kind: 'home_entered' });
    expect(harness.modeRequests).toEqual([{
      url: `${home.canonicalServerUrl}/v1/account/encryption`,
      authorization: 'Bearer home-token',
      activeServerId: harness.activeServerIdBeforeJourney,
    }]);
  });

  it('enters the sole eligible Home even when it is offline and not preferred', async () => {
    const harness = await configureProductionJourney({ selection: 'sole' });
    const result = runCliAccountServiceSetupEntry({
      endpoint: accountService.endpoint,
      promptInputFn: async () => 'k',
      promptSecretInputFn: async () => encodeBase64(new Uint8Array(32), 'base64url'),
      timeoutMs: 10_000,
      continueMachineAndService: harness.continueMachineAndService,
    });
    await harness.waitForApproval();
    await vi.advanceTimersByTimeAsync(1_250);

    await expect(result).resolves.toMatchObject({
      kind: 'home_entered',
      homeServerIdentityId: home.homeServerIdentityId,
      selection: 'sole',
    });
  });

  it.each([
    { route: 'no kept address', urlOnly: false, admitted: false, publicOnly: false },
    { route: 'admitted kept address', urlOnly: false, admitted: true, publicOnly: false },
    { route: 'public-only kept address', urlOnly: false, admitted: false, publicOnly: true },
    { route: 'URL-only admitted kept address', urlOnly: true, admitted: true, publicOnly: false },
    { route: 'URL-only public-only kept address', urlOnly: true, admitted: false, publicOnly: true },
    { route: 'Directory adds a kept address absent from the exact profile', urlOnly: false, admitted: true, publicOnly: true },
    { route: 'Directory omits a kept address admitted by the exact profile', urlOnly: false, admitted: false, publicOnly: false, savedAdmitted: true },
    { route: 'URL-only kept address also listed by the exact Home', urlOnly: true, admitted: true, publicOnly: false, hasExactOwner: true },
  ])(
    'sets up one Directory Home with $route',
    async ({ urlOnly, admitted, publicOnly, savedAdmitted, hasExactOwner }) => {
      const gatewayUrl = home.canonicalServerUrl;
      const keptUrl = 'https://kept-home-a.example.test';
      const hasKeptAddress = admitted || publicOnly || savedAdmitted;
      const linkedHome: AccountDirectoryHomeEntryV1 = {
        ...home,
        connectionDescriptor: {
          ...home.connectionDescriptor,
          endpoints: [
            ...home.connectionDescriptor.endpoints,
            ...(admitted ? [{ kind: 'https' as const, url: keptUrl }] : []),
          ],
        },
      };
      const savedDescriptor = {
        ...home.connectionDescriptor,
        endpoints: [
          ...home.connectionDescriptor.endpoints,
          ...(savedAdmitted || (admitted && !publicOnly) ? [{ kind: 'https' as const, url: keptUrl }] : []),
        ],
      };
      const harness = await configureProductionJourney({
        linkedHome,
        ...(savedAdmitted ? { liveHome: { ...linkedHome, connectionDescriptor: savedDescriptor } } : {}),
        recommendService: true,
        selection: 'sole',
        immediateRedemption: true,
      });
      const { acquireTerminalAuthEnrollmentRuntime } = await vi.importActual<
        typeof import('@/auth/terminalAuthEnrollmentRuntime')
      >('@/auth/terminalAuthEnrollmentRuntime');
      acquireTerminalAuthEnrollmentRuntimeMock.mockImplementation(acquireTerminalAuthEnrollmentRuntime);

      const savedUrl = hasKeptAddress ? keptUrl : gatewayUrl;
      const saved = await addServerProfile({
        name: homeLabel, serverUrl: savedUrl, webappUrl: savedUrl, keepServerUrl: hasKeptAddress,
      });
      const exactProfile = hasExactOwner ? await addServerProfile({
        name: 'Existing Home A', serverUrl: gatewayUrl, webappUrl: gatewayUrl,
      }) : saved;
      if (!urlOnly || hasExactOwner) {
        await adoptServerProfileHomeConnectionDescriptor({
          descriptor: savedDescriptor, expectedProfileId: exactProfile.id, observation: 'exact',
        });
      }

      const { handleSetupCommand } = await import('@/cli/commands/setup');
      const serviceEntry = vi.fn(runCliAccountServiceSetupEntry);
      const previousExitCode = process.exitCode;
      process.exitCode = undefined;
      promptMultipleChoiceMock.mockResolvedValueOnce('service');
      try {
        const setup = handleSetupCommand(['--home', saved.id, '--skip-daemon', '--skip-providers'], {
          isInteractiveTerminalFn: () => true,
          promptInputFn: async () => '',
          listInstalledAgentIdsFn: async () => [],
          runAccountServiceHomeEntryFn: serviceEntry,
          runHappyCliStepFn: async () => 19,
        });
        if (publicOnly) {
          await expect(setup).rejects.toMatchObject({
            code: 'HOME_CREDENTIAL_DESTINATION_UNVERIFIED',
            gatewayUrl,
          });
          expect(harness.redemptionUrls).toEqual([]);
          await expect(readStoredCredentialCustodyForServerId(saved.id)).resolves.toBeNull();
          const profiles = await listServerProfiles();
          expect(profiles).toMatchObject([{ id: saved.id, serverUrl: keptUrl }]);
          if (urlOnly) expect(profiles[0]?.homeConnectionDescriptor).toBeUndefined();
          return;
        }
        await setup;
        if (savedAdmitted) {
          await expect(serviceEntry.mock.results[0]?.value).resolves.toMatchObject({ kind: 'destination_mismatch' });
          expect(harness.redemptionUrls).toEqual([]);
          await expect(readStoredCredentialCustodyForServerId(saved.id)).resolves.toBeNull();
          return;
        }
        expect(harness.redemptionUrls).toEqual([`${savedUrl}/v1/auth/home-login`]);
        await expect(serviceEntry.mock.results[0]?.value).resolves.toMatchObject({
          kind: 'home_entered', homeServerIdentityId: home.homeServerIdentityId, profileId: exactProfile.id, selection: 'explicit',
        });
        expect((await listServerProfiles()).map(({ id }) => id).sort()).toEqual(
          (hasExactOwner ? [saved.id, exactProfile.id] : [saved.id]).sort(),
        );
        if (hasExactOwner) {
          await expect(readStoredCredentialCustodyForServerId(saved.id)).resolves.toBeNull();
          await expect(readStoredCredentialCustodyForServerId(exactProfile.id)).resolves.toMatchObject({ token: 'home-token' });
        }
        expect(harness.modeRequests.map(({ url }) => url)).toEqual([`${savedUrl}/v1/account/encryption`]);
        expect(process.exitCode).toBeUndefined();
      } finally {
        process.exitCode = previousExitCode;
      }
    },
  );

  it('adopts a different Directory Home apart from the selected URL-only profile', async () => {
    const harness = await configureProductionJourney({
      linkedHome: home, recommendService: true, selection: 'other_only', immediateRedemption: true,
    });
    const keptUrl = 'https://kept-home-a.example.test';
    const saved = await addServerProfile({
      name: homeLabel, serverUrl: keptUrl, webappUrl: keptUrl, keepServerUrl: true,
    });
    const { acquireTerminalAuthEnrollmentRuntime } = await vi.importActual<
      typeof import('@/auth/terminalAuthEnrollmentRuntime')
    >('@/auth/terminalAuthEnrollmentRuntime');
    acquireTerminalAuthEnrollmentRuntimeMock.mockImplementation(acquireTerminalAuthEnrollmentRuntime);
    promptMultipleChoiceMock.mockResolvedValueOnce('service');

    const result = await runCliAccountServiceSetupEntry({
      context: { kind: 'selected', target: { kind: 'saved_profile', profileRef: saved.id } },
      intent: { kind: 'enter', target: { kind: 'explicit', homeServerIdentityId: preferredOtherHome.homeServerIdentityId } },
      promptInputFn: async () => 'k',
      promptSecretInputFn: async () => encodeBase64(new Uint8Array(32), 'base64url'),
      timeoutMs: 10_000,
      continueMachineAndService: harness.continueMachineAndService,
    });

    const profiles = await listServerProfiles();
    const other = profiles.find(({ homeConnectionDescriptor }) =>
      homeConnectionDescriptor?.homeServerIdentityId === preferredOtherHome.homeServerIdentityId);
    expect(other).toBeDefined();
    expect(result).toMatchObject({
      kind: 'home_entered', homeServerIdentityId: preferredOtherHome.homeServerIdentityId, profileId: other?.id,
    });
    expect(harness.redemptionUrls).toEqual([`${preferredOtherHome.canonicalServerUrl}/v1/auth/home-login`]);
    expect(profiles).toHaveLength(2);
    const retained = profiles.find(({ id }) => id === saved.id);
    expect(retained).toMatchObject({ serverUrl: keptUrl });
    expect(retained?.homeConnectionDescriptor).toBeUndefined();
    await expect(readStoredCredentialCustodyForServerId(saved.id)).resolves.toBeNull();
  });

  it('enters an explicit linked Home instead of the different preferred Home', async () => {
    const harness = await configureProductionJourney({ selection: 'explicit' });
    const result = runCliAccountServiceSetupEntry({
      endpoint: accountService.endpoint,
      intent: { kind: 'enter', target: { kind: 'explicit', homeServerIdentityId: home.homeServerIdentityId } },
      promptInputFn: async () => 'k',
      promptSecretInputFn: async () => encodeBase64(new Uint8Array(32), 'base64url'),
      timeoutMs: 10_000,
      continueMachineAndService: harness.continueMachineAndService,
    });
    await harness.waitForApproval();
    await vi.advanceTimersByTimeAsync(1_250);

    await expect(result).resolves.toMatchObject({
      kind: 'home_entered',
      homeServerIdentityId: home.homeServerIdentityId,
      selection: 'explicit',
    });
  });

  it.each([
    { target: 'typed', linked: true },
    { target: 'typed', linked: false },
    { target: 'saved', linked: true },
    { target: 'saved', linked: false },
  ] as const)('keeps the $target Home during service setup (linked: $linked)', async ({ target, linked }) => {
    const requests: string[] = [];
    await configureProductionJourney({
      selection: linked ? 'explicit' : 'other_only',
      recommendService: true,
      immediateRedemption: true,
      requests,
    });
    let args = ['--home-url', home.canonicalServerUrl];
    if (target === 'saved') {
      const saved = await addServerProfile({
        name: homeLabel, serverUrl: home.canonicalServerUrl, webappUrl: home.canonicalServerUrl, use: false,
      });
      args = ['--home', saved.id];
    }
    const { handleSetupCommand } = await import('@/cli/commands/setup');
    const serviceEntry = vi.fn(runCliAccountServiceSetupEntry);
    const previousExitCode = process.exitCode;
    process.exitCode = undefined;
    promptMultipleChoiceMock.mockResolvedValueOnce('service');
    try {
      await handleSetupCommand([...args, '--skip-daemon', '--skip-providers'], {
        isInteractiveTerminalFn: () => true,
        promptInputFn: async () => '',
        listInstalledAgentIdsFn: async () => [],
        runAccountServiceHomeEntryFn: serviceEntry,
        runHappyCliStepFn: async () => 19,
      });
      const serviceOutcome = await serviceEntry.mock.results[0]?.value;
      expect(requests.filter(path => path.endsWith('/login-assertion'))).toEqual(linked
        ? [`/v1/account-directory/homes/${home.homeServerIdentityId}/login-assertion`]
        : []);
      const profiles = await listServerProfiles();
      const otherProfile = profiles.find(profile =>
        profile.homeConnectionDescriptor?.homeServerIdentityId === preferredOtherHome.homeServerIdentityId);
      expect(otherProfile).toBeDefined();
      const { activeServerId } = await readSettings();
      expect(activeServerId).not.toBe(otherProfile!.id);
      await expect(readStoredCredentialCustodyForServerId(otherProfile!.id)).resolves.toBeNull();
      if (linked) {
        expect(serviceOutcome).toMatchObject({
          kind: 'home_entered', homeServerIdentityId: home.homeServerIdentityId, selection: 'explicit',
        });
        expect(profiles.find(profile => profile.id === activeServerId)?.homeConnectionDescriptor?.homeServerIdentityId)
          .toBe(home.homeServerIdentityId);
        expect(registerMachineWithAuthenticatedHomeRuntimeMock).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ runtimeOrigin: home.canonicalServerUrl }),
        );
        expect(process.exitCode).toBeUndefined();
      } else {
        expect(serviceOutcome).toEqual({
          kind: 'explicit_target_not_linked', homeServerIdentityId: home.homeServerIdentityId,
        });
        expect(registerMachineWithAuthenticatedHomeRuntimeMock).not.toHaveBeenCalled();
      }
    } finally {
      process.exitCode = previousExitCode;
    }
  });

  it.each([
    { signOut: 'confirmed', answerLost: false },
    { signOut: 'unavailable', answerLost: false },
    { signOut: 'confirmed', answerLost: true },
    { signOut: 'confirmed', answerLost: false, retryMaterial: true },
  ] as const)('connects the same Home terminal after creating an Account key ($signOut, lost answer $answerLost, retry $retryMaterial)', async (scenario) => {
    const { signOut, answerLost } = scenario;
    const retryMaterial = 'retryMaterial' in scenario;
    const homeToken = createJwtWithSub('account-1', 'restricted-home');
    const accountToken = createJwtWithSub('account-1', 'recovery-account');
    const challenge = {
      challengeId: 'fresh-account-key-challenge', nonce: 'bm9uY2U',
      audience: { origin: home.canonicalServerUrl, serverIdentityId: home.homeServerIdentityId },
      issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    let provisionedPublicKey: string | undefined;
    let keyQuestions = 0;
    const directoryToken = createJwtWithSub('account-1', 'directory');
    const enrollment = createDirectoryEnrollmentFixture(home.homeServerIdentityId, 'account-1', directoryToken);
    authenticateCliAccountServiceMock.mockImplementation(async (auth, deps) =>
      await authenticateCliAccountServiceActual.fn!(
        auth as Parameters<NonNullable<typeof authenticateCliAccountServiceActual.fn>>[0],
        deps as Parameters<NonNullable<typeof authenticateCliAccountServiceActual.fn>>[1],
      ));
    const harness = await configureProductionJourney({
      sameServiceProvision: true, directoryLabel: null, mode: 'e2ee', directoryEncryptionMode: 'e2ee', immediateRedemption: true, homeToken,
      ...(retryMaterial ? { modeStatus: 503 } : {}),
      directorySignIn(path, init) {
        if (path === '/v1/account/encryption' && init?.method === 'PATCH') return enrollment.request(init);
        if (path === '/v1/auth/account-directory/challenge') return Response.json(challenge);
        if (path === '/v1/auth/account-directory') {
          const body = JSON.parse(String(init?.body));
          if (body.requireExistingAccount) {
            keyQuestions += 1;
            // Unreachable at first, so the person sees the key and is asked to check again.
            if (keyQuestions === 1) throw new TypeError('fetch failed');
            if (body.proofSuite === 'ml-dsa-65') return Response.json({ error: 'Invalid signature' }, { status: 401 });
            expect(body.publicKey).toBe(provisionedPublicKey);
            return Response.json({ token: directoryToken });
          }
          provisionedPublicKey = body.publicKey;
          enrollment.created(body.publicKey);
          if (answerLost) throw new TypeError('fetch failed');
          return Response.json({ token: directoryToken });
        }
        return undefined;
      },
    });
    const signOutRequests: { url: string; authorization: unknown }[] = [];
    const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
      if (url.endsWith(ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1)) {
        signOutRequests.push({ url, authorization: config?.headers?.Authorization });
        if (signOut === 'unavailable') throw new Error('Sign-out transport unavailable');
        return { status: 200, data: { status: 'signed_out' } };
      }
      if (url === `${home.canonicalServerUrl}/v1/auth/challenge`) return { status: 200, data: challenge };
      if (url === `${home.canonicalServerUrl}/v1/auth`) {
        expect(provisionedPublicKey).toBeTruthy();
        expect(body).toMatchObject({ publicKey: provisionedPublicKey, requireExistingAccount: true });
        expect(body).not.toHaveProperty('credentialKind', 'terminal');
        if (body && typeof body === 'object' && 'proofSuite' in body && body.proofSuite === 'ml-dsa-65') return { status: 401, data: { error: 'Invalid signature' } };
        return { status: 200, data: { token: accountToken } };
      }
      return { status: 404, data: {} };
    });
    const get = vi.spyOn(axios, 'get').mockResolvedValue({ status: 404, data: {} });
    const promptSecretInputFn = vi.fn(async () => { throw new Error('No second recovery-key prompt expected'); });
    promptMultipleChoiceMock.mockResolvedValueOnce('key:provision:keyed');
    const output = captureConsoleText();
    try {
      const outcome = await runCliAccountServiceSetupEntry({
        endpoint: home.canonicalServerUrl, promptSecretInputFn,
        promptInputFn: async (question) => question.startsWith('Check again') ? 'y' : 'n',
        timeoutMs: 10_000, continueMachineAndService: harness.continueMachineAndService,
      });
      if (retryMaterial) {
        if (outcome.kind !== 'failure' || !outcome.retry) throw new Error('Expected material retry');
        harness.setModeStatus(200);
        const requestsBeforeRetry = post.mock.calls.length;
        await expect(outcome.retry()).resolves.toMatchObject({
          kind: 'home_material_required', profileId: outcome.profileId, homeServerIdentityId: home.homeServerIdentityId,
        });
        expect(post.mock.calls.slice(requestsBeforeRetry).map(([url]) => url)).not.toContain(`${home.canonicalServerUrl}/v1/auth/challenge`);
        expect(harness.redemptionCount()).toBe(1);
        return;
      }
      expect(outcome).toMatchObject({ kind: 'home_entered', homeServerIdentityId: home.homeServerIdentityId });
      if (outcome.kind !== 'home_entered') throw new Error('Expected the Home profile created by setup');
      expect(promptSecretInputFn).not.toHaveBeenCalled();
      expect(output.text().match(/Account recovery key:/gu)).toHaveLength(1);
      expect(keyQuestions).toBe(answerLost ? 3 : 0);
      expect(registerMachineWithAuthenticatedHomeRuntimeMock).toHaveBeenCalledWith(expect.objectContaining({
        credentials: { token: accountToken, encryption: expect.objectContaining({ type: 'dataKey' }) },
        runtimeOrigin: home.canonicalServerUrl,
      }));
      expect(await readStoredCredentialCustodyForServerId(outcome.profileId)).toMatchObject({
        token: accountToken, encryption: { type: 'dataKey' },
      });
      expect(harness.continueMachineAndService).toHaveBeenCalledWith({
        profileId: outcome.profileId, homeServerIdentityId: home.homeServerIdentityId,
      });
      expect(signOutRequests).toEqual([{
        url: `${home.canonicalServerUrl}${ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1}`,
        authorization: `Bearer ${homeToken}`,
      }]);
    } finally {
      output.restore();
      post.mockRestore();
      get.mockRestore();
    }
  });

  it('retains the Home bearer and returns material recovery for an E2EE Home without material', async () => {
    const harness = await configureProductionJourney({ mode: 'e2ee' });
    const result = runCliAccountServiceSetupEntry({
      endpoint: accountService.endpoint,
      promptInputFn: async () => 'k',
      promptSecretInputFn: async () => encodeBase64(new Uint8Array(32), 'base64url'),
      timeoutMs: 10_000,
      continueMachineAndService: harness.continueMachineAndService,
    });
    await harness.waitForApproval();
    await vi.advanceTimersByTimeAsync(1_250);

    await expect(result).resolves.toEqual({
      kind: 'home_material_required',
      homeServerIdentityId: home.homeServerIdentityId,
      profileId: expect.any(String),
      reason: 'missing_material',
    });
    expect(writeCredentialsTokenOnlyForServerIdMock).toHaveBeenCalledWith(expect.any(String), {
      token: 'home-token',
      encryption: null,
    });
    expect(registerMachineWithAuthenticatedHomeRuntimeMock).not.toHaveBeenCalled();
  });

  it.each([
    { mode: 'plain' as const, custody: 'historical' as const },
    { mode: 'e2ee' as const, custody: undefined },
  ])('preserves existing encryption material only for the same exact Home Account in $mode mode', async ({ mode, custody }) => {
    const oldToken = createJwtWithSub('account-a', 'old');
    const refreshedToken = createJwtWithSub('account-a', 'new');
    const harness = await configureProductionJourney({ mode, homeToken: refreshedToken });
    const adopted = await adoptServerProfileHomeConnectionDescriptor({
      descriptor: home.connectionDescriptor,
      suggestedName: homeLabel,
      observation: 'exact',
    });
    const serverDir = join(process.env.HAPPIER_HOME_DIR!, 'servers', adopted.profile.id);
    await mkdir(serverDir, { recursive: true });
    await writeFile(join(serverDir, 'access.key'), JSON.stringify({
      token: oldToken,
      secret: encodeBase64(new Uint8Array(32).fill(7)),
      ...(custody ? { custody } : {}),
    }));
    const result = runCliAccountServiceSetupEntry({
      endpoint: accountService.endpoint,
      promptInputFn: async () => 'k',
      promptSecretInputFn: async () => encodeBase64(new Uint8Array(32), 'base64url'),
      timeoutMs: 10_000,
      continueMachineAndService: harness.continueMachineAndService,
    });
    await harness.waitForApproval();
    await vi.advanceTimersByTimeAsync(1_250);

    await expect(result).resolves.toMatchObject({ kind: 'home_entered' });
    const persistence = await import('@/persistence');
    expect(await persistence.readStoredCredentialCustodyForServerId(adopted.profile.id)).toMatchObject({
      token: refreshedToken, encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) },
      ...(custody ? { accountE2eeCustody: custody } : {}),
    });
    expect(writeCredentialsTokenOnlyForServerIdMock).toHaveBeenCalledWith(adopted.profile.id, {
      token: refreshedToken,
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) },
      ...(custody ? { accountE2eeCustody: custody } : {}),
    });
  });

  it('rejects inconsistent same-Account data-key material before machine registration', async () => {
    const oldToken = createJwtWithSub('account-a', 'old');
    const refreshedToken = createJwtWithSub('account-a', 'new');
    const machineKey = new Uint8Array(32).fill(7);
    const mismatchedPublicKey = new Uint8Array(32).fill(9);
    const harness = await configureProductionJourney({ mode: 'e2ee', homeToken: refreshedToken });
    const adopted = await adoptServerProfileHomeConnectionDescriptor({
      descriptor: home.connectionDescriptor,
      suggestedName: homeLabel,
      observation: 'exact',
    });
    const serverDir = join(process.env.HAPPIER_HOME_DIR!, 'servers', adopted.profile.id);
    await mkdir(serverDir, { recursive: true });
    await writeFile(join(serverDir, 'access.key'), JSON.stringify({
      token: oldToken,
      encryption: {
        publicKey: encodeBase64(mismatchedPublicKey),
        machineKey: encodeBase64(machineKey),
      },
    }));
    const result = runCliAccountServiceSetupEntry({
      endpoint: accountService.endpoint,
      promptInputFn: async () => 'k',
      promptSecretInputFn: async () => encodeBase64(new Uint8Array(32), 'base64url'),
      timeoutMs: 10_000,
    });
    await harness.waitForApproval();
    await vi.advanceTimersByTimeAsync(1_250);

    await expect(result).resolves.toEqual({
      kind: 'home_material_required',
      homeServerIdentityId: home.homeServerIdentityId,
      profileId: adopted.profile.id,
      reason: 'invalid_material',
    });
    expect(writeCredentialsTokenOnlyForServerIdMock).toHaveBeenCalledWith(adopted.profile.id, {
      token: refreshedToken,
      encryption: { type: 'dataKey', publicKey: mismatchedPublicKey, machineKey },
    });
    expect(registerMachineWithAuthenticatedHomeRuntimeMock).not.toHaveBeenCalled();
  });

  it.each([
    ['plain', 'no terminal'],
    ['e2ee', 'no terminal'],
    ['plain', 'decline'],
    ['e2ee', 'decline'],
    ['plain', 'accept'],
    ['e2ee', 'accept'],
    ['plain', 'sign-in changed'],
    ['plain', 'accept after renewal'],
  ] as const)('protects the saved %s Home sign-in when a different Account returns (%s)', async (mode, choice) => {
    const incumbent = createJwtWithSub('account-a', 'incumbent', 'sign-in-a');
    const issued = createJwtWithSub('account-b', 'issued');
    const later = createJwtWithSub('account-c', 'later');
    const accepted = choice === 'accept' || choice === 'accept after renewal';
    const expectedToken = accepted ? issued : choice === 'sign-in changed' ? later : incumbent;
    const onHomeLogout = vi.fn<(token: string | null) => void>();
    const harness = await configureProductionJourney({
      mode, homeToken: issued, immediateRedemption: true, onHomeLogout,
    });
    const { profile } = await adoptServerProfileHomeConnectionDescriptor({
      descriptor: home.connectionDescriptor, suggestedName: homeLabel, observation: 'exact',
    });
    const { useServerProfile } = await import('@/server/serverProfiles');
    await useServerProfile(profile.id);
    const serverDir = join(process.env.HAPPIER_HOME_DIR!, 'servers', profile.id);
    await mkdir(serverDir, { recursive: true });
    const credentialPath = join(serverDir, 'access.key');
    const key = new Uint8Array(32).fill(9);
    await writeFile(credentialPath, JSON.stringify({
      token: incumbent,
      ...(mode === 'e2ee' ? { secret: encodeBase64(key) } : {}),
    }));

    const prompt = vi.fn(async () => {
      if (choice === 'sign-in changed') await writeCredentialsTokenOnly({ token: later });
      if (choice === 'accept after renewal') await writeCredentialsTokenOnly({ token: createJwtWithSub('account-a', 'renewed', 'sign-in-a') });
      return choice === 'decline' ? 'no' : 'yes';
    });
    const restoreTty = setStdioTtyForTest({ stdin: choice !== 'no terminal', stdout: choice !== 'no terminal' });
    try {
      const result = await runCliAccountServiceSetupEntry({
        endpoint: accountService.endpoint,
        ...(choice === 'no terminal' ? {} : { promptInputFn: prompt }),
        continueMachineAndService: harness.continueMachineAndService,
      });

      if (accepted) {
        expect(result).toMatchObject(mode === 'e2ee'
          ? { kind: 'home_material_required', reason: 'invalid_material' }
          : { kind: 'home_entered' });
        expect(onHomeLogout).not.toHaveBeenCalled();
      } else {
        expect(result).toMatchObject(choice === 'decline' ? { kind: 'cancelled' } : { kind: 'invalid_arguments' });
        if (result.kind === 'invalid_arguments') expect(result.message).toContain(
          choice === 'no terminal' ? 'auth logout' : 'The saved sign-in changed.');
        expect(onHomeLogout).toHaveBeenCalledExactlyOnceWith(`Bearer ${issued}`);
        expect(harness.modeRequests).toHaveLength(0);
        expect(registerMachineWithAuthenticatedHomeRuntimeMock).not.toHaveBeenCalled();
      }
      expect(prompt).toHaveBeenCalledTimes(choice === 'no terminal' ? 0 : 1);
      const current = await readStoredCredentialCustodyForServerId(profile.id);
      expect(current?.token === expectedToken).toBe(true);
      expect(current?.encryption).toEqual(mode === 'e2ee' && !accepted ? { type: 'legacy', secret: key } : null);
    } finally {
      restoreTty();
    }
  });

  it('continues once after retrying material readiness even if releasing the Home connection fails', async () => {
    const harness = await configureProductionJourney({ modeStatus: 503 });
    const result = runCliAccountServiceSetupEntry({
      endpoint: accountService.endpoint,
      promptInputFn: async () => 'k',
      promptSecretInputFn: async () => encodeBase64(new Uint8Array(32), 'base64url'),
      timeoutMs: 10_000,
      continueMachineAndService: harness.continueMachineAndService,
    });
    await harness.waitForApproval();
    await vi.advanceTimersByTimeAsync(1_250);

    const failed = await result;
    expect(failed).toMatchObject({
      kind: 'failure',
      stage: 'material',
      homeServerIdentityId: home.homeServerIdentityId,
      homeCredentialCommitted: true,
      recovery: 'retry_stage',
    });
    expect(writeCredentialsTokenOnlyForServerIdMock).toHaveBeenCalledWith(expect.any(String), {
      token: 'home-token',
      encryption: null,
    });
    expect(registerMachineWithAuthenticatedHomeRuntimeMock).not.toHaveBeenCalled();
    expect(harness.continueMachineAndService).not.toHaveBeenCalled();

    harness.setModeStatus(200);
    if (failed.kind !== 'failure' || !failed.retry) throw new Error('Expected material retry continuation');
    const acquisitionsBeforeRetry = acquireTerminalAuthEnrollmentRuntimeMock.mock.calls.length;
    closeHomeTransportMock.mockRejectedValueOnce(new Error('Home connection close failed'));
    const retried = await failed.retry();
    expect(acquireTerminalAuthEnrollmentRuntimeMock).toHaveBeenCalledTimes(acquisitionsBeforeRetry + 1);
    expect(harness.modeRequests).toHaveLength(2);
    expect(harness.continueMachineAndService).toHaveBeenCalledTimes(1);
    expect(harness.continueMachineAndService).toHaveBeenCalledWith(expect.objectContaining({
      homeServerIdentityId: home.homeServerIdentityId,
      profileId: expect.any(String),
    }));
    expect(retried).toMatchObject({
      kind: 'home_entered',
      homeServerIdentityId: home.homeServerIdentityId,
      profileId: (failed as { profileId?: string }).profileId,
    });
    expect(harness.redemptionCount()).toBe(2);
    expect(registerMachineWithAuthenticatedHomeRuntimeMock).toHaveBeenCalledOnce();
  });

  it.each(['unavailable', 'cancelled'] as const)('resumes the committed Home when the next carrier acquisition is %s', async (outage) => {
    const caller = new AbortController();
    const harness = await configureProductionJourney({ modeStatus: 503, immediateRedemption: true });
    const first = await runCliAccountServiceSetupEntry({
      endpoint: accountService.endpoint,
      signal: caller.signal,
      continueMachineAndService: harness.continueMachineAndService,
    });
    if (first.kind !== 'failure' || !first.retry) throw new Error('Expected material retry');
    let retrySignal: AbortSignal | undefined;
    if (outage === 'cancelled') {
      acquireTerminalAuthEnrollmentRuntimeMock.mockImplementationOnce(async (_target, _preferred, attemptSignal: AbortSignal) => {
        caller.abort();
        retrySignal = attemptSignal;
        return { ok: false, error: new DOMException('Aborted', 'AbortError') };
      });
      await expect(first.retry()).resolves.toEqual({ kind: 'cancelled' });
      expect(retrySignal?.aborted).toBe(true);
      expect(harness.modeRequests).toHaveLength(1);
      expect(harness.continueMachineAndService).not.toHaveBeenCalled();
      return;
    }
    acquireTerminalAuthEnrollmentRuntimeMock.mockResolvedValueOnce({ ok: false, error: new TypeError('Home temporarily unavailable') });
    const second = await first.retry();
    expect(second).toMatchObject({
      kind: 'failure', stage: 'material', profileId: first.profileId,
      homeServerIdentityId: first.homeServerIdentityId, homeCredentialCommitted: true,
    });
    if (second.kind !== 'failure' || !second.retry) throw new Error('Expected another material retry');
    harness.setModeStatus(200);
    await expect(second.retry()).resolves.toMatchObject({ kind: 'home_entered', profileId: first.profileId });
    expect(harness.assertionRequestCount()).toBe(1);
    expect(harness.redemptionCount()).toBe(1);
    expect(harness.continueMachineAndService).toHaveBeenCalledExactlyOnceWith({
      homeServerIdentityId: first.homeServerIdentityId, profileId: first.profileId,
    });
  });

  it('returns the continuation outcome instead of home_entered when material retry continuation fails', async () => {
    const harness = await configureProductionJourney({ modeStatus: 503 });
    harness.continueMachineAndService.mockResolvedValueOnce({ kind: 'failed' as const });
    const result = runCliAccountServiceSetupEntry({
      endpoint: accountService.endpoint,
      promptInputFn: async () => 'k',
      promptSecretInputFn: async () => encodeBase64(new Uint8Array(32), 'base64url'),
      timeoutMs: 10_000,
      continueMachineAndService: harness.continueMachineAndService,
    });
    await harness.waitForApproval();
    await vi.advanceTimersByTimeAsync(1_250);

    const failed = await result;
    expect(failed).toMatchObject({ kind: 'failure', stage: 'material', homeCredentialCommitted: true });
    expect(harness.continueMachineAndService).not.toHaveBeenCalled();

    harness.setModeStatus(200);
    if (failed.kind !== 'failure' || !failed.retry) throw new Error('Expected material retry continuation');
    await expect(failed.retry()).resolves.toMatchObject({
      kind: 'failure',
      stage: 'enter',
      homeServerIdentityId: home.homeServerIdentityId,
      homeCredentialCommitted: true,
      recovery: 'retry_stage',
    });
    expect(harness.continueMachineAndService).toHaveBeenCalledTimes(1);
  });

  it('maps a selected Home mode transport exception to material recovery after credential commitment', async () => {
    const harness = await configureProductionJourney({ modeTransportFailure: true });
    const result = runCliAccountServiceSetupEntry({
      endpoint: accountService.endpoint,
      promptInputFn: async () => 'k',
      promptSecretInputFn: async () => encodeBase64(new Uint8Array(32), 'base64url'),
      timeoutMs: 10_000,
    });
    await harness.waitForApproval();
    await vi.advanceTimersByTimeAsync(1_250);

    await expect(result).resolves.toMatchObject({
      kind: 'failure',
      stage: 'material',
      homeCredentialCommitted: true,
      recovery: 'retry_stage',
    });
    expect(writeCredentialsTokenOnlyForServerIdMock).toHaveBeenCalledWith(expect.any(String), {
      token: 'home-token',
      encryption: null,
    });
    expect(registerMachineWithAuthenticatedHomeRuntimeMock).not.toHaveBeenCalled();
  });

  it('keeps material retry recovery for a Home chosen from the directory chooser', async () => {
    const harness = await configureProductionJourney({ selection: 'chooser', modeTransportFailure: true });
    promptMultipleChoiceMock.mockImplementation(async (message: string) => (
      message.startsWith('Choose a Home') ? home.homeServerIdentityId : 'key:login:keyed'
    ));
    try {
      const result = runCliAccountServiceSetupEntry({
        endpoint: accountService.endpoint,
        promptInputFn: async () => 'k',
        promptSecretInputFn: async () => encodeBase64(new Uint8Array(32), 'base64url'),
        timeoutMs: 10_000,
      });
      await harness.waitForApproval();
      await vi.advanceTimersByTimeAsync(1_250);

      await expect(result).resolves.toMatchObject({
        kind: 'failure',
        stage: 'material',
        homeServerIdentityId: home.homeServerIdentityId,
        homeCredentialCommitted: true,
        recovery: 'retry_stage',
      });
      expect(promptMultipleChoiceMock.mock.calls.some(([message]) => String(message).startsWith('Choose a Home'))).toBe(true);
      expect(writeCredentialsTokenOnlyForServerIdMock).toHaveBeenCalledWith(expect.any(String), {
        token: 'home-token',
        encryption: null,
      });
    } finally {
      promptMultipleChoiceMock.mockImplementation(async () => 'key:login:keyed');
    }
  });

  it('keeps committed material recovery when a chooser-selected Home fails before approval', async () => {
    const harness = await configureProductionJourney({ selection: 'chooser', immediateRedemption: true, modeStatus: 503 });
    promptMultipleChoiceMock.mockImplementation(async (message: string) => (
      message.startsWith('Choose a Home') ? home.homeServerIdentityId : 'key:login:keyed'
    ));
    try {
      const result = runCliAccountServiceSetupEntry({
        endpoint: accountService.endpoint,
        promptInputFn: async () => 'k',
        promptSecretInputFn: async () => encodeBase64(new Uint8Array(32), 'base64url'),
        timeoutMs: 10_000,
        continueMachineAndService: harness.continueMachineAndService,
      });
      await vi.advanceTimersByTimeAsync(1_250);

      const failed = await result;
      expect(failed).toMatchObject({
        kind: 'failure',
        stage: 'material',
        homeServerIdentityId: home.homeServerIdentityId,
        homeCredentialCommitted: true,
        recovery: 'retry_stage',
      });
      expect(promptMultipleChoiceMock.mock.calls.some(([message]) => String(message).startsWith('Choose a Home'))).toBe(true);
      expect(writeCredentialsTokenOnlyForServerIdMock).toHaveBeenCalledWith(expect.any(String), {
        token: 'home-token',
        encryption: null,
      });
      expect(harness.continueMachineAndService).not.toHaveBeenCalled();

      harness.setModeStatus(200);
      if (failed.kind !== 'failure' || !failed.retry) throw new Error('Expected material retry continuation');
      await expect(failed.retry()).resolves.toMatchObject({
        kind: 'home_entered',
        homeServerIdentityId: home.homeServerIdentityId,
      });
      expect(harness.continueMachineAndService).toHaveBeenCalledTimes(1);
    } finally {
      promptMultipleChoiceMock.mockImplementation(async () => 'key:login:keyed');
    }
  });

  it('preserves a valid Home credential when machine registration must be retried', async () => {
    registerMachineWithAuthenticatedHomeRuntimeMock.mockRejectedValueOnce(new Error('registration unavailable'));
    const harness = await configureProductionJourney();
    const result = runCliAccountServiceSetupEntry({
      endpoint: accountService.endpoint,
      promptInputFn: async () => 'k',
      promptSecretInputFn: async () => encodeBase64(new Uint8Array(32), 'base64url'),
      timeoutMs: 10_000,
    });
    await harness.waitForApproval();
    await vi.advanceTimersByTimeAsync(1_250);

    await expect(result).resolves.toMatchObject({
      kind: 'failure',
      stage: 'enter',
      homeCredentialCommitted: true,
      recovery: 'retry_stage',
    });
    expect(writeCredentialsTokenOnlyForServerIdMock).toHaveBeenCalledOnce();
  });

  it('shows planet activity while the selected Account Service journey is pending and clears it on cancellation', async () => {
    const harness = await configureProductionJourney();
    const controller = new AbortController();
    const restoreStdio = setStdioTtyForTest({ stdin: false, stdout: true });
    const restoreStderr = setStderrTtyForTest(true);
    vi.stubEnv('TERM', 'xterm-256color');
    vi.stubEnv('NO_COLOR', '1');
    vi.stubEnv('HAPPIER_NO_ANIMATION', '');
    const output = captureConsoleText();
    try {
      const result = runCliAccountServiceSetupEntry({
        endpoint: accountService.endpoint,
        promptInputFn: async () => 'k',
        promptSecretInputFn: async () => encodeBase64(new Uint8Array(32), 'base64url'),
        signal: controller.signal,
        timeoutMs: 10_000,
      });

      await harness.waitForApproval();
      expect(output.text()).toContain('Signing in and finding linked Homes');

      controller.abort();
      await expect(result).resolves.toEqual({ kind: 'cancelled' });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      output.restore();
      restoreStderr();
      restoreStdio();
    }
  });

  it('keeps redirected Account Service activity linear and free of terminal controls', async () => {
    const harness = await configureProductionJourney();
    const controller = new AbortController();
    const restoreStdio = setStdioTtyForTest({ stdin: false, stdout: false });
    const restoreStderr = setStderrTtyForTest(false);
    const output = captureConsoleText();
    try {
      const result = runCliAccountServiceSetupEntry({
        endpoint: accountService.endpoint,
        promptInputFn: async () => 'k',
        promptSecretInputFn: async () => encodeBase64(new Uint8Array(32), 'base64url'),
        signal: controller.signal,
        timeoutMs: 10_000,
      });

      await harness.waitForApproval();
      expect(output.text()).toContain('- [..] Signing in and finding linked Homes');
      expect(output.text()).not.toMatch(/[\x1b\r]/u);

      controller.abort();
      await expect(result).resolves.toEqual({ kind: 'cancelled' });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      output.restore();
      restoreStderr();
      restoreStdio();
    }
  });

  it('does not commit an enrolled Home credential when authenticated reconciliation is stale', async () => {
    const harness = await configureProductionJourney();
    const newerDescriptor = {
      ...home.connectionDescriptor,
      revision: home.connectionDescriptor.revision + 1,
      endpoints: [{ kind: 'https' as const, url: 'https://newer-home-a.example.test' }],
    };
    const existing = await adoptServerProfileHomeConnectionDescriptor({
      descriptor: newerDescriptor,
      suggestedName: homeLabel,
      observation: 'exact',
    });

    const result = runCliAccountServiceSetupEntry({
      endpoint: accountService.endpoint,
      promptInputFn: async () => 'k',
      promptSecretInputFn: async () => encodeBase64(new Uint8Array(32), 'base64url'),
      timeoutMs: 10_000,
    });
    await harness.waitForApproval();
    await vi.advanceTimersByTimeAsync(1_250);

    await expect(result).resolves.toMatchObject({
      kind: 'failure',
      stage: 'enter',
      homeServerIdentityId: home.homeServerIdentityId,
      homeCredentialCommitted: false,
      recovery: 'retry_stage',
      retry: expect.any(Function),
    });
    expect(writeCredentialsTokenOnlyForServerIdMock).not.toHaveBeenCalled();
    expect(authAndSetupMachineIfNeededMock).not.toHaveBeenCalled();
    const retained = (await listServerProfiles()).find((profile) => profile.id === existing.profile.id);
    expect(retained).toMatchObject({
      homeConnectionDescriptorAuthority: 'exact',
      homeConnectionDescriptor: newerDescriptor,
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cancels approval polling without redeeming or committing a late Home credential', async () => {
    const harness = await configureProductionJourney();
    const controller = new AbortController();
    const result = runCliAccountServiceSetupEntry({
      endpoint: accountService.endpoint,
      promptInputFn: async () => 'k',
      promptSecretInputFn: async () => encodeBase64(new Uint8Array(32), 'base64url'),
      signal: controller.signal,
      timeoutMs: 10_000,
    });
    await harness.waitForApproval();
    controller.abort();

    await expect(result).resolves.toEqual({ kind: 'cancelled' });
    expect(harness.redemptionCount()).toBe(1);
    expect(writeCredentialsTokenOnlyForServerIdMock).not.toHaveBeenCalled();
    expect(authAndSetupMachineIfNeededMock).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('binds resumed approval work to the resume signal at the Home transport boundary', async () => {
    const harness = await configureProductionJourney();
    const initialAttempt = new AbortController();
    const resumedAttempt = new AbortController();
    let resolveBoundaryStarted!: () => void;
    const boundaryStarted = new Promise<void>((resolve) => { resolveBoundaryStarted = resolve; });
    let observedBoundarySignal: AbortSignal | undefined;
    let releaseBoundary: (() => void) | undefined;
    let acquisitionCount = 0;
    const opened = {
      ok: true as const,
      runtime: {
        runtimeOrigin: home.canonicalServerUrl,
        authenticatedCredentialDestination: {
          kind: 'https' as const,
          applicationUrl: home.canonicalServerUrl,
        },
      },
      close: closeHomeTransportMock,
    };
    acquireTerminalAuthEnrollmentRuntimeMock.mockImplementation(async (
      _descriptor: unknown,
      _preferredTransport: unknown,
      boundarySignal?: AbortSignal,
    ) => {
      acquisitionCount += 1;
      if (acquisitionCount === 1) return opened;
      observedBoundarySignal = boundarySignal;
      return await new Promise((resolve) => {
        const finish = (): void => resolve({
          ok: false as const,
          error: new DOMException('Aborted', 'AbortError'),
        });
        boundarySignal?.addEventListener('abort', finish, { once: true });
        releaseBoundary = (): void => resolve(opened);
        resolveBoundaryStarted();
      });
    });
    runCliAccountServiceHomeEntryMock.mockImplementationOnce(async (input, ports) => {
      if (!input.existingAuthentication) throw new Error('stored Account Service authentication expected');
      const first = await ports.runDirectoryJourney({
        target: input.existingAuthentication.target,
        credential: input.existingAuthentication.credential,
        signal: initialAttempt.signal,
      });
      if (first.kind !== 'awaiting_approval') throw new Error('approval continuation expected');
      return await first.resume({ signal: resumedAttempt.signal });
    });

    const result = runCliAccountServiceSetupEntry({
      endpoint: accountService.endpoint,
      promptInputFn: async () => 'k',
      promptSecretInputFn: async () => encodeBase64(new Uint8Array(32), 'base64url'),
    });
    await harness.waitForApproval();
    await boundaryStarted;
    resumedAttempt.abort();
    releaseBoundary?.();

    expect(observedBoundarySignal).toBe(resumedAttempt.signal);
    await expect(result).resolves.toEqual({ kind: 'cancelled' });
    expect(harness.redemptionCount()).toBe(1);
    expect(writeCredentialsTokenOnlyForServerIdMock).not.toHaveBeenCalled();
  });

  it('times out approval polling without a second redemption or Home credential commit', async () => {
    const harness = await configureProductionJourney();
    const result = runCliAccountServiceSetupEntry({
      endpoint: accountService.endpoint,
      promptInputFn: async () => 'k',
      promptSecretInputFn: async () => encodeBase64(new Uint8Array(32), 'base64url'),
      timeoutMs: 10,
    });

    await harness.waitForApproval();
    await vi.advanceTimersByTimeAsync(10);

    await expect(result).resolves.toEqual({ kind: 'timed_out' });
    expect(harness.redemptionCount()).toBe(1);
    expect(writeCredentialsTokenOnlyForServerIdMock).not.toHaveBeenCalled();
    expect(authAndSetupMachineIfNeededMock).not.toHaveBeenCalled();
  });

  it('rejects a selected method that the Account Service did not advertise before authentication', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-account-service-method-selection-'));
    roots.push(happyHomeDir);
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    reloadConfiguration();
    fetchServerFeaturesSnapshotMock.mockResolvedValue({
      status: 'ready',
      provenance: 'authenticated',
      serverIdentityId: accountService.serverIdentityId,
      features: {
        features: {},
        capabilities: {
          accountDirectory: {
            version: 1,
            homeDirectory: true,
            homeEnrollment: true,
            deviceApproval: true,
            homeLoginAssertion: {
              keyId: 'a'.repeat(64),
              publicKeyBase64Url: 'A'.repeat(2603),
            },
          },
          server: { canonicalServerUrl: accountService.canonicalServerUrl },
          ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: accountService.serverIdentityId },
          auth: {
            methods: [{ id: 'github', actions: [{ id: 'provision', enabled: true, mode: 'keyed' }] }],
            keyChallenge: { v2: false },
          },
          oauth: { providers: { github: { configured: true, enabled: true } } },
        },
      },
    });
    const secretPrompt = vi.fn(async () => encodeBase64(new Uint8Array(32), 'base64url'));

    await expect(runCliAccountServiceSetupEntry({
      endpoint: accountService.endpoint,
      promptInputFn: async () => 'k',
      promptSecretInputFn: secretPrompt,
      timeoutMs: 10_000,
    })).resolves.toEqual({ kind: 'cancelled' });

    expect(secretPrompt).not.toHaveBeenCalled();
    expect(authenticateCliAccountServiceMock).not.toHaveBeenCalled();
  });

  it('presents only catalog-admitted Account Service tuples with their verified display names', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-account-service-method-presentation-'));
    roots.push(happyHomeDir);
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    reloadConfiguration();
    fetchServerFeaturesSnapshotMock.mockResolvedValue({
      status: 'ready',
      provenance: 'authenticated',
      serverIdentityId: accountService.serverIdentityId,
      features: {
        features: {},
        capabilities: {
          accountDirectory: {
            version: 1,
            homeDirectory: true,
            homeEnrollment: true,
            deviceApproval: true,
            homeLoginAssertion: {
              keyId: 'a'.repeat(64),
              publicKeyBase64Url: 'A'.repeat(2603),
            },
          },
          server: { canonicalServerUrl: accountService.canonicalServerUrl },
          ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: accountService.serverIdentityId },
          auth: {
            methods: [
              {
                id: 'github',
                actions: [
                  { id: 'login', enabled: true, mode: 'keyless' },
                  { id: 'provision', enabled: true, mode: 'keyed' },
                  { id: 'provision', enabled: true, mode: 'keyless' },
                ],
                ui: { displayName: 'GitHub Enterprise' },
              },
              { id: 'key_challenge', actions: [{ id: 'login', enabled: true, mode: 'keyed' }] },
              { id: 'google', actions: [{ id: 'login', enabled: true, mode: 'keyless' }], ui: { displayName: 'Google Workspace' } },
              { id: 'mtls', actions: [{ id: 'provision', enabled: true, mode: 'keyless' }], ui: { displayName: 'Home certificate' } },
            ],
            keyChallenge: { v2: false },
          },
          oauth: { providers: { github: { configured: true, enabled: true } } },
        },
      },
    });
    authenticateCliAccountServiceMock.mockResolvedValue({ kind: 'failed' });
    promptMultipleChoiceMock.mockImplementationOnce(async (message: string) => {
      expect(message).toContain('Continue with GitHub Enterprise');
      expect(message).toContain('New here? Continue with GitHub Enterprise (with end-to-end encryption)');
      expect(message).toContain('New here? Continue with GitHub Enterprise (without encryption)');
      expect(message).toContain('Use an account key');
      expect(message).toContain('Continue with Google Workspace');
      expect(message.indexOf('Continue with GitHub Enterprise')).toBeLessThan(message.indexOf('Use an account key'));
      expect(message.indexOf('Use an account key')).toBeLessThan(message.indexOf('Continue with Google Workspace'));
      expect(message).not.toContain('Home certificate');
      return 'provider:github:login:keyless';
    });

    await expect(runCliAccountServiceSetupEntry({
      endpoint: accountService.endpoint,
      promptInputFn: async () => '',
      timeoutMs: 10_000,
    })).resolves.toEqual({ kind: 'failed' });

    expect(authenticateCliAccountServiceMock).toHaveBeenCalledWith(
      expect.objectContaining({
        method: { kind: 'provider', providerId: 'github', action: 'login', mode: 'keyless' },
      }),
      expect.anything(),
    );
  });

  it('routes the catalog key-provision tuple without asking for an existing recovery key', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-account-service-key-provision-'));
    roots.push(happyHomeDir);
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    reloadConfiguration();
    fetchServerFeaturesSnapshotMock.mockResolvedValue(
      readyAccountServiceFeatures(accountService, accountService.serverIdentityId, 'provision'),
    );
    authenticateCliAccountServiceMock.mockResolvedValue({ kind: 'failed' });
    const promptSecretInputFn = vi.fn(async () => encodeBase64(new Uint8Array(32), 'base64url'));
    promptMultipleChoiceMock.mockImplementationOnce(async (message: string) => {
      expect(message).toContain('New here? Create an account key');
      return 'key:provision:keyed';
    });

    await expect(runCliAccountServiceSetupEntry({
      endpoint: accountService.endpoint,
      promptInputFn: async () => '',
      promptSecretInputFn,
      timeoutMs: 10_000,
    })).resolves.toEqual({ kind: 'failed' });

    expect(promptSecretInputFn).not.toHaveBeenCalled();
    expect(authenticateCliAccountServiceMock).toHaveBeenCalledWith(
      expect.objectContaining({ method: { kind: 'key', action: 'provision', mode: 'keyed' } }),
      expect.anything(),
    );
  });

  it('reuses the persisted custom Account Service when setup supplies no explicit override', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-account-service-persisted-selection-'));
    roots.push(happyHomeDir);
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    reloadConfiguration();
    const session = createCliAccountServiceSessionOwner({ happyHomeDir });
    const previouslyAdvertisedService = {
      ...accountService,
      advertisedMethods: {
        keyLoginAvailable: false,
        oauthProviderIds: ['github'],
        preferredProvisionProviderId: 'github',
      },
    } as const;
    await session.selectService(previouslyAdvertisedService);
    await session.replaceCredential({
      service: previouslyAdvertisedService,
      credential: { token: 'account-service-token' },
    });

    const observedEndpoints: string[] = [];
    fetchServerFeaturesSnapshotMock.mockImplementation(async (input: Readonly<{ serverUrl: string }>) => {
      observedEndpoints.push(input.serverUrl);
      if (input.serverUrl === accountService.endpoint) return readyAccountServiceFeatures(accountService);
      throw new Error(`Unexpected Account Service contact: ${input.serverUrl}`);
    });
    const requestedUrls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (urlInput: string | URL | Request) => {
      const url = String(urlInput);
      requestedUrls.push(url);
      if (url.endsWith('/v1/account-directory/me')) return Response.json(directoryAccountSummary());
      if (url.endsWith('/v1/account-directory/homes')) {
        return Response.json({ v: 1, homes: [], preferredHomeServerIdentityId: null });
      }
      return new Response(null, { status: 404 });
    }));

    await expect(runCliAccountServiceSetupEntry({
      promptInputFn: async () => 'k',
      promptSecretInputFn: async () => encodeBase64(new Uint8Array(32), 'base64url'),
      timeoutMs: 10_000,
    })).resolves.toMatchObject({ kind: 'account_connected_no_homes' });

    expect(observedEndpoints).toEqual([accountService.endpoint]);
    expect(requestedUrls).not.toEqual([]);
    expect(requestedUrls.every((url) => url.startsWith(`${accountService.endpoint}/`))).toBe(true);
    await expect(session.readSelection()).resolves.toEqual(accountServiceAuthority);
  });

  it('validates and reuses a stored restricted credential before prompting for an auth method', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-account-service-session-reuse-'));
    roots.push(happyHomeDir);
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    reloadConfiguration();
    const session = createCliAccountServiceSessionOwner({ happyHomeDir });
    await session.selectService(accountService);
    await session.replaceCredential({
      service: accountService,
      credential: { token: 'account-service-token' },
    });

    fetchServerFeaturesSnapshotMock.mockResolvedValue(readyAccountServiceFeatures(accountService));
    const promptInputFn = vi.fn(async () => 'k');
    const promptSecretInputFn = vi.fn(async () => encodeBase64(new Uint8Array(32), 'base64url'));
    vi.stubGlobal('fetch', vi.fn(async (urlInput: string | URL | Request) => {
      const url = String(urlInput);
      if (url.endsWith('/v1/account-directory/me')) return Response.json(directoryAccountSummary());
      if (url.endsWith('/v1/account-directory/homes')) {
        return Response.json({ v: 1, homes: [], preferredHomeServerIdentityId: null });
      }
      return new Response(null, { status: 404 });
    }));

    await expect(runCliAccountServiceSetupEntry({
      promptInputFn,
      promptSecretInputFn,
      timeoutMs: 10_000,
    })).resolves.toMatchObject({ kind: 'account_connected_no_homes' });

    expect(promptMultipleChoiceMock).not.toHaveBeenCalled();
    expect(promptInputFn).not.toHaveBeenCalled();
    expect(promptSecretInputFn).not.toHaveBeenCalled();
    expect(authenticateCliAccountServiceMock).not.toHaveBeenCalled();
    await expect(session.readSelection()).resolves.toEqual(accountServiceAuthority);
    await expect(session.readCredential(accountService)).resolves.toEqual({
      token: 'account-service-token',
    });
  });

  it('carries the chosen service from an encrypted browser return into account-key sign-in', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-account-service-browser-return-'));
    roots.push(happyHomeDir);
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    reloadConfiguration();
    const ready = readyAccountServiceFeatures(accountService);
    fetchServerFeaturesSnapshotMock.mockResolvedValue({
      ...ready,
      features: { ...ready.features, capabilities: {
        ...ready.features.capabilities,
        auth: { ...ready.features.capabilities.auth, methods: [
          { id: 'github', actions: [{ id: 'login', enabled: true, mode: 'keyless' }] },
          ...ready.features.capabilities.auth.methods,
        ] },
        oauth: { providers: { github: { configured: true, enabled: true } } },
      } },
    });
    promptMultipleChoiceMock.mockResolvedValueOnce('provider:github:login:keyless');
    const requests: URL[] = [];
    const keyToken = createJwtWithSub('account-1', 'account-key-sign-in');
    vi.stubGlobal('fetch', async (input: string | URL | Request) => {
      const url = new URL(input instanceof Request ? input.url : input);
      requests.push(url);
      if (url.pathname === '/v1/auth/external/github/params') {
        return Response.json({
          url: 'https://provider.example.test/authorize',
          purpose: 'account_directory', credentialTarget: 'account_directory',
          endpointUrl: accountService.endpoint, endpointServerIdentityId: accountService.serverIdentityId,
          canonicalServerUrl: accountService.canonicalServerUrl,
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        });
      }
      if (url.pathname === '/v1/auth/external/github/finalize-keyless') {
        return Response.json({ error: 'keyed-authentication-required' }, { status: 403 });
      }
      if (url.pathname === '/v1/auth/account-directory/challenge') {
        return Response.json({
          challengeId: 'directory-challenge', nonce: 'bm9uY2U',
          audience: { origin: accountService.endpoint, serverIdentityId: accountService.serverIdentityId },
          issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
        });
      }
      if (url.pathname === '/v1/auth/account-directory') return Response.json({ token: keyToken });
      if (url.pathname === '/v1/account-directory/me') return Response.json(directoryAccountSummary('e2ee'));
      return new Response(null, { status: 404 });
    });
    const authenticate = authenticateCliAccountServiceActual.fn!;
    const authenticateWithBrowser: Parameters<typeof authenticateCliAccountServiceMock.mockImplementationOnce>[0] = (input, deps) => authenticate(
      input as Parameters<typeof authenticate>[0],
      {
        ...(deps as Parameters<typeof authenticate>[1]),
        runBrowserCallback: async ({ expected, resolveAuthorizationUrl }) => {
          await resolveAuthorizationUrl('http://127.0.0.1:34567');
          return { pending: 'browser-return', ...expected };
        },
      },
    );

    authenticateCliAccountServiceMock.mockImplementationOnce(authenticateWithBrowser).mockImplementationOnce(authenticateWithBrowser);

    const options = {
      stopAfter: 'sign_in' as const,
      promptInputFn: async () => '',
      builtInNoTargetDefault: { endpoint: 'https://default.example.test' },
      timeoutMs: 10_000,
    };
    const result = await runCliAccountServiceSetupEntry({ ...options, endpoint: accountService.endpoint });
    expect(result).toEqual({ kind: 'key_required', service: {
      endpoint: accountService.endpoint, expectedServerIdentityId: accountService.serverIdentityId,
    } });
    if (result.kind !== 'key_required') throw new Error('Missing recovery destination');
    promptMultipleChoiceMock.mockResolvedValueOnce('key:login:keyed');
    await expect(runCliAccountServiceSetupEntry({
      ...options,
      ...result.service,
      promptSecretInputFn: async () => formatRecoveryKey(new Uint8Array(32).fill(13)),
    })).resolves.toEqual({ kind: 'signed_in', endpoint: accountService.endpoint });
    expect([...new Set(requests.map(({ origin }) => origin))]).toEqual([accountService.endpoint]);
    expect(requests.map(({ pathname }) => pathname)).toContain('/v1/auth/account-directory');
    const session = createCliAccountServiceSessionOwner({ happyHomeDir });
    await expect(session.readSelection()).resolves.toEqual(accountServiceAuthority);
    await expect(session.readCredential(accountService)).resolves.toMatchObject({ token: keyToken });
  });

  it('stores the OAuth refresh handoff in the selected Account Service session', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-account-service-oauth-refresh-'));
    roots.push(happyHomeDir);
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    reloadConfiguration();
    const session = createCliAccountServiceSessionOwner({ happyHomeDir });
    const issuedToken = createJwtWithSub('account-1', 'legacy-account-service-sign-in');
    const renewedToken = createJwtWithSub('account-1', 'renewed');
    const ready = readyAccountServiceFeatures(accountService);
    fetchServerFeaturesSnapshotMock.mockResolvedValue({
      ...ready,
      features: { ...ready.features, capabilities: {
        ...ready.features.capabilities,
        auth: { methods: [{ id: 'github', actions: [{ id: 'login', enabled: true, mode: 'keyless' }] }], keyChallenge: { v2: true } },
        oauth: { providers: { github: { configured: true, enabled: true } } },
      } },
    });
    promptMultipleChoiceMock.mockResolvedValueOnce('provider:github:login:keyless');
    authenticateCliAccountServiceMock.mockResolvedValue({ kind: 'authenticated', credential: { token: issuedToken } });
    const fetchMock = vi.fn(async (urlInput: string | URL | Request, init?: RequestInit) => {
      if (String(urlInput).endsWith('/v1/auth/refresh/bootstrap')) {
        expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${issuedToken}`);
        return Response.json({ token: renewedToken, refreshCredential: 'opaque-refresh-credential' });
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(runCliAccountServiceSetupEntry({
      endpoint: accountService.endpoint,
      stopAfter: 'sign_in',
      promptInputFn: async () => '1',
      timeoutMs: 10_000,
    })).resolves.toEqual({ kind: 'signed_in', endpoint: accountService.endpoint });
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/v1/auth/refresh/bootstrap'), expect.anything());
    await expect(session.readCredential(accountService)).resolves.toEqual({
      token: renewedToken, refreshCredential: 'opaque-refresh-credential',
    });
  });

  it('renews a stored Account Service refresh credential before directory validation', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-account-service-oauth-renew-'));
    roots.push(happyHomeDir);
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    reloadConfiguration();
    const session = createCliAccountServiceSessionOwner({ happyHomeDir });
    await session.selectService(accountService);
    const expiringToken = [
      'header', Buffer.from(JSON.stringify({ sub: 'account-1', sid: 'sign-in-1', exp: Math.floor(nowMs / 1000) - 45 * 24 * 60 * 60 })).toString('base64url'), 'signature',
    ].join('.');
    const renewedToken = createJwtWithSub('account-1', 'renewed');
    await session.replaceCredential({ service: accountService, credential: {
      token: expiringToken, refreshCredential: 'old-refresh-credential',
    } });
    fetchServerFeaturesSnapshotMock.mockResolvedValue(readyAccountServiceFeatures(accountService));
    const fetchMock = vi.fn(async (urlInput: string | URL | Request, init?: RequestInit) => {
      const url = String(urlInput);
      if (url.endsWith('/v1/auth/refresh-credential')) {
        expect(JSON.parse(String(init?.body))).toEqual({ refreshCredential: 'old-refresh-credential' });
        return Response.json({ token: renewedToken, refreshCredential: 'new-refresh-credential' });
      }
      if (url.endsWith('/v1/account-directory/me')) {
        return new Headers(init?.headers).get('Authorization') === `Bearer ${renewedToken}`
          ? Response.json(directoryAccountSummary()) : new Response(null, { status: 401 });
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(runCliAccountServiceSetupEntry({ stopAfter: 'sign_in', timeoutMs: 10_000 }))
      .resolves.toEqual({ kind: 'signed_in', endpoint: accountService.endpoint });
    expect(authenticateCliAccountServiceMock).not.toHaveBeenCalled();
    await expect(session.readCredential(accountService)).resolves.toEqual({
      token: renewedToken, refreshCredential: 'new-refresh-credential',
    });
  });

  it('keeps the stored Account Service refresh credential when renewal is temporarily unavailable', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-account-service-oauth-offline-'));
    roots.push(happyHomeDir);
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    reloadConfiguration();
    const session = createCliAccountServiceSessionOwner({ happyHomeDir });
    await session.selectService(accountService);
    const expiredToken = [
      'header', Buffer.from(JSON.stringify({ sub: 'account-1', sid: 'sign-in-1', exp: Math.floor(nowMs / 1000) - 60 })).toString('base64url'), 'signature',
    ].join('.');
    const credential = { token: expiredToken, refreshCredential: 'retryable-refresh-credential' };
    await session.replaceCredential({ service: accountService, credential });
    fetchServerFeaturesSnapshotMock.mockResolvedValue(readyAccountServiceFeatures(accountService));
    vi.stubGlobal('fetch', vi.fn(async (urlInput: string | URL | Request) =>
      String(urlInput).endsWith('/v1/auth/refresh-credential')
        ? new Response(null, { status: 503 })
        : new Response(null, { status: 401 })));

    await expect(runCliAccountServiceSetupEntry({ stopAfter: 'sign_in', timeoutMs: 10_000 }))
      .resolves.toEqual({ kind: 'account_service_unavailable' });
    await expect(session.readCredential(accountService)).resolves.toEqual(credential);
  });

  it('cancels Account Service renewal without discarding the stored credential', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-account-service-oauth-abort-'));
    roots.push(happyHomeDir);
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    reloadConfiguration();
    const session = createCliAccountServiceSessionOwner({ happyHomeDir });
    await session.selectService(accountService);
    const credential = {
      token: ['header', Buffer.from(JSON.stringify({ sub: 'account-1', exp: Math.floor(nowMs / 1000) - 60 })).toString('base64url'), 'signature'].join('.'),
      refreshCredential: 'retryable-refresh-credential',
    };
    await session.replaceCredential({ service: accountService, credential });
    fetchServerFeaturesSnapshotMock.mockResolvedValue(readyAccountServiceFeatures(accountService));
    const controller = new AbortController();
    vi.stubGlobal('fetch', vi.fn(async (urlInput: string | URL | Request) => {
      if (String(urlInput).endsWith('/v1/auth/refresh-credential')) {
        controller.abort();
        throw new DOMException('Aborted', 'AbortError');
      }
      return new Response(null, { status: 401 });
    }));

    await expect(runCliAccountServiceSetupEntry({ stopAfter: 'sign_in', timeoutMs: 10_000, signal: controller.signal }))
      .resolves.toEqual({ kind: 'cancelled' });
    await expect(session.readCredential(accountService)).resolves.toEqual(credential);
  });

  it('returns exact-Home recovery when an explicit Home is not linked instead of substituting a preferred Home', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-account-service-explicit-missing-'));
    roots.push(happyHomeDir);
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    reloadConfiguration();
    const session = createCliAccountServiceSessionOwner({ happyHomeDir });
    await session.selectService(accountService);
    await session.replaceCredential({ service: accountService, credential: { token: 'account-service-token' } });
    fetchServerFeaturesSnapshotMock.mockResolvedValue(readyAccountServiceFeatures(accountService));
    vi.stubGlobal('fetch', vi.fn(async (urlInput: string | URL | Request) => {
      const url = String(urlInput);
      if (url.endsWith('/v1/account-directory/me')) return Response.json(directoryAccountSummary());
      if (url.endsWith('/v1/account-directory/homes')) {
        return Response.json({ v: 1, homes: [home], preferredHomeServerIdentityId: home.homeServerIdentityId });
      }
      return new Response(null, { status: 404 });
    }));

    await expect(runCliAccountServiceSetupEntry({
      intent: { kind: 'enter', target: { kind: 'explicit', homeServerIdentityId: 'srv_missing_home' } },
      timeoutMs: 10_000,
    })).resolves.toEqual({
      kind: 'explicit_target_not_linked',
      homeServerIdentityId: 'srv_missing_home',
    });
    expect(acquireTerminalAuthEnrollmentRuntimeMock).not.toHaveBeenCalled();
  });

  it('uses the existing method flow only after a stored credential is definitively rejected', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-account-service-session-replacement-'));
    roots.push(happyHomeDir);
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    reloadConfiguration();
    const session = createCliAccountServiceSessionOwner({ happyHomeDir });
    await session.selectService(accountService);
    await session.replaceCredential({
      service: accountService,
      credential: { token: 'rejected-account-service-token' },
    });

    fetchServerFeaturesSnapshotMock.mockResolvedValue(readyAccountServiceFeatures(accountService));
    authenticateCliAccountServiceMock.mockResolvedValue({
      kind: 'authenticated',
      credential: { token: 'replacement-account-service-token' },
    });
    const promptInputFn = vi.fn(async () => 'k');
    const promptSecretInputFn = vi.fn(async () => encodeBase64(new Uint8Array(32), 'base64url'));
    vi.stubGlobal('fetch', vi.fn(async (urlInput: string | URL | Request, init?: RequestInit) => {
      const url = String(urlInput);
      if (url.endsWith('/v1/account-directory/me')) {
        return new Headers(init?.headers).get('Authorization') === 'Bearer rejected-account-service-token'
          ? Response.json({ error: 'invalid_token' }, { status: 401 })
          : Response.json(directoryAccountSummary());
      }
      if (url.endsWith('/v1/account-directory/homes')) {
        return Response.json({ v: 1, homes: [], preferredHomeServerIdentityId: null });
      }
      return new Response(null, { status: 404 });
    }));

    await expect(runCliAccountServiceSetupEntry({
      promptInputFn,
      promptSecretInputFn,
      timeoutMs: 10_000,
    })).resolves.toMatchObject({ kind: 'account_connected_no_homes' });

    expect(promptMultipleChoiceMock).toHaveBeenCalledOnce();
    expect(promptSecretInputFn).toHaveBeenCalledOnce();
    expect(authenticateCliAccountServiceMock).toHaveBeenCalledOnce();
    await expect(session.readCredential(accountService)).resolves.toEqual({
      token: 'replacement-account-service-token',
    });
  });

  it('signs in and stops before the Home directory when only sign-in is requested', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-account-service-sign-in-only-'));
    roots.push(happyHomeDir);
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    reloadConfiguration();
    const activeServerIdBefore = configuration.activeServerId;
    const session = createCliAccountServiceSessionOwner({ happyHomeDir });

    fetchServerFeaturesSnapshotMock.mockResolvedValue(readyAccountServiceFeatures(accountService));
    authenticateCliAccountServiceMock.mockResolvedValue({
      kind: 'authenticated',
      credential: { token: 'signed-in-account-service-token' },
    });
    const fetchMock = vi.fn(async (urlInput: string | URL | Request) => {
      const url = String(urlInput);
      // A sole preferred Home is linked: a journey that kept going would enter and focus it.
      if (url.endsWith('/v1/account-directory/homes')) {
        return Response.json({ v: 1, homes: [home], preferredHomeServerIdentityId: home.homeServerIdentityId });
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(runCliAccountServiceSetupEntry({
      endpoint: accountService.endpoint,
      stopAfter: 'sign_in',
      promptInputFn: async () => 'k',
      promptSecretInputFn: async () => encodeBase64(new Uint8Array(32), 'base64url'),
      timeoutMs: 10_000,
    })).resolves.toEqual({ kind: 'signed_in', endpoint: accountService.endpoint });

    expect(fetchMock.mock.calls.map(([url]) => String(url)))
      .not.toContainEqual(expect.stringContaining('/v1/account-directory/homes'));
    expect(configuration.activeServerId).toBe(activeServerIdBefore);
    await expect(session.readSelection()).resolves.toEqual(accountServiceAuthority);
    await expect(session.readCredential(accountService)).resolves.toEqual({
      token: 'signed-in-account-service-token',
    });
  });

  it('retains a stored restricted credential when validation is temporarily unavailable', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-account-service-session-unavailable-'));
    roots.push(happyHomeDir);
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    reloadConfiguration();
    const session = createCliAccountServiceSessionOwner({ happyHomeDir });
    await session.selectService(accountService);
    await session.replaceCredential({
      service: accountService,
      credential: { token: 'retained-account-service-token' },
    });

    fetchServerFeaturesSnapshotMock.mockResolvedValue(readyAccountServiceFeatures(accountService));
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 503 })));

    await expect(runCliAccountServiceSetupEntry({
      promptInputFn: async () => 'k',
      promptSecretInputFn: async () => encodeBase64(new Uint8Array(32), 'base64url'),
      timeoutMs: 10_000,
    })).resolves.toEqual({ kind: 'account_service_unavailable' });

    expect(promptMultipleChoiceMock).not.toHaveBeenCalled();
    expect(authenticateCliAccountServiceMock).not.toHaveBeenCalled();
    await expect(session.readCredential(accountService)).resolves.toEqual({
      token: 'retained-account-service-token',
    });
  });

  it('keeps an unavailable persisted Account Service selected without contacting Cloud', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-account-service-persisted-unavailable-'));
    roots.push(happyHomeDir);
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    reloadConfiguration();
    const session = createCliAccountServiceSessionOwner({ happyHomeDir });
    await session.selectService(accountService);

    const observedEndpoints: string[] = [];
    fetchServerFeaturesSnapshotMock.mockImplementation(async (input: Readonly<{ serverUrl: string }>) => {
      observedEndpoints.push(input.serverUrl);
      return { status: 'error' as const, reason: 'network' as const };
    });

    await expect(runCliAccountServiceSetupEntry({
      promptInputFn: async () => 'k',
      timeoutMs: 10_000,
    })).resolves.toEqual({ kind: 'account_service_unavailable' });

    expect(observedEndpoints).toEqual([accountService.endpoint]);
    await expect(session.readSelection()).resolves.toEqual(accountServiceAuthority);
  });

  it('uses the build-owned Account Service default injected by setup composition', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-account-service-default-selection-'));
    roots.push(happyHomeDir);
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    reloadConfiguration();

    const observedEndpoints: string[] = [];
    fetchServerFeaturesSnapshotMock.mockImplementation(async (input: Readonly<{ serverUrl: string }>) => {
      observedEndpoints.push(input.serverUrl);
      return { status: 'error' as const, reason: 'network' as const };
    });

    await expect(runCliAccountServiceSetupEntry({
      builtInNoTargetDefault: { endpoint: 'https://api.happier.dev' },
      promptInputFn: async () => 'k',
      timeoutMs: 10_000,
    })).resolves.toEqual({ kind: 'account_service_unavailable' });

    expect(observedEndpoints).toEqual(['https://api.happier.dev']);
  });

  it('returns the canonical cancellation outcome when caller aborts Account Service discovery', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-account-service-policy-cancel-'));
    roots.push(happyHomeDir);
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    reloadConfiguration();
    const controller = new AbortController();
    fetchServerFeaturesSnapshotMock.mockImplementation(async () => {
      controller.abort();
      return { status: 'error' as const, reason: 'timeout' as const };
    });
    await expect(runCliAccountServiceSetupEntry({
      endpoint: accountService.endpoint,
      promptInputFn: async () => 'k',
      signal: controller.signal,
      timeoutMs: 10_000,
    })).resolves.toEqual({ kind: 'cancelled' });
  });

  it('fails closed when the persisted Account Service endpoint presents another identity', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-account-service-persisted-identity-'));
    roots.push(happyHomeDir);
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    reloadConfiguration();
    const session = createCliAccountServiceSessionOwner({ happyHomeDir });
    await session.selectService(accountService);

    fetchServerFeaturesSnapshotMock.mockResolvedValue(
      readyAccountServiceFeatures(accountService, 'srv_another_account_service'),
    );

    await expect(runCliAccountServiceSetupEntry({
      promptInputFn: async () => 'k',
      timeoutMs: 10_000,
    })).resolves.toEqual({ kind: 'identity_mismatch' });

    await expect(session.readSelection()).resolves.toEqual(accountServiceAuthority);
  });

  it('uses the contextual auth-entry catalog instead of the incomplete feature projection', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-account-service-auth-entry-'));
    roots.push(happyHomeDir);
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    reloadConfiguration();
    fetchServerFeaturesSnapshotMock.mockResolvedValue(readyAccountServiceFeatures(accountService, undefined, 'provision'));
    fetchCliHomeAuthEntryMock.mockResolvedValue({
      kind: 'ready',
      projection: {
        v: 1,
        scope: { kind: 'home' },
        state: 'ready',
        actions: [{
          kind: 'authenticate',
          methodId: 'key_challenge',
          action: 'login',
          mode: 'keyed',
          origin: 'home',
          presentation: { displayName: 'Account key' },
        }],
        autoRedirect: null,
      },
    });
    authenticateCliAccountServiceMock.mockResolvedValue({ kind: 'failed' });

    await expect(runCliAccountServiceSetupEntry({
      endpoint: accountService.endpoint,
      promptInputFn: async () => 'k',
      promptSecretInputFn: async () => encodeBase64(new Uint8Array(32), 'base64url'),
      timeoutMs: 10_000,
    })).resolves.toEqual({ kind: 'failed' });

    expect(authenticateCliAccountServiceMock).toHaveBeenCalledWith(
      expect.objectContaining({ method: { kind: 'key', action: 'login', mode: 'keyed' } }),
      expect.anything(),
    );
  });

  it('starts the published Directory certificate action when signed out by expiry, but pauses after deliberate sign-out', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-account-service-certificate-entry-'));
    roots.push(happyHomeDir);
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    reloadConfiguration();
    const session = createCliAccountServiceSessionOwner({ happyHomeDir });
    await session.selectService(accountService);
    await session.rejectCredential(accountService);
    fetchServerFeaturesSnapshotMock.mockResolvedValue(readyAccountServiceFeatures(accountService));
    fetchCliHomeAuthEntryMock.mockResolvedValue({
      kind: 'ready',
      projection: {
        v: 1, scope: { kind: 'home' }, state: 'ready',
        actions: [{ kind: 'authenticate', origin: 'home', methodId: 'mtls', action: 'login', mode: 'keyed', presentation: { displayName: 'Certificate' } }],
        autoRedirect: { methodId: 'mtls', action: 'login', mode: 'keyed' },
      },
    });
    authenticateCliAccountServiceMock.mockResolvedValue({ kind: 'identity_mismatch' });

    const headless = { endpoint: accountService.endpoint, stopAfter: 'sign_in' as const, timeoutMs: 10_000 };
    await expect(runCliAccountServiceSetupEntry(headless)).resolves.toEqual({ kind: 'cancelled' });
    expect(authenticateCliAccountServiceMock).not.toHaveBeenCalled();
    const input = { ...headless, promptInputFn: async () => 'x' };
    await expect(runCliAccountServiceSetupEntry(input)).resolves.toEqual({ kind: 'identity_mismatch' });
    expect(authenticateCliAccountServiceMock).toHaveBeenCalledWith(
      expect.objectContaining({ method: { kind: 'certificate', action: 'login', mode: 'keyed' } }),
      expect.anything(),
    );

    authenticateCliAccountServiceMock.mockClear();
    await session.logout();
    promptMultipleChoiceMock.mockResolvedValueOnce('cancel');
    await expect(runCliAccountServiceSetupEntry(input)).resolves.toEqual({ kind: 'cancelled' });
    expect(authenticateCliAccountServiceMock).not.toHaveBeenCalled();
  });

  it('lets the person select the advertised certificate after the service automatic provider refuses', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-account-service-auto-provider-'));
    roots.push(happyHomeDir);
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    reloadConfiguration();
    fetchServerFeaturesSnapshotMock.mockResolvedValue(readyAccountServiceFeatures(accountService));
    const action = { methodId: 'company', action: 'login', mode: 'keyless' } as const;
    fetchCliHomeAuthEntryMock.mockResolvedValue({
      kind: 'ready',
      projection: {
        v: 1, scope: { kind: 'home' }, state: 'ready', autoRedirect: action,
        actions: [
          { ...action, kind: 'authenticate', origin: 'home', presentation: { displayName: 'Company', providerKind: 'oidc' } },
          { ...action, methodId: 'mtls', kind: 'authenticate', origin: 'home', presentation: { displayName: 'Certificate' } },
        ],
      },
    });
    const requested: unknown[] = [];
    authenticateCliAccountServiceMock.mockImplementation(async (request) => {
      const { method } = request as Parameters<typeof import('./cliAccountServiceAuth').authenticateCliAccountService>[0];
      requested.push(method);
      return method.kind === 'provider' ? { kind: 'account_service_unavailable' } : { kind: 'identity_mismatch' };
    });
    promptMultipleChoiceMock.mockResolvedValueOnce('certificate:login:keyless');
    await expect(runCliAccountServiceSetupEntry({
      endpoint: accountService.endpoint, stopAfter: 'sign_in', promptInputFn: async () => 'c', timeoutMs: 10_000,
    })).resolves.toEqual({ kind: 'identity_mismatch' });
    expect(requested).toEqual([
      { kind: 'provider', providerId: 'company', action: 'login', mode: 'keyless' },
      { kind: 'certificate', action: 'login', mode: 'keyless' },
    ]);
  });

  it('does not downgrade to feature methods when auth-entry fails with a supported-endpoint error', async () => {
    fetchServerFeaturesSnapshotMock.mockResolvedValue(readyAccountServiceFeatures(accountService));
    fetchCliHomeAuthEntryMock.mockResolvedValue({ kind: 'unavailable' });

    await expect(runCliAccountServiceSetupEntry({
      endpoint: accountService.endpoint,
      promptInputFn: async () => 'k',
      timeoutMs: 10_000,
    })).resolves.toEqual({ kind: 'account_service_unavailable' });
    expect(authenticateCliAccountServiceMock).not.toHaveBeenCalled();
  });
});

describe('CLI named-account key login accepts the displayed recovery-key form', () => {
  afterEach(async () => {
    promptMultipleChoiceMock.mockClear();
    authenticateCliAccountServiceMock.mockReset();
    authenticateCliAccountServiceMock.mockImplementation(async () => ({ kind: 'failed' }));
    fetchServerFeaturesSnapshotMock.mockReset();
    fetchCliHomeAuthEntryMock.mockReset().mockResolvedValue({ kind: 'unsupported' });
    vi.unstubAllGlobals();
    if (originalHome === undefined) delete process.env.HAPPIER_HOME_DIR;
    else process.env.HAPPIER_HOME_DIR = originalHome;
    reloadConfiguration();
    await Promise.all(roots.splice(0).map(async (root) => await rm(root, { recursive: true, force: true })));
  });

  it.each([undefined, 'sign_in'] as const)('refuses a recovery key on a Restricted Machine (stopAfter=%s)', async (stopAfter) => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-account-service-restricted-key-'));
    roots.push(happyHomeDir);
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    reloadConfiguration();
    const claims = {
      sub: 'account-1', tokenEpoch: 0,
      provenance: { v: 1, kind: 'restricted_machine', authority: 'account_automation' },
      extras: { sid: 'installed-restricted-sign-in',
        restrictedMachine: { v: 1, homeId: 'srv_home', machineId: 'restricted-machine', installationId: 'restricted-installation' } },
    };
    const installedToken = `header.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`;
    await writeCredentialsTokenOnly({ token: installedToken });
    fetchServerFeaturesSnapshotMock.mockResolvedValue(readyAccountServiceFeatures(accountService));
    authenticateCliAccountServiceMock.mockImplementation((input) =>
      authenticateCliAccountServiceActual.fn!(input as Parameters<NonNullable<typeof authenticateCliAccountServiceActual.fn>>[0]));
    const fetchBoundary = vi.fn(async () => new Response(null, { status: 404 }));
    vi.stubGlobal('fetch', fetchBoundary);

    const outcome = await runCliAccountServiceSetupEntry({
      endpoint: accountService.endpoint,
      promptInputFn: async () => 'k',
      promptSecretInputFn: async () => 'AAAQE-AYEAU-DAOCA-JBIFQ-YDIOB-4IBCE-QTCQK-RMFYY-DENBW-HA5DY-PQ',
      timeoutMs: 10_000,
      ...(stopAfter ? { stopAfter } : {}),
    });
    expect.soft(outcome).toEqual({ kind: 'restricted_machine_recovery_key_login_unavailable' });
    expect.soft(fetchBoundary).not.toHaveBeenCalled();
    const session = createCliAccountServiceSessionOwner({ happyHomeDir });
    expect.soft(await session.readCredential(accountService)).toBeNull();
    expect(await readStoredCredentials()).toMatchObject({ token: installedToken, encryption: null });
  });

  it.each([undefined, 'sign_in'] as const)('says that no Account uses the entered key and saves no sign-in (stopAfter=%s)', async (stopAfter) => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-account-service-unknown-key-'));
    roots.push(happyHomeDir);
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    reloadConfiguration();
    fetchServerFeaturesSnapshotMock.mockResolvedValue(readyAccountServiceFeatures(accountService));
    authenticateCliAccountServiceMock.mockImplementation(async (input: unknown) =>
      await authenticateCliAccountServiceActual.fn!(
        input as Parameters<NonNullable<typeof authenticateCliAccountServiceActual.fn>>[0],
      ));
    vi.stubGlobal('fetch', vi.fn(async (urlInput: string | URL | Request, init?: RequestInit) => {
      const url = String(urlInput);
      if (url.endsWith('/v1/auth/account-directory/challenge')) {
        return Response.json({
          challengeId: 'challenge_unknown_key', nonce: 'bm9uY2U',
          audience: { origin: accountService.canonicalServerUrl, serverIdentityId: accountService.serverIdentityId },
          issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
        });
      }
      if (url.endsWith('/v1/auth/account-directory')) {
        const proof = JSON.parse(String(init?.body)) as Record<string, unknown>;
        if (proof.proofSuite !== 'ed25519') return Response.json({ error: 'Invalid signature' }, { status: 401 });
        return proof.requireExistingAccount
          ? Response.json({ error: 'account-not-found' }, { status: 401 })
          : Response.json({ token: 'new-empty-account-token' });
      }
      if (url.endsWith('/v1/account-directory/me')) return Response.json(directoryAccountSummary());
      if (url.endsWith('/v1/account-directory/homes')) {
        return Response.json({ v: 1, homes: [], preferredHomeServerIdentityId: null });
      }
      return new Response(null, { status: 404 });
    }));

    await expect(runCliAccountServiceSetupEntry({
      endpoint: accountService.endpoint,
      promptInputFn: async () => 'k',
      promptSecretInputFn: async () => 'AAAQE-AYEAU-DAOCA-JBIFQ-YDIOB-4IBCE-QTCQK-RMFYY-DENBW-HA5DY-PQ',
      timeoutMs: 10_000,
      ...(stopAfter ? { stopAfter } : {}),
    })).resolves.toEqual({ kind: 'account-not-found' });
    await expect(createCliAccountServiceSessionOwner({ happyHomeDir }).readCredential(accountService)).resolves.toBeNull();
  });

  it('authenticates a displayed dashed recovery key through the real parser and real auth owner', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-account-service-dashed-key-'));
    roots.push(happyHomeDir);
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    reloadConfiguration();
    fetchServerFeaturesSnapshotMock.mockResolvedValue(readyAccountServiceFeatures(accountService));
    authenticateCliAccountServiceMock.mockImplementation(async (input: unknown) =>
      await authenticateCliAccountServiceActual.fn!(
        input as Parameters<NonNullable<typeof authenticateCliAccountServiceActual.fn>>[0],
      ));

    // Exactly what the UI backup surface displays for the seed bytes 0..31.
    const displayedDashedKey = 'AAAQE-AYEAU-DAOCA-JBIFQ-YDIOB-4IBCE-QTCQK-RMFYY-DENBW-HA5DY-PQ';
    const expectedSeed = Uint8Array.from({ length: 32 }, (_, index) => index);
    const authBodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal('fetch', vi.fn(async (urlInput: string | URL | Request, init?: RequestInit) => {
      const url = String(urlInput);
      if (url.endsWith('/v1/auth/account-directory/challenge')) {
        return Response.json({
          challengeId: 'challenge_123',
          nonce: 'bm9uY2U',
          audience: {
            origin: accountService.canonicalServerUrl,
            serverIdentityId: accountService.serverIdentityId,
          },
          issuedAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        });
      }
      if (url.endsWith('/v1/auth/account-directory')) {
        authBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return Response.json({ token: 'restricted-directory-token' });
      }
      if (url.endsWith('/v1/account-directory/me')) return Response.json(directoryAccountSummary('e2ee'));
      if (url.endsWith('/v1/account-directory/homes')) {
        return Response.json({ v: 1, homes: [], preferredHomeServerIdentityId: null });
      }
      return new Response(null, { status: 404 });
    }));

    await expect(runCliAccountServiceSetupEntry({
      endpoint: accountService.endpoint,
      promptInputFn: async () => 'k',
      promptSecretInputFn: async () => displayedDashedKey,
      timeoutMs: 10_000,
    })).resolves.toEqual({ kind: 'account_connected_no_homes' });

    expect(promptMultipleChoiceMock).toHaveBeenCalledOnce();
    expect(authBodies).toHaveLength(1);
    const expectedPublicKey = encodeBase64(tweetnacl.sign.keyPair.fromSeed(expectedSeed).publicKey);
    expect(authBodies[0]).toMatchObject({ challengeId: 'challenge_123', publicKey: expectedPublicKey });
  });
});
