import { expect, it } from 'vitest';

import { DesignWorkV1Schema } from './designWorkV1.js';

const utf8 = new TextEncoder();
const text = new TextDecoder();
const ids = ['Frame', 'frame', 'CON'];
const work = DesignWorkV1Schema.parse({
    v: 1, kind: 'design_work.v1', roots: ['CON', 'Frame', 'frame'], breakpoints: [1200, 360],
    nodes: Object.fromEntries(ids.map(id => [id, { kind: 'frame', title: id, children: [] }])),
    frames: Object.fromEntries(ids.map(frameId => [frameId, {
        frameId, frameRevision: 42, styles: { width: '200px' }, stylesheet: '.photo { width: 48px; }\n',
        layerTree: { roots: ['heading', 'image'], nodes: {
            heading: { kind: 'element', namespace: 'html', tag: 'h1', attributes: { 'data-design-lock': 'true' }, styles: {}, children: ['label'] },
            label: { kind: 'text', text: 'Hello & welcome\r\n ' },
            image: { kind: 'element', namespace: 'html', tag: 'img', attributes: { class: 'photo' }, styles: {}, children: [], assetId: 'imageAsset' },
        } },
    }])),
    viewports: [], themeModes: [], assets: ['imageAsset'],
});

it('round trips ordered Work and layer roots, media binding, styles, locks and CRLF with portable distinct frame paths', async () => {
    const { computeRepoFrameRevision, decodeDesignRepoFrame, decodeDesignRepoManifest, decodeDesignRepoWork, encodeDesignRepoFrame,
        encodeDesignRepoManifest, createDesignRepoFrameEntries } = await import('./designRepoFormat.js');
    const frames = createDesignRepoFrameEntries(work.frames);
    const manifest = decodeDesignRepoManifest(encodeDesignRepoManifest({
        v: 1, title: 'Launch', roots: work.roots, nodes: work.nodes, breakpoints: work.breakpoints,
        viewports: [], themeModes: [], frames, assets: { imageAsset: { file: 'assets/imageAsset.png', mime: 'image/png' } }, fontFaces: [],
    }, '\r\n'));
    expect(manifest.eol).toBe('\r\n');
    expect(manifest.value.roots).toEqual(work.roots);
    expect(manifest.value.breakpoints).toEqual(work.breakpoints);
    const paths = Object.values(frames).map(frame => frame.file.toLowerCase());
    expect(new Set(paths).size).toBe(ids.length);
    expect(paths).not.toContain('frames/con.html');
    const entry = manifest.value.frames.Frame!;
    const frame = work.frames.Frame!;
    const encoded = encodeDesignRepoFrame(frame, { html: '\r\n', css: '\r\n' });
    expect(text.decode(encoded.html)).toContain('data-node-id="heading"');
    expect(text.decode(encoded.html)).not.toMatch(/(?<!\r)\n/u);
    expect(text.decode(encoded.css)).toBe('.photo { width: 48px; }\r\n');
    const revived = decodeDesignRepoFrame(entry, encoded.html, encoded.css);
    expect(revived.diagnostics).toEqual([]);
    expect(revived.frame).toEqual({ ...frame, stylesheet: '.photo { width: 48px; }\r\n',
        frameRevision: computeRepoFrameRevision(encoded.html, encoded.css) });
    expect(revived.frame.frameRevision).toBeGreaterThan(0);
    expect(computeRepoFrameRevision(encoded.html, utf8.encode('.photo { width: 49px; }\r\n'))).not.toBe(revived.frame.frameRevision);
    expect(text.decode(encodeDesignRepoManifest(manifest.value, manifest.eol))).not.toMatch(/frameRevision|frameHashes/u);

    const files = new Map<string, Uint8Array>();
    for (const { id, file, stylesheetFile } of Object.values(frames)) {
        const operands = encodeDesignRepoFrame(work.frames[id]!);
        files.set(file, operands.html);
        files.set(stylesheetFile!, operands.css!);
    }
    const whole = decodeDesignRepoWork(manifest.value, files);
    expect(whole.diagnostics).toEqual([]);
    expect(whole.work).toEqual({ ...work, frames: Object.fromEntries(ids.map(id => [id, {
        ...work.frames[id]!, frameRevision: computeRepoFrameRevision(files.get(frames[id]!.file)!, files.get(frames[id]!.stylesheetFile!)),
    }])) });
});

