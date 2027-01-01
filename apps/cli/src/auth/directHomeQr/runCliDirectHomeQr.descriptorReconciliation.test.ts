import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  HOME_QR_REQUESTER_PUBLIC_KEY_V2_BYTES,
  computeHomeQrBindingProofV2,
  createHomeQrReverseInviteV2,
  decodeBase64,
  encodeBase64,
  parseHomeQrInviteV2Payload,
  type HomeConnectionDescriptorV1,
  type HomeQrInviteV2,
} from '@happier-dev/protocol';

import { reloadConfiguration } from '@/configuration';
import * as profiles from '@/server/serverProfiles';
import { writeCredentialsTokenOnlyForServerId } from '@/persistence';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';

const featureBoundary = vi.hoisted(() => ({
  read: vi.fn(),
}));

const carrierBoundary = vi.hoisted(() => ({
  acquire: vi.fn(),
  close: vi.fn(async () => undefined),
}));

vi.mock('@/features/serverFeaturesClient', async importOriginal => {
  const actual = await importOriginal<typeof import('@/features/serverFeaturesClient')>();
  return { ...actual, observeServerFeaturesSnapshot: (params: Parameters<typeof actual.observeServerFeaturesSnapshot>[0]) =>
    featureBoundary.read.getMockImplementation() ? featureBoundary.read(params) : actual.observeServerFeaturesSnapshot(params) };
});

vi.mock('@/auth/terminalAuthEnrollmentRuntime', () => ({
  acquireTerminalAuthEnrollmentRuntime: carrierBoundary.acquire,
}));

function descriptor(input: Readonly<{
  revision: number;
  identity?: string;
  origin?: string;
}>): HomeConnectionDescriptorV1 {
  const origin = input.origin ?? 'https://qr-home.example.test';
  return {
    v: 1,
    homeServerIdentityId: input.identity ?? 'srv_qr_home',
    canonicalServerUrl: origin,
    revision: input.revision,
    endpoints: [{ kind: 'https', url: origin }],
  };
}

