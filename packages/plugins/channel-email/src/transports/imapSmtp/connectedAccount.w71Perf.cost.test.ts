import { once } from 'node:events';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import imapkit, { type IMAPServer } from 'imapkit';
import { SMTPServer } from 'smtp-server';
import { afterEach, describe, expect, it } from 'vitest';
import type { ConnectedAccountAuthenticationContext } from '@happier-dev/plugin-sdk/connected-accounts';
import { imapSmtpConnectedAccountRuntime } from './connectedAccount.js';

function createDeferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

describe('W71 channel-email attemptCredentials.set concurrency cost contract', () => {
  let imap: IMAPServer | undefined;
  let smtp: SMTPServer | undefined;
  let originalCertificates: string[] | undefined;

  afterEach(async () => {
    if (originalCertificates) setDefaultCACertificates(originalCertificates);
    if (smtp) await new Promise<void>((resolve) => smtp!.close(() => resolve()));
    if (imap) await imap.stop();
    imap = undefined;
    smtp = undefined;
    originalCertificates = undefined;
  });

  it('persists Microsoft + Resend attempt credentials concurrently instead of 5 sequential writes', async () => {
    const mailbox = 'w71@test.local';
    imap = imapkit({
      secureConnection: true,
      plugins: ['IDLE', 'SPECIAL-USE', 'UIDPLUS', 'SASL-IR', 'XOAUTH2'],
      users: { [mailbox]: { password: 'testpass', xoauth2: { accessToken: 'testtoken' } } },
      storage: { INBOX: {}, '': { folders: { Sent: { 'special-use': '\\Sent' } } } },
    });
    const imapPort = await imap.start(0, '127.0.0.1');
    originalCertificates = getCACertificates('default');
    const tlsCaPem = imap.getCredentials().cert.toString();
    smtp = new SMTPServer({
      ...imap.getCredentials(),
      secure: false,
      logger: false,
      authMethods: ['PLAIN', 'LOGIN', 'XOAUTH2'],
      onAuth(auth, _session, callback) {
        if (auth.username === mailbox && auth.accessToken === 'testtoken') callback(null, { user: mailbox });
        else callback(new Error('Invalid credentials'));
      },
    });
    smtp.listen(0, '127.0.0.1');
    await once(smtp.server, 'listening');
    const smtpAddress = smtp.server.address();
    const smtpPort = typeof smtpAddress === 'object' && smtpAddress ? smtpAddress.port : 0;

    let inFlight = 0;
    let maxInFlight = 0;
    const overlapped = createDeferred();
    const stored = new Map<string, string>();

    const mode = imapSmtpConnectedAccountRuntime.authentication.modes['resend-microsoft-app-only'];
    if (!mode || mode.kind !== 'manual') throw new Error('Missing manual mode');

    const context = {
      configuration: {
        target: { kind: 'attempt', modeId: 'resend-microsoft-app-only' },
        values: { mailbox, imapHost: 'localhost', imapPort, smtpHost: 'localhost', smtpPort, tlsCaPem },
        getSecret: async () => null,
      },
      signal: new AbortController().signal,
      attemptCredentials: {
        async get(key: string) { return stored.get(key) ?? null; },
        async set(key: string, value: string) {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          if (inFlight >= 4) overlapped.resolve();
          await Promise.race([overlapped.promise, new Promise((r) => setTimeout(r, 30))]);
          inFlight -= 1;
          stored.set(key, value);
        },
        async delete(key: string) { stored.delete(key); },
      },
      services: {
        http: {
          async request() {
            return {
              status: 200,
              finalUrl: 'https://login.microsoftonline.com/tenant/oauth2/v2.0/token',
              headers: {},
              body: Buffer.from(JSON.stringify({ access_token: 'testtoken', token_type: 'Bearer' })),
            };
          },
        },
      },
    } as unknown as ConnectedAccountAuthenticationContext;

    const result = await mode.complete({
      fields: {
        tenantId: 'tenant-1',
        clientId: 'client-1',
        clientSecret: 'secret-1',
        resendApiKey: 're_1234567890abcdef',
      },
    }, context);

    expect(result.status).toBe('connected');
    expect(stored.get('tenantId')).toBe('tenant-1');
    expect(stored.get('clientId')).toBe('client-1');
    expect(stored.get('clientSecret')).toBe('secret-1');
    expect(stored.get('resendApiKey')).toBe('re_1234567890abcdef');
    expect(stored.get('authenticationMode')).toBe('microsoft-app-only');
    expect(maxInFlight).toBeGreaterThanOrEqual(4);
  });
});