it('rejects absolute paths, traversal, reserved filenames and case aliases before opening operands', async () => {
    const { createDesignRepoFrameEntries, decodeDesignRepoManifest } = await import('./designRepoFormat.js');
    const frames = createDesignRepoFrameEntries(work.frames);
    const manifest = { v: 1, title: 'Launch', roots: work.roots, nodes: work.nodes, viewports: [], themeModes: [],
        frames, assets: {}, fontFaces: [] };
    const alias = `frames/${frames.frame!.file.slice('frames/'.length, -'.html'.length).toUpperCase()}.html`;
    for (const file of ['frames/../outside.html', '/tmp/frame.html', 'C:\\frame.html', 'frames/con.html', alias]) {
        expect(() => decodeDesignRepoManifest(utf8.encode(JSON.stringify({ ...manifest, frames: { ...frames, Frame: { ...frames.Frame, file } } })))).toThrow();
    }
    for (const file of ['assets/../../escape.png', 'assets\\escape.png']) {
        expect(() => decodeDesignRepoManifest(utf8.encode(JSON.stringify({ ...manifest, assets: { imageAsset: { file, mime: 'image/png' } } })))).toThrow();
    }
    expect(() => decodeDesignRepoManifest(utf8.encode(JSON.stringify({ ...manifest,
        designSystemRef: { kind: 'repo', designMdPath: 'DESIGN.md', tokensCssPath: '../tokens.css' } })))).toThrow();
});

it('strips executable tags, event handlers and external URLs through the scene allowlist and reports source lines', async () => {
    const { decodeDesignRepoFrame } = await import('./designRepoFormat.js');
    const { compileDesignRenderDocument } = await import('../render/compileDesignRenderDocument.js');
    const html = utf8.encode('<h1>Safe</h1>\n<script>bad()</script>\n<img onerror="bad()" src="javascript:bad()">');
    const entry = { id: 'hero', file: 'frames/hero.html', rootOrder: [], stylesheetFile: 'frames/hero.css' };
    const css = utf8.encode('h1 { color: red; }\n@import "https://bad.test/style.css";');
    const frame = decodeDesignRepoFrame(entry, html, css);
    expect(frame.diagnostics).toEqual(expect.arrayContaining([
        expect.objectContaining({ code: 'unsupported_markup', file: 'frames/hero.html', line: 2 }),
        expect.objectContaining({ code: 'unsupported_markup', file: 'frames/hero.html', line: 3 }),
        expect.objectContaining({ code: 'unsupported_markup', file: 'frames/hero.css', line: 2 }),
    ]));
    expect(JSON.stringify(frame.frame.layerTree)).not.toMatch(/script|onerror|bad\(/u);
    expect(decodeDesignRepoFrame(entry, html, css).frame.layerTree).toEqual(frame.frame.layerTree);
    const rendered = compileDesignRenderDocument({ frame: frame.frame, viewport: { width: 400, height: 800 }, tokens: {} });
    expect(rendered).toContain('Safe');
    expect(rendered).not.toMatch(/<script|onerror|javascript:|bad\.test/u);
});

it('retains authored data attributes and an SVG layer moved outside an SVG root', async () => {
    const { decodeDesignRepoFrame, encodeDesignRepoFrame } = await import('./designRepoFormat.js');
    const frame = { ...work.frames.Frame!, layerTree: { roots: ['shape'], nodes: {
        shape: { kind: 'element', namespace: 'svg', tag: 'path', attributes: { 'data-node-id': 'from-import', d: 'M 0 0 L 1 1' }, styles: {}, children: [] },
    } } } as const;
    const candidate = DesignWorkV1Schema.shape.frames.parse({ Frame: frame }).Frame!;
    const bytes = encodeDesignRepoFrame(candidate);
    const decoded = decodeDesignRepoFrame({ id: 'Frame', file: 'frames/one.html', rootOrder: ['shape'] }, bytes.html);
    expect(decoded.diagnostics).toEqual([]);
    expect(decoded.frame.layerTree).toEqual(frame.layerTree);
});
