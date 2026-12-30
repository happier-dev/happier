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

it('reopens ordinary HTML void elements and named entities in Studio-produced files without changing siblings', async () => {
    const { decodeDesignRepoFrame, encodeDesignRepoFrame } = await import('./designRepoFormat.js');
    const original = work.frames.Frame!;
    const entry = { id: 'Frame', file: 'frames/one.html' };
    const encoded = encodeDesignRepoFrame(original, { html: '\r\n', css: '\r\n' });
    const html = text.decode(encoded.html)
        .replace('Hello &amp; welcome', 'Two&nbsp;words &copy;')
        .replace(/(<img[^>]+) \/>/u, '$1>')
        .replace('</div>', '  <p data-node-id="after"><!--design-text:"after-text"-->After image</p>\r\n</div>');
    const opened = decodeDesignRepoFrame(entry, utf8.encode(html), encoded.css);
    expect(opened.diagnostics).toEqual([]);
    expect(opened.frame.layerTree.roots).toEqual(['heading', 'image', 'after']);
    expect(opened.frame.layerTree.nodes.image).toMatchObject({ children: [], assetId: 'imageAsset' });
    expect(opened.frame.layerTree.nodes.label).toEqual({ kind: 'text', text: 'Two\u00a0words \u00a9\r\n ' });
    opened.frame.layerTree.nodes['after-text'] = { kind: 'text', text: 'Edited sibling' };
    const saved = encodeDesignRepoFrame(opened.frame, { html: '\r\n', css: '\r\n' });
    const reopened = decodeDesignRepoFrame(entry, saved.html, saved.css);
    expect(reopened.diagnostics).toEqual([]);
    expect(reopened.frame.layerTree).toEqual(opened.frame.layerTree);
    expect(text.decode(saved.html)).not.toMatch(/(?<!\r)\n/u);
});

it('reopens a Studio-written frame with a hand-added one-line layer without adding a whitespace layer', async () => {
    const { decodeDesignRepoFrame, encodeDesignRepoFrame } = await import('./designRepoFormat.js');
    const label = (tag: string, child: string) => ({
        kind: 'element' as const, namespace: 'html' as const, tag, attributes: {}, styles: {}, children: [child],
    });
    const layerTree = {
        roots: ['headline', 'subtitle'],
        nodes: {
            headline: label('div', 'headline-text'),
            'headline-text': { kind: 'text' as const, text: 'From Git' },
            subtitle: label('span', 'subtitle-text'),
            'subtitle-text': { kind: 'text' as const, text: 'In the checkout' },
        },
    };
    const entry = { id: 'Frame', file: 'frames/one.html' };
    const encoded = encodeDesignRepoFrame({ ...work.frames.Frame!, layerTree });
    const html = text.decode(encoded.html).replace(/(\n<\/div>\s*)$/u,
        '\n  <span data-node-id="checkout-added">Added outside Studio</span>$1');
    const opened = decodeDesignRepoFrame(entry, utf8.encode(html), encoded.css, true);
    expect(opened.diagnostics).toEqual([]);

    const tree = opened.frame.layerTree;
    expect(tree.roots).toEqual(['headline', 'subtitle', 'checkout-added']);
    const added = tree.nodes['checkout-added'];
    expect(added).toMatchObject({ kind: 'element', tag: 'span' });
    if (added?.kind !== 'element') throw new Error('Expected the checkout layer.');
    expect(added.children.map(id => tree.nodes[id])).toEqual([{ kind: 'text', text: 'Added outside Studio' }]);
    for (const [id, node] of Object.entries(layerTree.nodes)) expect(tree.nodes[id]).toEqual(node);

    tree.nodes['headline-text'] = { kind: 'text', text: 'Saved heading' };
    const saved = encodeDesignRepoFrame(opened.frame, opened.eol, opened.layout);
    expect(decodeDesignRepoFrame(entry, saved.html, saved.css).frame.layerTree).toEqual(tree);
});

it.each([['p', 'div'], ['li', 'li'], ['tr', 'tr'], ['td', 'td']] as const)(
    'reopens Studio-saved <%s> with a <%s> child without HTML implied closing', async (parentTag, childTag) => {
        const { decodeDesignRepoFrame, encodeDesignRepoFrame } = await import('./designRepoFormat.js');
        const frame = DesignWorkV1Schema.shape.frames.parse({ Frame: {
            ...work.frames.Frame!, layerTree: { roots: ['parent', 'after'], nodes: {
                parent: { kind: 'element', namespace: 'html', tag: parentTag, attributes: {}, styles: {}, children: ['block'] },
                block: { kind: 'element', namespace: 'html', tag: childTag, attributes: {}, styles: {}, children: ['label'] },
                label: { kind: 'text', text: 'Nested block' },
                after: { kind: 'element', namespace: 'html', tag: 'span', attributes: {}, styles: {}, children: [] },
            } },
        } }).Frame!;
        const bytes = encodeDesignRepoFrame(frame);
        const opened = decodeDesignRepoFrame({ id: 'Frame', file: 'frames/one.html' }, bytes.html, bytes.css);
        expect(opened.frame.layerTree).toEqual(frame.layerTree);
        expect(opened.diagnostics).toEqual([]);
    },
);

it('retains nested SVG title layers in repo bytes rather than treating them as HTML raw text', async () => {
    const { decodeDesignRepoFrame, encodeDesignRepoFrame } = await import('./designRepoFormat.js');
    const frame = DesignWorkV1Schema.shape.frames.parse({ Frame: {
        ...work.frames.Frame!, layerTree: { roots: ['title', 'after'], nodes: {
            title: { kind: 'element', namespace: 'svg', tag: 'title', attributes: {}, styles: {}, children: ['span'] },
            span: { kind: 'element', namespace: 'svg', tag: 'tspan', attributes: {}, styles: {}, children: ['label'] },
            label: { kind: 'text', text: 'Nested title & description' },
            after: { kind: 'element', namespace: 'svg', tag: 'path', attributes: { d: 'M 0 0 L 1 1' }, styles: {}, children: [] },
        } },
    } }).Frame!;
    const bytes = encodeDesignRepoFrame(frame);
    const opened = decodeDesignRepoFrame({ id: 'Frame', file: 'frames/one.html' }, bytes.html, bytes.css);
    expect(opened.frame.layerTree).toEqual(frame.layerTree);
    expect(opened.diagnostics).toEqual([]);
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
    const entry = { id: 'hero', file: 'frames/hero.html', stylesheetFile: 'frames/hero.css' };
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
    const decoded = decodeDesignRepoFrame({ id: 'Frame', file: 'frames/one.html' }, bytes.html);
    expect(decoded.diagnostics).toEqual([]);
    expect(decoded.frame.layerTree).toEqual(frame.layerTree);
});
