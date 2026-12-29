// @vitest-environment jsdom
import { existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { HTML } from '../pages/html/home';
import { FEATURE_GROUPS } from '../navigation';

const page = new DOMParser().parseFromString(HTML, 'text/html');
const scenes = [...page.querySelectorAll('.scenes > section')];

describe('Home', () => {
    it('reads in the approved order', () => {
        const names = [...page.querySelectorAll<HTMLElement>('body > section, .scenes > section')].map((s) => s.dataset.scene ?? (s.id || s.className));
        expect(names).toEqual(['hero', 's proof', 'swarm', 'needs', 'workflow', 'goal', 'steer', 'index', 'laptop', 'phone', 'terminal', 'switch', 'notch', 'voice', 'assistant', 'factory', 'point', 'design', 'documents', 'database', 'reviews', 'testing', 'sandbox', 'approvals', 'undo', 'ship', 'tell-me-when', 'visitors', 'bots', 'repeat', 'memory', 'team', 'slack', 'boards', 'people', 'plans', 'old-computers', 'app', 'privacy', 'own', 'faq', 'dusk']);
    });

    it('says everything in its HTML: a named heading per section and all questions with their answers', () => {
        for (const section of scenes) {
            const heading = page.getElementById(section.getAttribute('aria-labelledby') ?? '');
            expect(heading?.textContent?.trim(), section.id).toBeTruthy();
            expect(section.contains(heading), section.id).toBe(true);
        }
        const questions = [...page.querySelectorAll('#faq details.qa')];
        expect(questions).toHaveLength(26);
        expect(questions.filter((q) => !q.querySelector('p')?.textContent)).toEqual([]);
    });

    it('offers no install while nobody can install 0.3', () => {
        expect(page.body.textContent).not.toMatch(/happier\.dev\/install|install \| bash/);
        expect(page.getElementById('dusk')?.textContent).toContain('Join 0.3 Alpha');
    });

    it('starts each scene from a module of its own', () => {
        const names = scenes.flatMap((s) => (s instanceof HTMLElement && s.dataset.scene ? [s.dataset.scene] : []));
        expect(names.filter((name) => !existsSync(path.join(import.meta.dirname, 'scenes', `${name}.js`)))).toEqual([]);
    });

    it('leads from every scene to a page that exists', () => {
        const pages = new Set([...FEATURE_GROUPS.flatMap((g) => g.items.map((i) => i.href)), '/features/software-factory', '/security', '/features', '/use-cases']);
        const links = scenes.filter((s) => s.id !== 'get-started' && s.id !== 'faq').map((s) => s.querySelector('.sc__more a')?.getAttribute('href'));
        expect(links.filter((href) => !href || !pages.has(href.split('#')[0]))).toEqual([]);
    });

    it('keeps the addresses people already link to, each once', () => {
        const ids = [...page.querySelectorAll('[id]')].map((e) => e.id);
        expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
        const kept = ['hero', 'install', 'room', 'index', 'together', 'bots', 'production', 'everywhere', 'team', 'setup', 'run-anywhere', 'toolbox', 'modular', 'yours', 'seat', 'how', 'own', 'get-started', 'apps', 'faq', 'faq-free', 'faq-limits', 'dusk'];
        expect(kept.filter((id) => !ids.includes(id))).toEqual([]);
    });
});
