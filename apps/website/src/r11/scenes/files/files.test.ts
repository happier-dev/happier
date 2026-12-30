// @vitest-environment jsdom
import { expect, it } from 'vitest';
import files from '../../data/files.js';
import { renderEditorialHtml } from '../../editorialRenderer';

it('has every chapter a jump link, another page or a saved link points to', () => {
    document.body.innerHTML = renderEditorialHtml('files', files);
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    // Mobile links to #conflict-safe.
    for (const id of [...jumps, 'follow', 'conflict-safe', 'multiplayer-loop', 'machine-lsp', 'editor-and-shell', 'editor-layout', 'ai-review-tabs', 'media-and-git', 'git-ship', 'media-stage', 'remote-docs-tabs']) expect(document.getElementById(id), id).not.toBeNull();
});

it('reads completely before a script runs', () => {
    document.body.innerHTML = renderEditorialHtml('files', files);
    for (const text of ['Caddyfile', 'Claude changed this file.', 'Definition', 'outfit.ts', 'fix: closing time on Sundays', 'catering.pdf', 'Fetch a folder', 'Look at something else', 'never replaces a file you haven’t saved']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
    for (const b of document.querySelectorAll('.ed button')) expect(b.textContent!.trim() || b.getAttribute('aria-label'), b.outerHTML).toBeTruthy();
});
