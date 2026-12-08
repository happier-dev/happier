import { describe, expect, it, vi } from 'vitest';
import type { ConnectedAccountReadContext } from '@happier-dev/plugin-sdk/connected-accounts';
import type { HttpService } from '@happier-dev/plugin-sdk/http';
import {
  IMAP_SMTP_ENVIRONMENT_KEY,
  imapSmtpConnectedAccountRuntime,
  invalidateCachedMicrosoftAppOnlyToken,
} from './transports/imapSmtp/connectedAccount.js';

function createMicrosoftAccountContext(input: Readonly<{
  secret: string;
  httpRequest: HttpService['request'];
  signal?: AbortSignal;
}>): ConnectedAccountReadContext {
  const creds: Record<string, string> = {
    authenticationMode: 'microsoft-app-only',
    tenantId: 'w16a-tenant.example',
    clientId: 'w16a-client-id',
    clientSecret: input.secret,
  };
  return {
    configuration: {
      values: {
        mailbox: 'agent@example.com',
        imapHost: 'outlook.office365.com',
        imapPort: 993,
        smtpHost: 'smtp.office365.com',
        smtpPort: 587,
        inboxFolder: 'INBOX',
      },
    },
    credentials: {
      async get(key: string) {
        return creds[key];
      },
    },
    services: {
      http: { request: input.httpRequest },
    },
    signal: input.signal ?? new AbortController().signal,
  } as unknown as ConnectedAccountReadContext;
}