describe('CLI direct Home QR descriptor reconciliation', () => {
  let runCliDirectHomeQr: typeof import('./runCliDirectHomeQr').runCliDirectHomeQr;

  beforeAll(async () => {
    ({ runCliDirectHomeQr } = await import('./runCliDirectHomeQr'));
  });

  const envKeys = ['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'HAPPIER_ACTIVE_SERVER_ID'] as const;
  let envScope = createEnvKeyScope(envKeys);

  afterEach(() => {
    envScope.restore();
    envScope = createEnvKeyScope(envKeys);
    featureBoundary.read.mockReset();
    carrierBoundary.acquire.mockReset();
    carrierBoundary.close.mockClear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function runCase(
    stored: HomeConnectionDescriptorV1,
    observed: HomeConnectionDescriptorV1,
    boundQrV2Enabled = true,
    options: Readonly<{
      abortDuringAcquire?: boolean;
      abortAfterFeatureRead?: boolean;
      observationProvenance?: 'authenticated' | 'public';
      /** Let the requester claim the invite and drive the pairing through completion. */
      completePairing?: boolean;
      refuseApprovalAt?: string;
      refusalCode?: string;
      inviteHome?: HomeConnectionDescriptorV1;
      transientModeFailure?: boolean;
      /** The Home answers that this CLI's Account keys are outdated. */
      relinkRequired?: boolean;
      redirectPath?: string;
      requests?: string[];
      redirectedRequests?: Array<{ authorizationPresent: boolean; bodyPresent: boolean }>;
    }> = {},
  ) {
    return await withTempDir('happier-cli-direct-qr-descriptor-', async (homeDir) => {
      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined,
        HAPPIER_ACTIVE_SERVER_ID: undefined,
      });
      // Configuration is a live binding re-derived from HAPPIER_HOME_DIR; the module graph stays warm.
      reloadConfiguration();

      const profile = await profiles.addServerProfile({
        name: 'qr-home',
        serverUrl: stored.canonicalServerUrl,
        webappUrl: stored.canonicalServerUrl,
        use: true,
      });
      await profiles.adoptServerProfileHomeConnectionDescriptor({
        descriptor: stored,
        expectedProfileId: profile.id,
        observation: 'exact',
      });
      await writeCredentialsTokenOnlyForServerId(profile.id, { token: 'home-token' });
      const controller = new AbortController();
      if (options.abortDuringAcquire) {
        carrierBoundary.acquire.mockImplementation(async () => {
          controller.abort(new DOMException('cancelled', 'AbortError'));
          return { ok: false, reason: 'unavailable', error: new Error('carrier cancelled') };
        });
      } else {
        carrierBoundary.acquire.mockResolvedValue({
          ok: true,
          runtime: {
            runtimeOrigin: stored.canonicalServerUrl,
            carrier: 'https',
            authenticatedCredentialDestination: {
              kind: 'https',
              applicationUrl: stored.canonicalServerUrl,
            },
          },
          close: carrierBoundary.close,
        });
      }
      featureBoundary.read.mockResolvedValue({
        status: 'ready',
        provenance: options.observationProvenance ?? 'authenticated',
        features: {
          features: { auth: { pairing: { boundQrV2: { enabled: boundQrV2Enabled } } } },
          capabilities: {
            serverIdentity: { serverIdentityId: stored.homeServerIdentityId },
          },
          homeConnectionDescriptor: observed,
        },
      });
      if (options.abortAfterFeatureRead) {
        featureBoundary.read.mockImplementationOnce(async () => {
          controller.abort(new DOMException('cancelled', 'AbortError'));
          return {
            status: 'ready',
            provenance: options.observationProvenance ?? 'authenticated',
            features: {
              features: { auth: { pairing: { boundQrV2: { enabled: boundQrV2Enabled } } } },
              capabilities: {
                serverIdentity: { serverIdentityId: stored.homeServerIdentityId },
              },
              homeConnectionDescriptor: observed,
            },
          };
        });
      }

      if (options.refuseApprovalAt === '/v1/features/authenticated') featureBoundary.read.mockReset();
      const expiresAt = new Date(Date.now() + 60_000).toISOString();
      let resolveEmittedInvite!: (invite: HomeQrInviteV2) => void;
      const emittedInvite = new Promise<HomeQrInviteV2>((resolve) => { resolveEmittedInvite = resolve; });
      const accountResponseBodies: unknown[] = [];
      const consumeBodies: unknown[] = [];
      const reverse = options.refuseApprovalAt ? await createHomeQrReverseInviteV2({
        home: options.inviteHome ?? stored, nowMs: Date.now(),
      }) : null;
      const requesterPublicKey = reverse?.requesterPublicKey ?? new Uint8Array(HOME_QR_REQUESTER_PUBLIC_KEY_V2_BYTES).fill(8);
      let modeFailurePending = options.transientModeFailure === true;
      vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        const path = new URL(String(url)).pathname;
        options.requests?.push(path);
        if (path === options.refuseApprovalAt) {
          expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer home-token');
          return Response.json({ error: options.refusalCode ?? 'present_user_required' }, { status: 403 });
        }
        if (path === '/v1/features') {
          expect(new Headers(init?.headers).has('Authorization')).toBe(false);
          return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: observed.homeServerIdentityId } } });
        }
        if (path === '/v1/account/profile') return Response.json({ id: 'fixture-account' });
        const redirected = new URL(String(url)).origin === 'https://other.example.test';
        if (path === options.redirectPath && !redirected) {
          return new Response(null, { status: 307, headers: { Location: `https://other.example.test${path}` } });
        }
        if (redirected) {
          options.redirectedRequests?.push({
            authorizationPresent: new Headers(init?.headers).has('Authorization'),
            bodyPresent: init?.body != null,
          });
        }
        if (path === '/v1/account/encryption/currentness') {
          if (modeFailurePending) { modeFailurePending = false; return new Response(null, { status: 503 }); }
          return Response.json({ mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 0 });
        }
        if (path === '/v1/auth/pairing/start') {
          if (reverse) return Response.json({ pairId: reverse.invite.pairId, expiresAt: new Date(reverse.invite.expiresAtMs).toISOString() });
          return new Response(JSON.stringify({ pairId: 'pair-1', expiresAt }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (path === '/v1/auth/pairing/status' && (options.completePairing || reverse)) {
          const invite = reverse?.invite ?? await emittedInvite;
          return new Response(JSON.stringify({
            state: 'requested',
            pairId: invite.pairId,
            expiresAt: new Date(invite.expiresAtMs).toISOString(),
            requestedPublicKey: encodeBase64(requesterPublicKey),
            requestedDeviceLabel: 'Phone',
            bindingProof: computeHomeQrBindingProofV2({
              direction: invite.direction,
              qrSecret: decodeBase64(invite.qrSecretBase64Url, 'base64url'),
              pairId: invite.pairId,
              homeServerIdentityId: invite.home.homeServerIdentityId,
              requesterPublicKey,
              expiresAtMs: invite.expiresAtMs,
            }),
            homeServerIdentityId: invite.home.homeServerIdentityId,
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (path === '/v1/auth/account/response') {
          accountResponseBodies.push(JSON.parse(String(init?.body)));
          if (options.relinkRequired) {
            return Response.json({ error: 'recipient_key_unavailable', reason: 'encryption_inconsistent' }, { status: 409 });
          }
          return new Response(JSON.stringify({ success: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (path === '/v1/auth/pairing/status') {
          return await new Promise<Response>((_resolve, reject) => {
            const cancel = () => {
              const error = new Error('cancelled');
              error.name = 'AbortError';
              reject(error);
            };
            // Like fetch itself: a request that starts after the cancellation ends at once.
            if (init?.signal?.aborted) cancel();
            else init?.signal?.addEventListener('abort', cancel, { once: true });
          });
        }
        if (path === '/v1/auth/pairing/consume') {
          consumeBodies.push(JSON.parse(String(init?.body)));
          return new Response(null, { status: 204 });
        }
        throw new Error(`Unexpected direct QR request: ${path}`);
      }));

      let inviteDescriptor: HomeConnectionDescriptorV1 | null = null;
      if (reverse) {
        envScope.patch({ HAPPIER_ACTIVE_SERVER_ID: profile.id });
        reloadConfiguration();
        const { approveCliDirectHomeQr } = await import('./runCliDirectHomeQr');
        const result = await approveCliDirectHomeQr({ invite: reverse.invite, confirm: async () => true });
        return { result, inviteDescriptor, accountResponseBodies, profile: await profiles.getServerProfile(profile.id), reverseInvite: reverse.invite };
      }
      const result = await runCliDirectHomeQr({
        profileRef: profile.id,
        copyLink: true,
        signal: controller.signal,
        onInvite: ({ link }) => {
          try {
            const payload = new URL(link).searchParams.get('payload');
            const invite = payload
              ? parseHomeQrInviteV2Payload(payload, { nowMs: Date.now() })
              : null;
            inviteDescriptor = invite?.home ?? null;
            if (invite && options.completePairing) resolveEmittedInvite(invite);
          } finally {
            if (!options.completePairing) controller.abort();
          }
        },
      });
      return {
        result,
        inviteDescriptor,
        accountResponseBodies,
        consumeBodies,
        profile: await profiles.getServerProfile(profile.id),
      };
    });
  }

  it.each([
    '/v1/features/authenticated', '/v1/account/profile', '/v1/account/encryption/currentness',
    '/v1/auth/pairing/start', '/v1/auth/pairing/status', '/v1/auth/account/response',
  ])('hands the exact device code to the phone after a refusal from %s', async refuseApprovalAt => {
    const stored = descriptor({ revision: 2 });
    const requests: string[] = [];
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    const outcome = await runCase(stored, stored, true, { refuseApprovalAt, requests });
    expect(outcome.result).toEqual({ kind: 'handed_off' });
    const output = stderr.mock.calls.flat().join('\n');
    expect(output).toContain('Restricted');
    const link = new URL(output.split('\n').find(line => line.startsWith('happier:///pair?'))!);
    expect(parseHomeQrInviteV2Payload(link.searchParams.get('payload')!, { nowMs: Date.now() })).toEqual(outcome.reverseInvite);
    expect(requests).toContain(refuseApprovalAt);
    if (refuseApprovalAt === '/v1/features/authenticated') {
      expect(requests.filter(path => path !== '/v1/features')).toEqual(['/v1/features/authenticated']);
    }
    expect(requests).not.toContain('/v1/auth/pairing/consume');
  });

  it('refuses phone handoff when the device code belongs to a different Home', async () => {
    const stored = descriptor({ revision: 2 });
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(runCase(stored, stored, true, {
      refuseApprovalAt: '/v1/features/authenticated',
      inviteHome: descriptor({ revision: 2, identity: 'srv_other_home' }),
    })).rejects.toMatchObject({ code: 'HOME_AUTHORITY_MISMATCH' });
    expect(stderr).not.toHaveBeenCalled();
    expect(carrierBoundary.close).toHaveBeenCalledOnce();
  });

  it('keeps an unrelated HTTP 403 on authenticated discovery as a Home failure', async () => {
    const stored = descriptor({ revision: 2 });
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(runCase(stored, stored, true, {
      refuseApprovalAt: '/v1/features/authenticated', refusalCode: 'not-eligible',
    })).rejects.toMatchObject({ code: 'HOME_QR_APPROVAL_HOME_UNAVAILABLE' });
    expect(stderr).not.toHaveBeenCalled();
  });

  it('uses the authenticated newer descriptor generation in the emitted invite', async () => {
    const current = descriptor({ revision: 2 });
    const outcome = await runCase(descriptor({ revision: 1 }), current);

    expect(outcome.result).toEqual({ kind: 'cancelled' });
    expect(outcome.inviteDescriptor).toEqual(current);
    expect(outcome.profile.homeConnectionDescriptor).toEqual(current);
  });

  it('retries a transient authenticated mode read through the existing QR lifecycle', async () => {
    const stored = descriptor({ revision: 2 });
    const outcome = await runCase(stored, stored, true, { completePairing: true, transientModeFailure: true });
    expect(outcome.result).toEqual({ kind: 'completed', requestedDeviceLabel: 'Phone' });
    expect(outcome.accountResponseBodies).toEqual([expect.objectContaining({ responseKind: 'tokenOnly' })]);
  });

  it.each([
    '/v1/auth/pairing/status',
    '/v1/account/encryption/currentness',
  ])('completes pairing after a redirected %s read without forwarding credentials', async redirectPath => {
    const stored = descriptor({ revision: 2 });
    const redirectedRequests: Array<{ authorizationPresent: boolean; bodyPresent: boolean }> = [];
    const outcome = await runCase(stored, stored, true, { completePairing: true, redirectPath, redirectedRequests });
    expect(outcome.result).toEqual({ kind: 'completed', requestedDeviceLabel: 'Phone' });
    expect(redirectedRequests.length).toBeGreaterThan(0);
    expect(redirectedRequests.every(request => !request.authorizationPresent && !request.bodyPresent)).toBe(true);
    expect(carrierBoundary.close).toHaveBeenCalledOnce();
  });

  it.each([
    '/v1/auth/pairing/start',
    '/v1/auth/account/response',
  ])('refuses a cross-origin %s secret-body replay without retrying', async (redirectPath) => {
    const stored = descriptor({ revision: 2 });
    const requests: string[] = [];
    await expect(runCase(stored, stored, true, { completePairing: true, redirectPath, requests })).rejects.toMatchObject({
      code: 'credential_request_redirect_refused', retryable: false, status: 307,
    });
    expect(requests.filter((path) => path === redirectPath)).toHaveLength(1);
    expect(carrierBoundary.close).toHaveBeenCalledOnce();
  });

  it('completes an approved pairing for the pinned Home identity', async () => {
    const stored = descriptor({ revision: 2 });
    const outcome = await runCase(stored, stored, true, { completePairing: true });

    expect(outcome.result).toEqual({ kind: 'completed', requestedDeviceLabel: 'Phone' });
    expect(outcome.accountResponseBodies).toEqual([
      expect.objectContaining({
        pairId: 'pair-1',
        homeServerIdentityId: stored.homeServerIdentityId,
        responseKind: 'tokenOnly',
      }),
    ]);
  });

  it('tells both devices that this CLI must be linked again before it can add one', async () => {
    const stored = descriptor({ revision: 2 });
    const outcome = await runCase(stored, stored, true, { completePairing: true, relinkRequired: true });

    expect(outcome.result).toEqual({ kind: 're_link_required' });
    expect(outcome.consumeBodies).toEqual([{ pairId: 'pair-1', intent: 're_link_required' }]);
  });

  it('reports cancellation when caller aborts during descriptor carrier acquisition', async () => {
    const stored = descriptor({ revision: 2 });
    const outcome = await runCase(stored, stored, true, { abortDuringAcquire: true });

    expect(outcome.result).toEqual({ kind: 'cancelled' });
    expect(featureBoundary.read).not.toHaveBeenCalled();
  });

  it('reports cancellation and closes the carrier when caller aborts before pairing starts', async () => {
    const stored = descriptor({ revision: 2 });
    const outcome = await runCase(stored, stored, true, { abortAfterFeatureRead: true });

    expect(outcome.result).toEqual({ kind: 'cancelled' });
    expect(carrierBoundary.close).toHaveBeenCalledOnce();
  });

  it('keeps the stored current generation when the authenticated observation is stale', async () => {
    const current = descriptor({ revision: 2 });
    const outcome = await runCase(current, descriptor({ revision: 1 }));

    expect(outcome.result).toEqual({ kind: 'cancelled' });
    expect(outcome.inviteDescriptor).toEqual(current);
    expect(outcome.profile.homeConnectionDescriptor).toEqual(current);
  });

  it('fails closed on equal-revision conflict before emitting an invite', async () => {
    const stored = descriptor({ revision: 2 });
    const conflicting = {
      ...stored,
      endpoints: [{ kind: 'https' as const, url: 'https://other-ingress.example.test' }],
    };
    const outcome = await runCase(stored, conflicting);

    expect(outcome.result).toEqual({ kind: 'failed', status: 412 });
    expect(outcome.inviteDescriptor).toBeNull();
    expect(outcome.profile.homeConnectionDescriptor).toEqual(stored);
  });

  it('fails closed when the authenticated descriptor belongs to another Home', async () => {
    const stored = descriptor({ revision: 2 });
    const outcome = await runCase(stored, descriptor({ revision: 3, identity: 'srv_other_home' }));

    expect(outcome.result).toEqual({ kind: 'failed', status: 412 });
    expect(outcome.inviteDescriptor).toBeNull();
    expect(outcome.profile.homeConnectionDescriptor).toEqual(stored);
  });

  it('does not persist an observed descriptor before the bound-QR capability admits the flow', async () => {
    const stored = descriptor({ revision: 1 });
    const observed = descriptor({ revision: 2 });
    const outcome = await runCase(stored, observed, false);

    expect(outcome.result).toEqual({ kind: 'update_required' });
    expect(outcome.inviteDescriptor).toBeNull();
    expect(outcome.profile.homeConnectionDescriptor).toEqual(stored);
  });

  it('does not publish a public compatibility projection as an exact QR descriptor', async () => {
    const stored = descriptor({ revision: 1 });
    const publicProjection = descriptor({ revision: 2 });
    const outcome = await runCase(stored, publicProjection, true, {
      observationProvenance: 'public',
    });

    expect(outcome.result).toEqual({ kind: 'update_required' });
    expect(outcome.inviteDescriptor).toBeNull();
    expect(outcome.profile.homeConnectionDescriptor).toEqual(stored);
  });
});
