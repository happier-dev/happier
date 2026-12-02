import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');

function shellStylesheet() {
    const href = /<link rel="stylesheet" href="(data:text\/css;charset=utf-8,[^"]*)"/u.exec(html)?.[1];
    expect(href, 'the shell declares its stylesheet as a data: link').toBeDefined();
    // The URL parser drops tabs and line breaks before decoding, exactly as the browser reads the attribute.
    return decodeURIComponent(href!.replace(/[\t\n\r]/gu, '').slice('data:text/css;charset=utf-8,'.length));
}

it('paints the first frame with system type and the viewer theme from a CSP-safe data: stylesheet, not Times New Roman', () => {
    expect(html).not.toMatch(/<style[\s>]/u);
    const css = shellStylesheet();
    expect(css).toMatch(/body \{[^}]*font: [^;]*-apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif/u);
    expect(css).toMatch(/body \{[^}]*background: var\(--shell-bg\); color: var\(--shell-text\)/u);
    expect(css).toContain('@media (prefers-color-scheme: dark)');
    expect(css).toContain('html.dark {');
});

it('starts as a centred, busy loading line that the page status later reuses', () => {
    expect(html).toContain('<p id="status" role="status" aria-busy="true">Loading design work…</p>');
    const css = shellStylesheet();
    expect(css).toMatch(/#status \{[^}]*position: fixed; inset: 0;[^}]*align-items: center; justify-content: center/u);
    expect(css).toMatch(/#status\[aria-busy=true\]::before \{[^}]*animation: design-shell-spin/u);
    // Over a mounted page (Home, Project tab, an open Work) the status is a toast, so failures stay visible.
    expect(css).toContain('main:has(> div, > #work:not(:empty)) > #status:not(:empty)');
});
