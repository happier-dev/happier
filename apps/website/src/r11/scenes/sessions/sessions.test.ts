// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import sessions from '../../data/sessions.js';
import { renderEditorialHtml } from '../../editorialRenderer';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

it('has every chapter a jump link or a saved link points to', () => {
    document.body.innerHTML = renderEditorialHtml('sessions', sessions);
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    // Other pages and the docs link to these.
    for (const id of [...jumps, 'rich-transcript', 'controls', 'side-questions', 'agent-questions', 'side-chat', 'project-context', 'pick-up', 'same-setup', 'send-to-session', 'organize', 'bigger-jobs']) expect(document.getElementById(id), id).not.toBeNull();
});

it('reads completely before a script runs', () => {
    document.body.innerHTML = renderEditorialHtml('sessions', sessions);
    for (const text of ['Let people pick up their order on Sundays.', 'Run the checkout e2e suite when you are done.', 'Two fields. It fits on a small phone.', 'happier attach 8f2c', 'Here are 2 messages from Checkout retry.', '5 sessions in one studio.', 'Two didn’t arrive.', '6.2k of 8k', '90 sessions, sorted by project']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});
