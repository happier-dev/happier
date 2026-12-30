import { describe, expect, it, vi } from 'vitest';

import { readSignedResendReceipt, verifyResendReceivedEmail } from '../../hosted.js';

const emailId = '56761188-7520-42d8-8898-ff6fc54ce618';
const messageId = '<incoming@example.com>';
const mailbox = 'team@example.com';
const receivingAddress = 'always-on@account.resend.app';

describe('hosted Resend receipt verification', () => {
  it.each([
    { dmarc: 'pass', forwardedFor: receivingAddress, result: { kind: 'verified', from: 'alice@example.com' } },
    { dmarc: 'fail', forwardedFor: receivingAddress, result: { kind: 'ignored' } },
    { dmarc: 'pass', forwardedFor: 'other@account.resend.app', result: { kind: 'ignored' } },
  ])('checks the provider DMARC result and exact receiving address ($dmarc, $forwardedFor)', async ({ dmarc, forwardedFor, result }) => {
    const receipt = readSignedResendReceipt(new TextEncoder().encode(JSON.stringify({
      type: 'email.received',
      data: { email_id: emailId, message_id: messageId, from: 'unverified@example.com' },
    })));
    if (!receipt) throw new Error('Expected the signed webhook identifiers.');
    const request = vi.fn(async () => ({
      status: 200,
      body: new TextEncoder().encode(JSON.stringify({
        object: 'email',
        id: emailId,
        from: 'Alice@Example.com',
        to: [mailbox],
        received_for: [forwardedFor],
        message_id: messageId,
        authentication: { dmarc },
        headers: { 'authentication-results': 'forged; dmarc=pass' },
        html: '<p>Private email content</p>',
      })),
    }));

    await expect(verifyResendReceivedEmail({
      apiKey: 're_test', emailId: receipt.data.email_id, messageId: receipt.data.message_id, recipient: receivingAddress, request,
    })).resolves.toEqual(result);
    expect(request).toHaveBeenCalledExactlyOnceWith({
      url: `https://api.resend.com/emails/receiving/${emailId}?html_format=cid`,
      method: 'GET', redirect: 'error', headers: { Authorization: 'Bearer re_test' },
    });
  });
});
