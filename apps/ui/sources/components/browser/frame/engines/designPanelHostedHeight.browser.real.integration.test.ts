import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { expect, it } from 'vitest';
import { DESIGN_COLLABORATION_CSS } from '../../../../../../../packages/plugins/design/src/ui/editor/designCollaboration';
import { DESIGN_EDITOR_CSS } from '../../../../../../../packages/plugins/design/src/ui/editor/designEditorCss';
import { DESIGN_EDITOR_PARTS_CSS } from '../../../../../../../packages/plugins/design/src/ui/editor/designEditorParts';

it('lets the Design Panel shell shrink below its installed iframe viewport', async () => {
    const shell = await readFile(new URL('../../../../../../../packages/plugins/design/src/ui/hosted-web/design-page/index.html', import.meta.url), 'utf8');
    // Keep the real shell CSS. The mounted React body is represented by controlled content dimensions.
    const shellWithCard = shell.replace(/<script type="module"[^>]+><\/script>/u, '');
    const browser = await chromium.launch();
    try {
        const page = await browser.newPage();
        const hostUrl = 'http://design-panel.test/';
        await page.route(hostUrl, route => route.fulfill({
            contentType: 'text/html',
            body: '<iframe title="Design shell" sandbox="" style="height:600px"></iframe>',
        }));
        await page.goto(hostUrl);
        await page.evaluate(html => {
            document.querySelector('iframe')!.srcdoc = html;
        }, shellWithCard);
        const guest = page.frameLocator('iframe');
        const work = guest.locator('#work');
        await work.waitFor({ state: 'attached' });
        const measure = () => work.evaluate(() => Math.ceil(Math.max(
            document.documentElement.getBoundingClientRect().height, document.body.scrollHeight,
        )));
        const resize = (height: number) => work.evaluate((element, height) => {
            const panel = element.querySelector<HTMLElement>('[data-design-panel]') ?? document.createElement('div');
            panel.setAttribute('data-design-panel', '');
            panel.style.height = `${height}px`;
            if (!panel.isConnected) element.append(panel);
        }, height);
        await expect.poll(measure).toBe(600);
        await resize(453);
        expect(await measure()).toBe(453);
        await resize(640);
        expect(await measure()).toBe(640);
        await resize(410);
        expect(await measure()).toBe(410);
        // Feedback, Refine and draft preview replace the card with an editor that fills its canvas.
        const canvasHeight = await work.evaluate(element => {
            const editor = document.createElement('section');
            const close = document.createElement('button');
            close.textContent = 'Close feedback';
            const canvas = document.createElement('div');
            editor.append(close, canvas);
            element.append(editor);
            (element.firstElementChild as HTMLElement).hidden = true;
            return canvas.getBoundingClientRect().height;
        });
        expect(await measure()).toBe(600);
        expect(canvasHeight).toBeGreaterThan(500);
    } finally {
        await browser.close();
    }
});

it.each([[541, 584], [390, 760]])('keeps an agent’s proposal within reach below the title bar at %i×%i', async (width, height) => {
    const browser = await chromium.launch();
    try {
        const page = await browser.newPage({ viewport: { width, height } });
        // The shipped CSS lays out the compact editor's own elements in their order in the editor.
        await page.setContent(`<style>body{margin:0}${DESIGN_EDITOR_CSS}${DESIGN_EDITOR_PARTS_CSS}${DESIGN_COLLABORATION_CSS}</style>
            <div class="dce dce-touch" style="height:100vh">
                <div class="dce-ttop"><button class="dce-flt dce-tcirc">Back</button><div class="dce-flt dce-ttitle"><b>Welcome</b></div></div>
                <div class="dce-canvas"></div>
                <button class="dce-propchip"><i></i>Agent proposed a change · Review</button>
            </div>`);
        await page.getByRole('button', { name: /Review/ }).click({ timeout: 5_000 });
        const box = await page.getByRole('button', { name: /Review/ }).boundingBox();
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    } finally { await browser.close(); }
});
