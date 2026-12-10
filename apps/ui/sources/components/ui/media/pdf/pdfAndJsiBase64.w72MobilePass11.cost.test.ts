import { afterEach, describe, expect, it, vi } from 'vitest';

const stats = vi.hoisted(() => ({
  encodeCalls: 0,
  decodeCalls: 0,
}));

vi.mock('@/encryption/base64', async (original) => {
  const actual = await original<typeof import('@/encryption/base64')>();
  return {
    ...actual,
    encodeBase64: (...args: Parameters<typeof actual.encodeBase64>) => {
      stats.encodeCalls += 1;
      return actual.encodeBase64(...args);
    },
    decodeBase64: (...args: Parameters<typeof actual.decodeBase64>) => {
      stats.decodeCalls += 1;
      return actual.decodeBase64(...args);
    },
  };
});

import { createPdfSliceAssembler, parsePdfWebViewMessage } from './pdfNativeBridge';
import { createAccountAvatarSource } from '@/sync/domains/account/accountAvatarSource';
import { createTeamLogoSource } from '@/sync/domains/teams/teamLogoSource';
import { createBrowserAnnotationCaptureProvider } from '@/sync/domains/browser/context/captureProvider';
import { readSessionBoardHostedHtmlItemText, buildSessionBoardHostedHtmlItem } from '@/components/sessions/board/hostedHtml/sessionBoardHostedHtmlItem';
import { admitComposerDraftItems } from '@/components/sessions/composer/admitComposerDraftItems';

describe('W72 Pass #11 — PDF bridge & mobile JSI base64 codec routing cost contracts', () => {
  afterEach(() => {
    stats.encodeCalls = 0;
    stats.decodeCalls = 0;
    vi.restoreAllMocks();
  });

  it('pdfNativeBridge: assembles PDF slices via @/encryption/base64 (0 atob) and parses 50 WebView messages with 0 Array.sort calls', () => {
    const raw = new Uint8Array(96);
    for (let i = 0; i < raw.length; i += 1) raw[i] = (i * 13 + 7) & 0xff;
    const partA = Buffer.from(raw.subarray(0, 48)).toString('base64');
    const partB = Buffer.from(raw.subarray(48)).toString('base64');

    const atobSpy = vi.spyOn(globalThis, 'atob');
    const assembler = createPdfSliceAssembler(raw.length);
    assembler.append(partA);
    assembler.append(partB);
    const assembled = assembler.finish();

    expect(assembled).toEqual(raw);
    expect(atobSpy).toHaveBeenCalledTimes(0);
    expect(stats.decodeCalls).toBe(2);

    const sortSpy = vi.spyOn(Array.prototype, 'sort');
    const payloads = [
      JSON.stringify({ documentId: 'd1', type: 'ready', pages: 12 }),
      JSON.stringify({ documentId: 'd1', type: 'page', page: 3 }),
      JSON.stringify({ documentId: 'd1', type: 'location', page: 3, top: 120, left: 0 }),
      JSON.stringify({ documentId: 'd1', type: 'zoom', zoom: 'fit-width' }),
      JSON.stringify({ documentId: 'd1', type: 'find', current: 1, total: 4, complete: true }),
      JSON.stringify({ documentId: 'd1', type: 'password', reason: 'required' }),
      JSON.stringify({ documentId: 'd1', type: 'state', state: 'loading' }),
      JSON.stringify({ documentId: 'd1', type: 'page', page: 3, extra: 1 }),
    ];
    for (let i = 0; i < 50; i += 1) {
      const msg = parsePdfWebViewMessage(payloads[i % payloads.length], 'd1');
      if (i % payloads.length === 7) expect(msg).toBeNull();
      else expect(msg).not.toBeNull();
    }
    expect(sortSpy).toHaveBeenCalledTimes(0);
  });

  it('routes mobile image/avatar/logo/capture/draft/hostedHtml base64 codecs through canonical @/encryption/base64 with reusable UTF-8 codecs', async () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    const avatar = createAccountAvatarSource({ bytes: pngBytes, mimeType: 'image/png' });
    expect(avatar.status).toBe('ok');
    expect(stats.encodeCalls).toBe(1);

    const logo = createTeamLogoSource({ bytes: pngBytes, mimeType: 'image/png' });
    expect(logo.status).toBe('ok');
    expect(stats.encodeCalls).toBe(2);

    const captureProvider = createBrowserAnnotationCaptureProvider({
      captureScreenshot: () => ({
        ok: true,
        snapshot: { bytes: pngBytes, mimeType: 'image/png', width: 100, height: 100, sizeBytes: pngBytes.byteLength },
      }),
    });
    const captured = await captureProvider.captureViewport({
      browserSessionId: 'b1',
      viewId: 'v1',
      adapterKind: 'localPreview',
      browserTarget: { kind: 'externalUrl', targetId: 'browserTarget:test', url: 'https://preview.happier.test/' },
      navigationGeneration: 1,
      capturedAtMs: 1,
    });
    expect(captured.status).toBe('captured');
    expect(stats.encodeCalls).toBe(3);

    // admitComposerDraftItems: canonical encodeBase64 + reusable TextEncoder across 5 calls
    const OriginalEncoder = globalThis.TextEncoder;
    let encoderAllocs = 0;
    globalThis.TextEncoder = function () {
      encoderAllocs += 1;
      return new OriginalEncoder();
    } as unknown as typeof TextEncoder;
    try {
      for (let i = 0; i < 5; i += 1) {
        const res = admitComposerDraftItems({
          items: [{ kind: 'image', source: { kind: 'memory', name: 'shot.png', mimeType: 'image/png', bytes: pngBytes } }],
          windowText: { name: 'note.txt', text: `hello ${i}` },
        });
        expect(res.status).toBe('admitted');
      }
    } finally {
      globalThis.TextEncoder = OriginalEncoder;
    }
    expect(stats.encodeCalls).toBe(8);
    expect(encoderAllocs).toBe(0);

    // sessionBoardHostedHtmlItem: canonical decodeBase64 + reusable TextDecoder across 5 calls
    const item = buildSessionBoardHostedHtmlItem({ title: 'Demo', html: '<p>Hello</p>' });
    expect(item).not.toBeNull();
    const OriginalDecoder = globalThis.TextDecoder;
    let decoderAllocs = 0;
    globalThis.TextDecoder = function (...args: ConstructorParameters<typeof TextDecoder>) {
      decoderAllocs += 1;
      return new OriginalDecoder(...args);
    } as unknown as typeof TextDecoder;
    try {
      for (let i = 0; i < 5; i += 1) {
        expect(readSessionBoardHostedHtmlItemText(item!)).toContain('<p>Hello</p>');
      }
    } finally {
      globalThis.TextDecoder = OriginalDecoder;
    }
    expect(stats.decodeCalls).toBe(5);
    expect(decoderAllocs).toBe(0);
  });
});
