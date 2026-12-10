import { describe, expect, it, vi } from 'vitest';
import { createCollectorHtmlStream } from './collectorHtmlStream';

describe('W79 Flow #32 collectorHtmlStream zero-copy UTF-8 body passthrough cost contract', () => {
  it('passes UTF-8 HTML body chunks straight through without TextDecoder decode + Buffer.from re-encode after </head>', async () => {
    const decoder = new TextDecoder('utf-8');
    const decodeSpy = vi.spyOn(decoder, 'decode');
    const written: Uint8Array[] = [];

    const stream = createCollectorHtmlStream({
      encoding: '',
      decoder,
      admitHead: (html) => html.replace('</head>', '<script src="/__collector.js"></script></head>'),
      write: (chunk) => { written.push(chunk); },
    });

    const encoder = new TextEncoder();
    await stream.write(encoder.encode('<!doctype html><html><head><title>Hi</title></head><body>'));
    const bodyChunk = encoder.encode('<div class="row">Hello world 🌍</div>\n'.repeat(100));
    for (let i = 0; i < 20; i += 1) {
      await stream.write(bodyChunk);
    }
    await stream.end();

    // Cost contract: decoder.decode runs ONLY on the head chunk (1 call), never on the 20 subsequent UTF-8 body chunks.
    expect(decodeSpy).toHaveBeenCalledTimes(1);

    const output = Buffer.concat(written.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength))).toString('utf8');
    expect(output).toContain('<script src="/__collector.js"></script></head><body>');
    expect(output.endsWith('<div class="row">Hello world 🌍</div>\n')).toBe(true);
  });

  it('still transcodes non-UTF-8 charsets (windows-1252) across all body chunks', async () => {
    const decoder = new TextDecoder('windows-1252');
    const decodeSpy = vi.spyOn(decoder, 'decode');
    const written: Uint8Array[] = [];

    const stream = createCollectorHtmlStream({
      encoding: '',
      decoder,
      admitHead: (html) => html,
      write: (chunk) => { written.push(chunk); },
    });

    await stream.write(Buffer.from('<html><head></head><body>', 'latin1'));
    // 0xe9 in windows-1252 is 'é' (UTF-8: 0xc3 0xa9).
    await stream.write(new Uint8Array([0x63, 0x61, 0x66, 0xe9, 0x3c, 0x2f, 0x62, 0x6f, 0x64, 0x79, 0x3e, 0x3c, 0x2f, 0x68, 0x74, 0x6d, 0x6c, 0x3e]));
    await stream.end();

    expect(decodeSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
    const output = Buffer.concat(written.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength))).toString('utf8');
    expect(output).toBe('<html><head></head><body>café</body></html>');
  });
});
