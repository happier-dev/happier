import { assert, describe, expect, it } from 'vitest';
import {
  IMAP_SMTP_ENVIRONMENT_KEY,
  imapSmtpConnectedAccountRuntime,
} from './connectedAccount.js';
import { RESEND_API_KEY_ENVIRONMENT_KEY, RESEND_API_KEY_FIELD } from '../resend/credentials.js';

describe('channel-email imapSmtpConnectedAccountRuntime W78 cost contracts', () => {
  it('overlaps mailbox credential read and Resend API key read when materializing both environment keys', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const values: Record<string, string> = {
      authenticationMode: 'password',
      password: 'app-secret-password',
      [RESEND_API_KEY_FIELD]: 're_1234567890abcdef1234567890abcdef',
    };
    const context = {
      signal: new AbortController().signal,
      configuration: {
        values: {
          mailbox: 'ops@example.com',
          imapHost: 'imap.example.com',
          smtpHost: 'smtp.example.com',
        },
      },
      credentials: {
        get: async (key: string) => {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await new Promise((resolve) => setTimeout(resolve, 20));
          inFlight -= 1;
          return values[key];
        },
      },
      services: { http: {} },
    } as unknown as Parameters<typeof imapSmtpConnectedAccountRuntime.materialize>[1];

    const result = await imapSmtpConnectedAccountRuntime.materialize(
      { kind: 'environment', keys: [IMAP_SMTP_ENVIRONMENT_KEY, RESEND_API_KEY_ENVIRONMENT_KEY] },
      context,
    );
    assert(result.kind === 'environment');
    expect(Object.keys(result.env).sort()).toEqual([IMAP_SMTP_ENVIRONMENT_KEY, RESEND_API_KEY_ENVIRONMENT_KEY].sort());
    expect(maxInFlight).toBeGreaterThanOrEqual(2);
  });
});
