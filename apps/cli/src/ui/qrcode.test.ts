/**
 * Tests for the QR code utility.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildTerminalConnectLinks } from '@happier-dev/cli-common/links';

import { captureConsoleLogAndMuteStdout } from '@/testkit/logger/captureOutput';

import { displayQRCode } from './qrcode.js';

describe('QR Code Utility', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders an optional title banner and indented qr lines', () => {
    const output = captureConsoleLogAndMuteStdout();

    try {
      displayQRCode('handy://test', { title: 'Scan this QR code:' });

      expect(output.logs).toContain('=========='.repeat(8));
      expect(output.logs).toContain('Scan this QR code:');
      expect(output.logs).not.toContain('📱 To authenticate, scan this QR code with your mobile device:');
      expect(output.logs.some(line => line.includes('█'))).toBe(true);
    } finally {
      output.restore();
    }
  });

  it('reports an unencodable V4 pairing link without interrupting sign-in', () => {
    // Match the paid QA Home descriptor's 77 unique Iroh addresses without retaining its pairing material.
    const { mobileUrl } = buildTerminalConnectLinks({
      webappUrl: 'https://app.example.test',
      publicKeyB64Url: Buffer.alloc(32, 1).toString('base64url'),
      pairing: {
        secretB64Url: Buffer.alloc(32, 2).toString('base64url'),
        createdAtMs: 1_000,
        expiresAtMs: 61_000,
      },
      supportsTokenOnly: true,
      homeConnectionDescriptor: {
        v: 1,
        homeServerIdentityId: 'srv_qa_qr_overflow',
        canonicalServerUrl: 'https://home.example.test',
        revision: 1,
        endpoints: [
          { kind: 'https', url: 'https://home.example.test' },
          {
            kind: 'iroh',
            endpointId: 'a'.repeat(64),
            relayUrls: ['https://relay.example.test'],
            directAddresses: Array.from({ length: 77 }, (_, i) => `[2001:db8:1a29:2b35:35b1:4cf3:505d:${(4096 + i).toString(16)}]:54321`),
          },
        ],
      },
    });
    const output = captureConsoleLogAndMuteStdout();
    try {
      expect(() => displayQRCode(mobileUrl)).not.toThrow();
      expect(output.logs).toHaveLength(1);
      expect(output.logs[0]).toMatch(/QR code.*link/i);
    } finally {
      output.restore();
    }
  });
});
