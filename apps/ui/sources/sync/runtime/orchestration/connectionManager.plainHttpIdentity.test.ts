import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);

vi.mock('socket.io-client', async (importOriginal) =>
  (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
  ).createSocketIoClientBoundary(importOriginal),
);

const { installDisconnectedServerSocketBoundary } =
  await import('@/dev/testkit/harness/serverAccountConnectionHarness');
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { createHomeGovernanceHarness, createAccountTokenForTests } =
  await import('@/dev/testkit/harness/homeGovernanceHarness');
const homes = createHomeGovernanceHarness();
const connection = await import('./connectionManager');
const runtime = await import('@/sync/domains/server/serverRuntime');
const { adoptHomeProfile, upsertServerProfile } =
  await import('@/sync/domains/server/serverProfiles');
const { readHomeAdmission, readHomeOpenFailure } =
  await import('@/sync/runtime/connectivity/homeAdmissionReadiness');
const { resolveHomeAdmissionConnectionSummary, resolveHomeConnectionSummary } =
  await import('@/components/navigation/connectionStatus/resolveHomeConnectionSummary');
const { HOME_IDENTITY_MISMATCH_AUTH_CODE } =
  await import('@/auth/flows/authenticationFailure');
const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');

// The address the person kept for a Home without Iroh: plain HTTP on the local network.
const PLAIN_HTTP_ADDRESS = 'http://192.0.2.10:3005';

type Answer = 'the Home' | 'another Home' | 'not a Happier Home' | 'nothing' | 'sign-in refused';
type Saved = 'identity only' | 'HTTPS-only descriptor';

