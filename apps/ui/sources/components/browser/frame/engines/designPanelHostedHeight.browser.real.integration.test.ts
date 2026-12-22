import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { expect, it } from 'vitest';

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
