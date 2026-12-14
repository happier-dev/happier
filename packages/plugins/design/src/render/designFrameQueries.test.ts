// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { DesignStylesheetV1Schema } from '../artifacts/designMarkup.js';
import { createPricingWork } from '../testkit/pricingWork.js';
import { compileDesignRenderDocument } from './compileDesignRenderDocument.js';
import { attachDesignFrameRenderer, designFrameQueryCss } from './renderDesignFrame.js';

describe('a frame’s width queries mean the frame’s width', () => {
  it('turns width and height media queries into container queries and leaves the rest alone', () => {
    const css = DesignStylesheetV1Schema.parse(
      '@media (max-width: 600px) { .nav { gap: 8px } }\n'
        + '@media screen and (min-width: 768px) and (max-width: 1023px) { .a { color: red } }\n'
        + '@media (prefers-color-scheme: dark) { .b { color: white } }\n'
        + '@media print { .c { display: none } }',
    );
    const rewritten = designFrameQueryCss(css);
    expect(rewritten).toContain('@container (max-width: 600px)');
    expect(rewritten).toContain('@container (min-width: 768px) and (max-width: 1023px)');
    expect(rewritten).toContain('@media (prefers-color-scheme: dark)');
    expect(rewritten).toContain('@media print');
    expect(rewritten).not.toMatch(/@media[^{]*width/u);
  });

  it('the canvas and the render document read the same rewritten stylesheet', async () => {
    const work = createPricingWork();
    const frame = work.frames['pricing-page']!;
    expect(frame.stylesheet).toMatch(/@media[^{]*max-width/u);
    const document_ = compileDesignRenderDocument({ frame, viewport: { width: 390, height: 844 }, tokens: {} });
    expect(document_).toContain('@container (max-width');
    const host = document.createElement('div');
    document.body.append(host);
    const renderer = attachDesignFrameRenderer(host, {});
    renderer.render({ frame, width: 390, height: 844, tokens: {} });
    const sheet = host.shadowRoot!.querySelector<HTMLLinkElement>('link[data-sc-frame-css]')!;
    const css = await (await fetch(sheet.href)).text();
    expect(css).toContain('@container (max-width');
    expect(css).not.toMatch(/@media[^{]*max-width/u);
    renderer.dispose();
    host.remove();
  });
});
