// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { installWebLayoutBridge, measureWebLayout } from './measureWebLayout';

installWebLayoutBridge();

afterEach(() => document.body.replaceChildren());

function createChangingLayout() {
    const container = document.createElement('div');
    const field = document.createElement('div');
    field.dataset.testid = 'field';
    field.style.height = '10px';
    container.append(field);
    document.body.append(container);
    return { container, field };
}

describe('real browser layout convergence', () => {
    it('lets a cell with both a least width and a least height give way to its neighbour, as the app does', async () => {
        const { container, field } = createChangingLayout();
        Object.assign(field.style, { display: 'flex', width: '200px' });
        const name = document.createElement('div');
        Object.assign(name.style, { flexShrink: '1', minWidth: '0px', minHeight: '28px', overflow: 'visible' });
        const words = document.createElement('div');
        words.style.width = '300px';
        name.append(words);
        const figure = document.createElement('div');
        figure.dataset.testid = 'figure';
        Object.assign(figure.style, { flexShrink: '0', width: '50px', height: '10px' });
        field.append(name, figure);

        const layout = await measureWebLayout(container, { viewport: { width: 390, height: 300 } });
        expect(layout.rect('figure').right).toBe(200);
    });

    it('distinguishes visible touch reach from an overflowing child cut by its host', async () => {
        const { container, field } = createChangingLayout();
        Object.assign(field.style, { position: 'relative', width: '80px', height: '32px' });
        const reach = document.createElement('div');
        reach.setAttribute('aria-hidden', 'true');
        Object.assign(reach.style, { position: 'absolute', top: '-6px', bottom: '-6px', left: '0', right: '0' });
        field.append(reach, document.createTextNode('Overview'));

        const visible = await measureWebLayout(container, { viewport: { width: 390, height: 300 } });
        expect(visible.rect('field').clipped).toBe(false);

        field.style.overflow = 'hidden';
        const hidden = await measureWebLayout(container, { viewport: { width: 390, height: 300 } });
        expect(hidden.rect('field').clipped).toBe(true);
    });

    it('preserves the document input modality and theme variables for the loaded global keyboard ring', async () => {
        const { container, field } = createChangingLayout();
        field.tabIndex = 0;
        const html = document.documentElement;
        const previousModality = html.getAttribute('data-happier-input-modality');
        const previousStyle = html.getAttribute('style');
        const theme = document.createElement('style');
        theme.textContent = readFileSync(resolve(process.cwd(), 'sources/theme.css'), 'utf8');
        document.head.append(theme);
        html.style.setProperty('--colors-border-focus', '#0a84ff');
        try {
            html.setAttribute('data-happier-input-modality', 'pointer');
            const pointer = await measureWebLayout(container, {
                viewport: { width: 390, height: 300 }, focusedTestId: 'field',
            });
            expect(pointer.rect('field').outlineStyle).toBe('none');
            html.setAttribute('data-happier-input-modality', 'keyboard');
            const keyboard = await measureWebLayout(container, {
                viewport: { width: 390, height: 300 }, focusedTestId: 'field',
            });
            expect(keyboard.rect('field').outlineStyle).toBe('solid');
            expect(keyboard.rect('field').outlineWidth).toBe(2);
        } finally {
            theme.remove();
            if (previousModality === null) html.removeAttribute('data-happier-input-modality');
            else html.setAttribute('data-happier-input-modality', previousModality);
            if (previousStyle === null) html.removeAttribute('style');
            else html.setAttribute('style', previousStyle);
        }
    });

    it('never rings a heading or region that script focused as a landing, even after a key press', async () => {
        const container = document.createElement('div');
        const heading = document.createElement('h1');
        heading.dataset.testid = 'heading';
        heading.tabIndex = -1;
        heading.textContent = 'id 3';
        const region = document.createElement('section');
        region.dataset.testid = 'region';
        region.tabIndex = -1;
        region.textContent = 'Tables';
        const control = document.createElement('div');
        control.dataset.testid = 'control';
        control.setAttribute('role', 'tab');
        control.tabIndex = -1;
        control.textContent = 'Structure';
        container.append(heading, region, control);
        document.body.append(container);
        const html = document.documentElement;
        const previousModality = html.getAttribute('data-happier-input-modality');
        const previousStyle = html.getAttribute('style');
        const theme = document.createElement('style');
        theme.textContent = readFileSync(resolve(process.cwd(), 'sources/theme.css'), 'utf8');
        document.head.append(theme);
        html.style.setProperty('--colors-border-focus', '#0a84ff');
        try {
            // A key pressed while the landing holds focus (J to move a row) makes it `:focus-visible` in Chromium.
            html.setAttribute('data-happier-input-modality', 'keyboard');
            for (const testId of ['heading', 'region']) {
                const landed = await measureWebLayout(container, { viewport: { width: 390, height: 300 }, focusedTestId: testId, keyAfterFocus: 'j' });
                expect(landed.rect(testId).outlineStyle).toBe('none');
            }
            // A roving control reached by arrow keys has tabindex -1 too, and keeps its keyboard ring.
            const roving = await measureWebLayout(container, { viewport: { width: 390, height: 300 }, focusedTestId: 'control', keyAfterFocus: 'j' });
            expect(roving.rect('control').outlineStyle).toBe('solid');
        } finally {
            theme.remove();
            if (previousModality === null) html.removeAttribute('data-happier-input-modality');
            else html.setAttribute('data-happier-input-modality', previousModality);
            if (previousStyle === null) html.removeAttribute('style');
            else html.setAttribute('style', previousStyle);
        }
    });

    it('measures content revealed by the host scrolling on both axes', async () => {
        const { container, field } = createChangingLayout();
        Object.assign(field.style, { position: 'relative', width: '100px', height: '80px', overflow: 'auto' });
        const content = document.createElement('div');
        Object.assign(content.style, { position: 'relative', width: '260px', height: '240px' });
        const control = document.createElement('button');
        control.dataset.testid = 'revealed-control';
        control.textContent = 'Continue';
        Object.assign(control.style, { position: 'absolute', top: '120px', left: '145px' });
        content.append(control);
        field.append(content);
        field.scrollTop = 110;
        field.scrollLeft = 120;

        const layout = await measureWebLayout(container, {
            viewport: { width: 390, height: 300 }, settle: (replay) => replay(),
        });
        const viewport = layout.rect('field');
        const revealed = layout.rect('revealed-control');
        expect(revealed).toMatchObject({ top: viewport.top + 10, left: viewport.left + 25, receivesPointer: true });
        expect(control.getBoundingClientRect()).toMatchObject({ top: revealed.top, left: revealed.left });
    });

    it('measures the final browser geometry after the layout feedback settles', async () => {
        const { container, field } = createChangingLayout();
        let pass = 0;
        const measurement = await measureWebLayout(container, {
            viewport: { width: 390, height: 300 },
            settle: async (replay) => {
                await replay();
                pass += 1;
                if (pass <= 3) field.style.height = `${10 + pass}px`;
                // A single unchanged pass is insufficient: a later layout effect can still resize it.
                if (pass === 5) field.style.height = '14px';
            },
        });
        expect(measurement.rect('field').height).toBe(14);
        expect(field.getBoundingClientRect().height).toBe(14);
    });

    it('refuses a measurement when layout feedback is still changing at exhaustion', async () => {
        const { container, field } = createChangingLayout();
        let changes = 0;
        await expect(measureWebLayout(container, {
            viewport: { width: 390, height: 300 },
            settle: async (replay) => {
                await replay();
                // This layout does settle, but only after the helper's current resource boundary.
                if (changes < 9) field.style.height = `${10 + ++changes}px`;
            },
        })).rejects.toThrow(/measureWebLayout.*did not settle/u);
    });

    it.each<['absolute' | 'static', string]>([['absolute', 'settles'], ['static', 'keeps measuring']])('with %s rows, %s when their order alone changes', async (position) => {
        const { container, field } = createChangingLayout();
        const rows = ['first', 'second'].map((testId, index) => {
            const row = document.createElement('div');
            row.dataset.testid = testId;
            Object.assign(row.style, { position, top: `${index * 20}px`, height: `${20 + index}px` });
            return row;
        });
        const list = document.createElement('div');
        // The list's pinned heading stays in the flow beside its positioned rows.
        const heading = document.createElement('div');
        heading.style.height = '8px';
        list.append(heading, ...rows);
        container.append(list);
        let pass = 0;
        const measured = measureWebLayout(container, {
            viewport: { width: 390, height: 300 },
            settle: async (replay) => {
                await replay();
                pass += 1;
                if (pass <= 5) field.style.height = `${10 + pass}px`;
                // A virtualized list puts its positioned rows in reading order half a second after the last one moved.
                if (pass === 7) list.append(rows[0]!);
            },
        });
        if (position === 'static') await expect(measured).rejects.toThrow(/did not settle/u);
        else expect((await measured).rect('second').top).toBe(20);
    });

    it('replays an existing platform observer after the harness module is reloaded', async () => {
        const { container, field } = createChangingLayout();
        // RNW caches its ResizeObserver independently of the test module's lifetime.
        const observer = new window.ResizeObserver(() => {
            field.textContent = String(field.getBoundingClientRect().height);
        });
        observer.observe(field);
        try {
            vi.resetModules();
            const refreshed = await import('./measureWebLayout');
            refreshed.installWebLayoutBridge();
            await refreshed.measureWebLayout(container, {
                viewport: { width: 390, height: 300 }, settle: (replay) => replay(),
            });
            expect(field.textContent).toBe('10');
        } finally {
            observer.disconnect();
        }
    });
});

it('measures text in the fonts the App ships, whatever this computer has installed', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    // In the fallback every letter is equally wide; in Inter an i is much narrower than a W.
    host.innerHTML = ['Inter-SemiBold', 'Inter-Italic', 'Inter'].map((family, index) => ['iiii', 'WWWW'].map((text) =>
        `<span data-testid="${text}-${index}" style="align-self:flex-start;font-family:${family},monospace">${text}</span>`).join('')).join('');
    try {
        const layout = await measureWebLayout(host, { viewport: { width: 400, height: 200 } });
        for (const index of [0, 1, 2]) {
            expect(layout.rect(`iiii-${index}`).width).toBeLessThan(layout.rect(`WWWW-${index}`).width / 2);
        }
    } finally {
        host.remove();
    }
});