describe('W16-A Email Microsoft Entra OAuth2 cost contracts', () => {
  it('reuses unexpired Entra access_token across sequential and concurrent materialize() calls (24 -> 1 POST)', async () => {
    let tokenPosts = 0;
    let releaseFirstPost!: () => void;
    const firstPostGate = new Promise<void>((resolve) => { releaseFirstPost = resolve; });
    const httpRequest: HttpService['request'] = vi.fn(async () => {
      tokenPosts += 1;
      if (tokenPosts === 1) await firstPostGate;
      return {
        status: 200,
        finalUrl: 'https://login.microsoftonline.com/w16a-tenant.example/oauth2/v2.0/token',
        headers: {},
        body: Buffer.from(JSON.stringify({
          access_token: `entra-token-${tokenPosts}`,
          token_type: 'Bearer',
          expires_in: 3600,
        })),
      };
    });
    const ctx = createMicrosoftAccountContext({ secret: 'secret-v1-coalesce', httpRequest });

    // 4 concurrent cold-miss materialize() calls (matching pollEmailObservations concurrency=4)
    const concurrentBatch = Promise.all(
      Array.from({ length: 4 }, () => imapSmtpConnectedAccountRuntime.materialize(
        { kind: 'environment', keys: [IMAP_SMTP_ENVIRONMENT_KEY] },
        ctx,
      )),
    );
    await Promise.resolve();
    await Promise.resolve();
    releaseFirstPost();
    const firstResults = await concurrentBatch;
    for (const res of firstResults) {
      expect(res.kind).toBe('environment');
      if (res.kind === 'environment') {
        expect(JSON.parse(res.env[IMAP_SMTP_ENVIRONMENT_KEY]!).auth.accessToken).toBe('entra-token-1');
      }
    }

    // 20 subsequent sequential materialize() calls (idle polls + fetchRaw + replies)
    for (let i = 0; i < 20; i += 1) {
      const res = await imapSmtpConnectedAccountRuntime.materialize(
        { kind: 'environment', keys: [IMAP_SMTP_ENVIRONMENT_KEY] },
        ctx,
      );
      expect(res.kind).toBe('environment');
      if (res.kind === 'environment') {
        expect(JSON.parse(res.env[IMAP_SMTP_ENVIRONMENT_KEY]!).auth.accessToken).toBe('entra-token-1');
      }
    }

    expect(tokenPosts).toBe(1);
  });

  it('invalidates immediately on credential rotation and explicit EAUTH eviction, and never caches grants without expires_in', async () => {
    let tokenPosts = 0;
    const httpRequest: HttpService['request'] = vi.fn(async () => {
      tokenPosts += 1;
      return {
        status: 200,
        finalUrl: 'https://login.microsoftonline.com/w16a-tenant.example/oauth2/v2.0/token',
        headers: {},
        body: Buffer.from(JSON.stringify({
          access_token: `rotated-token-${tokenPosts}`,
          token_type: 'Bearer',
          expires_in: 3600,
        })),
      };
    });

    const ctxV1 = createMicrosoftAccountContext({ secret: 'secret-rot-v1', httpRequest });
    await imapSmtpConnectedAccountRuntime.materialize({ kind: 'environment', keys: [IMAP_SMTP_ENVIRONMENT_KEY] }, ctxV1);
    await imapSmtpConnectedAccountRuntime.materialize({ kind: 'environment', keys: [IMAP_SMTP_ENVIRONMENT_KEY] }, ctxV1);
    expect(tokenPosts).toBe(1);

    // Explicit EAUTH eviction forces fresh token exchange on next materialize()
    invalidateCachedMicrosoftAppOnlyToken('rotated-token-1');
    const afterEvict = await imapSmtpConnectedAccountRuntime.materialize({ kind: 'environment', keys: [IMAP_SMTP_ENVIRONMENT_KEY] }, ctxV1);
    expect(tokenPosts).toBe(2);
    if (afterEvict.kind === 'environment') {
      expect(JSON.parse(afterEvict.env[IMAP_SMTP_ENVIRONMENT_KEY]!).auth.accessToken).toBe('rotated-token-2');
    }

    // Rotating clientSecret changes cache digest immediately
    const ctxV2 = createMicrosoftAccountContext({ secret: 'secret-rot-v2', httpRequest });
    const afterRotate = await imapSmtpConnectedAccountRuntime.materialize({ kind: 'environment', keys: [IMAP_SMTP_ENVIRONMENT_KEY] }, ctxV2);
    expect(tokenPosts).toBe(3);
    if (afterRotate.kind === 'environment') {
      expect(JSON.parse(afterRotate.env[IMAP_SMTP_ENVIRONMENT_KEY]!).auth.accessToken).toBe('rotated-token-3');
    }

    // Response without expires_in is never cached
    let noTtlPosts = 0;
    const noTtlCtx = createMicrosoftAccountContext({
      secret: 'secret-no-ttl',
      httpRequest: vi.fn(async () => {
        noTtlPosts += 1;
        return {
          status: 200,
          finalUrl: 'https://login.microsoftonline.com/w16a-tenant.example/oauth2/v2.0/token',
          headers: {},
          body: Buffer.from(JSON.stringify({ access_token: `no-ttl-${noTtlPosts}`, token_type: 'Bearer' })),
        };
      }),
    });
    await imapSmtpConnectedAccountRuntime.materialize({ kind: 'environment', keys: [IMAP_SMTP_ENVIRONMENT_KEY] }, noTtlCtx);
    await imapSmtpConnectedAccountRuntime.materialize({ kind: 'environment', keys: [IMAP_SMTP_ENVIRONMENT_KEY] }, noTtlCtx);
    expect(noTtlPosts).toBe(2);
  });

  it('detaches single-flight fetch from a single aborted waiter while still rejecting the aborted waiter', async () => {
    let tokenPosts = 0;
    let releasePost!: () => void;
    const gate = new Promise<void>((resolve) => { releasePost = resolve; });
    const httpRequest: HttpService['request'] = vi.fn(async (_req, opts) => {
      tokenPosts += 1;
      await gate;
      opts?.signal?.throwIfAborted();
      return {
        status: 200,
        finalUrl: 'https://login.microsoftonline.com/w16a-tenant.example/oauth2/v2.0/token',
        headers: {},
        body: Buffer.from(JSON.stringify({ access_token: 'shared-ok-token', token_type: 'Bearer', expires_in: 3600 })),
      };
    });

    const abort1 = new AbortController();
    const abort2 = new AbortController();
    const ctx1 = createMicrosoftAccountContext({ secret: 'secret-abort-test', httpRequest, signal: abort1.signal });
    const ctx2 = createMicrosoftAccountContext({ secret: 'secret-abort-test', httpRequest, signal: abort2.signal });

    const p1 = imapSmtpConnectedAccountRuntime.materialize({ kind: 'environment', keys: [IMAP_SMTP_ENVIRONMENT_KEY] }, ctx1);
    const p2 = imapSmtpConnectedAccountRuntime.materialize({ kind: 'environment', keys: [IMAP_SMTP_ENVIRONMENT_KEY] }, ctx2);
    await Promise.resolve();
    await Promise.resolve();
    abort1.abort(new Error('waiter-1-aborted'));
    await expect(p1).rejects.toThrow('waiter-1-aborted');

    releasePost();
    const res2 = await p2;
    expect(tokenPosts).toBe(1);
    expect(res2.kind).toBe('environment');
    if (res2.kind === 'environment') {
      expect(JSON.parse(res2.env[IMAP_SMTP_ENVIRONMENT_KEY]!).auth.accessToken).toBe('shared-ok-token');
    }
  });
});