describe('a plain-HTTP Home without Iroh', () => {
  beforeEach(async () => {
    vi.stubGlobal('__TAURI_INTERNALS__', createDesktopSecureStorageBoundary());
    await homes.reset();
  });

  afterEach(async () => {
    await connection.disconnectActiveServerConnection();
    const { resetServerReachabilitySupervisors } =
      await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
    await resetServerReachabilitySupervisors();
    await homes.reset();
    vi.restoreAllMocks();
  });

  async function addHome(
    name: string,
    serverUrl = `https://${name}.example.test`,
  ) {
    const accountId = `account-${name}`;
    const serverId = await homes.addHome({
      name,
      serverUrl,
      accountId,
      active: false,
    });
    return {
      serverId,
      serverUrl,
      accountId,
      credentials: { token: createAccountTokenForTests(accountId) },
    };
  }

  let lastRefusal: unknown = null;

  async function connect(
    entry: 'cold launch' | 'Home switch',
    home: Awaited<ReturnType<typeof addHome>>,
  ) {
    const outcome =
      entry === 'cold launch'
        ? runtime
            .setActiveServer({ serverId: home.serverId })
            .then(() =>
              connection.restoreConnectionToActiveServer(home.credentials),
            )
        : runtime
            .setActiveServer({ serverId: home.serverId })
            .then(() => connection.switchConnectionToActiveServer());
    let refusal: unknown = null;
    const settled = await outcome.then(
      () => 'connected' as const,
      (error: unknown) => {
        refusal = error;
        return 'refused' as const;
      },
    );
    await flushHookEffects();
    lastRefusal = refusal;
    return settled;
  }

  /** Every request to the Home's addresses, in order, and whether it carried the sign-in. */
  function answerAt(
    home: Awaited<ReturnType<typeof addHome>>,
    origins: readonly string[],
    answer: Answer,
    identity: string,
  ) {
    const requests: Array<{ signed: boolean; path: string }> = [];
    let current = answer;
    setRuntimeFetch(async (input, init) => {
      const answer = current;
      const url = new URL(String(input));
      if (!origins.includes(url.origin))
        return await homes.request(input, init);
      requests.push({
        signed: new Headers(init?.headers).has('Authorization'),
        path: url.pathname,
      });
      if (answer === 'nothing') throw new TypeError('Failed to fetch');
      if (
        url.pathname === '/v1/features' ||
        url.pathname === '/v1/features/authenticated'
      ) {
        if (answer === 'not a Happier Home')
          return new Response('<html>router</html>', { status: 404 });
        return Response.json(
          createRootLayoutFeaturesResponse({
            capabilities: {
              serverIdentity: {
                serverIdentityId:
                  answer === 'another Home' ? 'srv_another_home' : identity,
              },
            },
          }),
        );
      }
      if (answer === 'sign-in refused' && url.pathname === '/v1/auth/ping') {
        return Response.json({ error: 'Invalid token' }, { status: 401 });
      }
      return await homes.request(
        `${home.serverUrl}${url.pathname}${url.search}`,
        init,
      );
    });
    return {
      answerNext: (next: Answer) => {
        current = next;
      },
      health: () => requests.filter((request) => request.path === '/health'),
      signed: () => requests.filter((request) => request.signed),
      publicReadsBeforeSigning: () => {
        const firstSigned = requests.findIndex((request) => request.signed);
        return requests
          .slice(0, firstSigned < 0 ? requests.length : firstSigned)
          .filter(
            (request) => !request.signed && request.path === '/v1/features',
          ).length;
      },
    };
  }

  async function saveAt(
    home: Awaited<ReturnType<typeof addHome>>,
    saved: Saved,
    identity: string,
  ) {
    const addressSelection = {
      serverIdentityId: identity,
      enteredUrl: PLAIN_HTTP_ADDRESS,
      canonicalServerUrl: home.serverUrl,
      useCanonical: false,
    };
    await adoptHomeProfile(
      saved === 'identity only'
        ? {
            source: 'url',
            addressSelection,
            descriptor: {
              serverUrl: home.serverUrl,
              canonicalServerUrl: home.serverUrl,
              homeServerIdentityId: identity,
            },
          }
        : {
            source: 'manual',
            descriptorAuthority: 'current_connection_observation',
            addressSelection,
            descriptor: {
              v: 1,
              homeServerIdentityId: identity,
              canonicalServerUrl: home.serverUrl,
              revision: 1,
              endpoints: [{ kind: 'https', url: home.serverUrl }],
            },
          },
    );
  }

  it.each(
    (['cold launch', 'Home switch'] as const).flatMap((entry) =>
      (['identity only', 'HTTPS-only descriptor'] as const).flatMap((saved) =>
        (
          ['the Home', 'another Home', 'not a Happier Home', 'nothing'] as const
        ).map((answer) => ({ entry, saved, answer })),
      ),
    ),
  )(
    'on $entry, $saved, sends the sign-in only once the address answers as that Home ($answer answers)',
    async ({ entry, saved, answer }) => {
      const name = `plain-${entry}-${saved}-${answer}`
        .toLowerCase()
        .replaceAll(/[^a-z]+/g, '-');
      const identity = `srv_${name}`.slice(0, 60);
      if (entry === 'Home switch') {
        const previous = await addHome(`${name}-previous`);
        expect(await connect('cold launch', previous)).toBe('connected');
      }
      const home = await addHome(name);
      await saveAt(home, saved, identity);
      const network = answerAt(
        home,
        [PLAIN_HTTP_ADDRESS, home.serverUrl],
        answer,
        identity,
      );

      const outcome = await connect(entry, home);
      const verdict = readHomeAdmission(
        runtime.getActiveServerSnapshot(),
      )?.verdict;

      if (answer === 'the Home') {
        expect(outcome).toBe('connected');
        expect(network.publicReadsBeforeSigning()).toBe(1);
        expect(network.signed().length).toBeGreaterThan(0);
        return;
      }
      expect(outcome).toBe('refused');
      expect(network.signed()).toEqual([]);
      if (entry === 'Home switch') {
        // A switch hands its typed refusal to the switch's caller, which restores the Home it left.
        const { ServerScopedTransportUnavailableError } = await import('@/sync/runtime/homeCarrier');
        if (answer === 'nothing') expect(lastRefusal).toBeInstanceOf(ServerScopedTransportUnavailableError);
        else expect(lastRefusal).toMatchObject({ code: 'identity_mismatch' });
        return;
      }
      if (answer === 'nothing') {
        // An unreachable Home is an outage, presented and retried as one, never as another Home.
        expect(
          verdict && resolveHomeAdmissionConnectionSummary(verdict),
        ).toEqual(
          resolveHomeConnectionSummary({ healthKind: 'server_unreachable' }),
        );
        return;
      }
      expect(verdict).toMatchObject({
        kind: 'fail_closed',
        code: HOME_IDENTITY_MISMATCH_AUTH_CODE,
        retryable: false,
      });
    },
  );

  it.each(['cold launch', 'Home switch'] as const)(
    'offers sign-in recovery when the verified plain-HTTP Home rejects the token at %s',
    async (entry) => {
      if (entry === 'Home switch') {
        expect(await connect('cold launch', await addHome('previous-verified-home'))).toBe('connected');
      }
      const home = await addHome('verified-home-refuses-sign-in');
      const identity = 'srv_verified_home_refuses_sign_in';
      await saveAt(home, 'identity only', identity);
      const network = answerAt(home, [PLAIN_HTTP_ADDRESS, home.serverUrl], 'sign-in refused', identity);

      expect(await connect(entry, home)).toBe('refused');
      expect(network.publicReadsBeforeSigning()).toBe(1);
      expect(network.signed().map(request => request.path)).toEqual(['/v1/auth/ping']);
      const verdict = entry === 'cold launch'
        ? readHomeAdmission(runtime.getActiveServerSnapshot())?.verdict
        : readHomeOpenFailure(lastRefusal);
      expect(verdict).toMatchObject({ kind: 'auth_failed', retryable: false });
      expect(verdict && resolveHomeAdmissionConnectionSummary(verdict)?.action).toBe('restore');
    },
  );

  it.each(
    (['identity only', 'HTTPS-only descriptor'] as const).flatMap((saved) =>
      (['the Home', 'another Home'] as const).map((answer) => ({ saved, answer })),
    ),
  )(
    'watches a Home that did not answer at cold launch through its public health only, then checks it ($saved, $answer answers)',
    async ({ saved, answer }) => {
      const name = `plain-recovery-${saved}-${answer}`.replaceAll(/[^a-z]+/g, '-');
      const identity = `srv_${name}`;
      const home = await addHome(name);
      await saveAt(home, saved, identity);
      const network = answerAt(home, [PLAIN_HTTP_ADDRESS, home.serverUrl], 'nothing', identity);
      expect(await connect('cold launch', home)).toBe('refused');

      network.answerNext(answer);
      const { invalidateAllServerReachabilitySupervisors } =
        await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
      await invalidateAllServerReachabilitySupervisors();

      if (answer === 'the Home') {
        // It comes back by itself, through the same check Retry runs.
        await vi.waitFor(() =>
          expect(runtime.getActiveServerSnapshot().runtimeOrigin).toBe(PLAIN_HTTP_ADDRESS),
        );
        expect(network.publicReadsBeforeSigning()).toBeGreaterThanOrEqual(1);
      } else {
        await vi.waitFor(() =>
          expect(readHomeAdmission(runtime.getActiveServerSnapshot())?.verdict).toMatchObject({
            kind: 'fail_closed',
            code: HOME_IDENTITY_MISMATCH_AUTH_CODE,
          }),
        );
        expect(network.signed()).toEqual([]);
      }
      // The watch carries no sign-in.
      expect(network.health().length).toBeGreaterThan(0);
      expect(network.health().filter((request) => request.signed)).toEqual([]);
    },
  );

  it.each(['the Home', 'another Home'] as const)(
    'reads at a plain-HTTP Home that is not in focus only once it answers as that Home (%s answers)',
    async (answer) => {
      const name = `plain-scoped-${answer}`.replaceAll(/[^a-z]+/g, '-');
      const identity = `srv_${name}`;
      const home = await addHome(name);
      await saveAt(home, 'identity only', identity);
      const network = answerAt(home, [PLAIN_HTTP_ADDRESS, home.serverUrl], answer, identity);
      const { getServerProfileById } = await import('@/sync/domains/server/serverProfiles');
      const { resolveServerScopedTransport } =
        await import('./serverScopedRpc/resolveServerScopedTransport');

      const transport = resolveServerScopedTransport({
        profile: getServerProfileById(home.serverId)!,
        credentials: home.credentials,
      });

      if (answer === 'the Home') {
        await expect(transport).resolves.toMatchObject({ runtimeOrigin: PLAIN_HTTP_ADDRESS });
        expect(network.publicReadsBeforeSigning()).toBe(1);
        return;
      }
      await expect(transport).rejects.toBeDefined();
      expect(network.signed()).toEqual([]);
    },
  );

  it.each(['the Home', 'another Home'] as const)(
    'checks a Home saved at its own plain-HTTP address before its sign-in leaves (%s answers)',
    async (answer) => {
      const identity = `srv_plain_canonical_${answer.replaceAll(' ', '_')}`;
      const home = await addHome(`plain-canonical-${answer.replaceAll(' ', '-')}`, PLAIN_HTTP_ADDRESS);
      await adoptHomeProfile({
        source: 'url',
        descriptor: {
          serverUrl: PLAIN_HTTP_ADDRESS,
          canonicalServerUrl: PLAIN_HTTP_ADDRESS,
          homeServerIdentityId: identity,
        },
      });
      const network = answerAt(home, [PLAIN_HTTP_ADDRESS], answer, identity);

      const outcome = await connect('cold launch', home);

      if (answer === 'the Home') {
        expect(outcome).toBe('connected');
        // The connection owner asks once, and its readiness probe asks again before the sign-in leaves (b7f11363841).
        expect(network.publicReadsBeforeSigning()).toBe(2);
        return;
      }
      expect(outcome).toBe('refused');
      expect(network.signed()).toEqual([]);
    },
  );

  it('sends the sign-in as before to a plain-HTTP Home saved without an identity', async () => {
    const home = await addHome('plain-no-identity', PLAIN_HTTP_ADDRESS);
    await upsertServerProfile({
      name: 'plain-no-identity',
      serverUrl: PLAIN_HTTP_ADDRESS,
    });
    const network = answerAt(
      home,
      [PLAIN_HTTP_ADDRESS],
      'another Home',
      'srv_unused',
    );

    expect(await connect('cold launch', home)).toBe('connected');
    expect(network.publicReadsBeforeSigning()).toBe(0);
  });

  it('keeps the certificate trust model for a Home reached over HTTPS', async () => {
    const home = await addHome('https-identity-only');
    const identity = 'srv_https_identity_only';
    await adoptHomeProfile({
      source: 'url',
      descriptor: {
        serverUrl: home.serverUrl,
        canonicalServerUrl: home.serverUrl,
        homeServerIdentityId: identity,
      },
    });
    const network = answerAt(home, [home.serverUrl], 'another Home', identity);

    expect(await connect('cold launch', home)).toBe('connected');
    expect(network.publicReadsBeforeSigning()).toBe(0);
  });
});
