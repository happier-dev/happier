// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import cliSdk from '../../data/cli-sdk.js';
import { renderEditorialHtml } from '../../editorialRenderer';

const open = () => { document.body.innerHTML = renderEditorialHtml('cli-sdk', cliSdk); return document.body.textContent!.replace(/\s+/g, ' '); };
afterEach(() => { document.body.innerHTML = ''; });

it('keeps every place other pages and saved links point to', () => {
    open();
    for (const id of ['ecosystem', 'ways-in', 'console', 'what-you-get', 'same-sessions', 'ci-workflows', 'one-job-keys', 'same-rules', 'faq', 'cs-tab-cli', 'cs-tab-mcp', 'cs-tab-sdk', 'cs-tab-api-keys']) expect(document.querySelectorAll(`#${id}`), id).toHaveLength(1);
});

it('reads completely before a script runs', () => {
    const said = open();
    for (const text of ['session created', 'session.message.send', 'Claude wants to run pnpm test', '"state": "failed"', 'Deploy to Production web', 'ran once', 'Shown once when you created it', 'Never the wrong machine']) expect(said).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('copies an example exactly as it is shown', () => {
    open();
    const examples = [...document.querySelectorAll('.cs__code')];
    expect(examples).toHaveLength(17);
    for (const example of examples) expect(example.querySelector('code')!.textContent).toBe(example.querySelector('textarea')!.value);
});

it('names every control', () => {
    open();
    expect([...document.querySelectorAll('button')].filter((b) => !(b.getAttribute('aria-label') || b.textContent)!.trim())).toHaveLength(0);
});
