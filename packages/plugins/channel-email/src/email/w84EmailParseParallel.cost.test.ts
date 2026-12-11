import { describe, expect, it, vi } from 'vitest';

const tracker = vi.hoisted(() => ({
  calls: 0,
  nestedActive: 0,
  nestedPeak: 0,
}));

vi.mock('mailparser', async (importOriginal) => {
  const actual = await importOriginal<typeof import('mailparser')>();
  const origSimpleParser = actual.simpleParser ?? (actual as unknown as { default?: { simpleParser?: typeof actual.simpleParser } }).default?.simpleParser;
  const wrapped = async (...args: Parameters<typeof actual.simpleParser>) => {
    const callIdx = ++tracker.calls;
    if (callIdx > 1) {
      tracker.nestedActive += 1;
      tracker.nestedPeak = Math.max(tracker.nestedPeak, tracker.nestedActive);
      await new Promise((resolve) => setTimeout(resolve, 20));
      try {
        return await origSimpleParser!(...args);
      } finally {
        tracker.nestedActive -= 1;
      }
    }
    return await origSimpleParser!(...args);
  };
  return {
    ...actual,
    simpleParser: wrapped,
    default: { ...(actual as unknown as Record<string, unknown>), simpleParser: wrapped },
  };
});

import { parseEmail } from './parse.js';

function buildMultiForwardedEmail(nestedCount: number): Uint8Array {
  const boundary = '----=_W84_BOUNDARY_001';
  const parts: string[] = [
    `--${boundary}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nMain body text`,
  ];
  for (let i = 0; i < nestedCount; i += 1) {
    const inner = [
      `From: sender${i}@example.test`,
      `Subject: Forwarded #${i}`,
      `Message-ID: <inner-${i}@example.test>`,
      `Content-Type: text/plain; charset=utf-8`,
      ``,
      `Inner message body ${i}`,
    ].join('\r\n');
    parts.push([
      `--${boundary}`,
      `Content-Type: message/rfc822; name="fwd-${i}.eml"`,
      `Content-Disposition: attachment; filename="fwd-${i}.eml"`,
      ``,
      inner,
    ].join('\r\n'));
  }
  const raw = [
    `From: owner@example.test`,
    `Subject: Parent`,
    `Message-ID: <parent@example.test>`,
    `MIME-Version: 1.0`,
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    ``,
    ...parts,
    `--${boundary}--`,
  ].join('\r\n');
  return Buffer.from(raw, 'utf8');
}

describe('W84 channel-email nested .eml parallel parse cost contract', () => {
  it('parses nested message/rfc822 attachments concurrently while preserving exact attachment and text order', async () => {
    tracker.calls = 0;
    tracker.nestedActive = 0;
    tracker.nestedPeak = 0;

    const parsed = await parseEmail(buildMultiForwardedEmail(6));

    expect(parsed.forwarded).toBe(true);
    expect(parsed.attachments.map((a) => a.name)).toEqual([
      'fwd-0.eml', 'fwd-1.eml', 'fwd-2.eml', 'fwd-3.eml', 'fwd-4.eml', 'fwd-5.eml',
    ]);
    for (let i = 0; i < 6; i += 1) {
      expect(parsed.text).toContain(`Inner message body ${i}`);
    }
    const idx0 = parsed.text.indexOf('Inner message body 0');
    const idx5 = parsed.text.indexOf('Inner message body 5');
    expect(idx0).toBeGreaterThan(-1);
    expect(idx5).toBeGreaterThan(idx0);
    expect(tracker.nestedPeak).toBeGreaterThanOrEqual(4);
  });
});
