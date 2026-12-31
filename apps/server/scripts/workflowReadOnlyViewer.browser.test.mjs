import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

import '../../../packages/cli-common/registerSourceRuntime.mjs';
import { loadPublicShareViewerBrowserFixture } from './publicShareViewerBrowserFixture.mjs';

const [
    { ARTIFACT_HTML_SHELL_CSP_V1 },
    { WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 },
    { encodePlainArtifactStoredContent },
    { WorkflowDefinitionArtifactBodyV1Schema },
    { renderPublicShareViewerLandingHtml },
] = await Promise.all([
    import('../../../packages/protocol/src/artifacts/artifactHtmlDocumentV1.ts'),
    import('../../../packages/protocol/src/artifacts/artifactKindV1.ts'),
    import('../../../packages/protocol/src/storage/artifactStoredContent.ts'),
    import('../../../packages/protocol/src/workflows/workflowDefinitionV1.ts'),
    import('../sources/app/api/routes/share/publicShareViewerLanding.ts'),
]);

const requireTests = createRequire(new URL('../../../packages/tests/package.json', import.meta.url));
const { chromium, expect } = requireTests('@playwright/test');

const wait = (id, name) => ({ kind: 'wait', id, name, document: { text: name, references: [], attachments: [] } });
const body = WorkflowDefinitionArtifactBodyV1Schema.parse({
    kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1,
    definition: { version: 1, inputs: [], defaults: {}, blocks: [{
        kind: 'parallel', id: 'release-checks', name: 'Release checks', failurePolicy: 'collect_outcomes', branches: [
            { id: 'availability', blocks: [wait('health', 'Approve service health')] },
            { id: 'docs', blocks: [wait('copy', 'Approve release notes')] },
        ],
    }, {
        kind: 'step', id: 'announce', name: 'Write the announcement', input: [], result: { kind: 'text' },
        document: { text: 'Write the announcement.', references: [], attachments: [] },
        execution: { environmentVariables: { DEPLOY_TOKEN: 'env-value-kept-by-the-author' }, allowedTools: ['Read'] },
    }] },
});

test('the split public Workflow viewer lays out independent lanes under the share header, reads in dark mode and turns into a read-only phone list', async t => {
    const origin = 'https://home.example.test';
    const viewerPath = '/s/workflow';
    const contentPath = '/v1/public-shares/workflow/content';
    const response = { subject: { kind: 'artifact', id: 'workflow' }, encryptionMode: 'plain', encryptedDataKey: null,
        keyDerivation: 'fragment_v1', isConsentRequired: false, networkOff: true, content: { kind: 'artifact',
            header: encodePlainArtifactStoredContent({ title: 'Release Playbook', kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 }),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(body) }), headerVersion: 1, bodyVersion: 1 } };

    const viewer = await loadPublicShareViewerBrowserFixture();
    const browser = await chromium.launch({ headless: true });
    try {
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark',
            permissions: ['clipboard-read', 'clipboard-write'] });
        const page = await context.newPage();
        const pageErrors = [];
        page.on('pageerror', error => pageErrors.push(error.message));
        await page.route('**/*', async route => {
            const url = new URL(route.request().url());
            if (url.origin !== origin) return route.abort();
            if (url.pathname === viewerPath) return route.fulfill({ contentType: 'text/html',
                headers: { 'content-security-policy': `${ARTIFACT_HTML_SHELL_CSP_V1}; frame-ancestors 'none'` },
                body: renderPublicShareViewerLandingHtml({ entryUrl: viewer.moduleUrl, delivery: 'main-origin', appUrl: 'https://app.example.test' }) });
            if (url.pathname === contentPath) return route.fulfill({ json: response });
            if (!await viewer.fulfillModule(route, url.pathname)) await route.abort();
        });
        await page.goto(`${origin}${viewerPath}#k=${'A'.repeat(43)}`);
        const map = page.getByTestId('workflow-preview');
        const first = map.getByText('Approve service health').first();
        const second = map.getByText('Approve release notes').first();
        try { await expect(second).toBeVisible(); } catch (error) {
            t.diagnostic(JSON.stringify({ pageErrors, share: (await page.locator('main').innerText()).slice(0, 400) }));
            throw error;
        }
        assert.equal(await map.getAttribute('data-layout'), 'map');
        // The share header names the Workflow beside the product mark; plain links make no encryption claim.
        const head = page.locator('[data-public-share-head]');
        await expect(head.getByRole('heading', { level: 1, name: 'Release Playbook' })).toBeVisible();
        assert.equal(await head.getByText('End-to-end encrypted').count(), 0);
        // Step ink follows the shell palette in dark mode instead of falling back to black.
        const ink = await page.evaluate(() => { const probe = document.createElement('span'); probe.style.color = 'var(--fg)';
            document.body.append(probe); const color = getComputedStyle(probe).color; probe.remove(); return color; });
        assert.equal(await first.evaluate(node => getComputedStyle(node).color), ink);
        const desktop = await Promise.all([first.boundingBox(), second.boundingBox()]);
        assert.ok(desktop[0].x < desktop[1].x);
        assert.equal(desktop[0].y, desktop[1].y);

        // One step is always open beside the map; every view and the step controls move the same selection.
        const inspector = page.getByRole('complementary', { name: 'Step details' });
        await expect(inspector.getByRole('heading', { level: 2, name: 'Release checks' })).toBeVisible();
        await map.getByRole('button', { name: /Write the announcement/u }).click();
        await expect(inspector.getByText('Write the announcement.', { exact: true })).toBeVisible();
        await expect(inspector.getByRole('button', { name: 'Next step' })).toBeDisabled();
        await inspector.getByRole('button', { name: 'Previous step' }).click();
        await expect(inspector.getByRole('heading', { level: 2, name: 'Approve release notes' })).toBeVisible();
        await page.getByRole('button', { name: 'Sentence', exact: true }).click();
        await expect(page.getByRole('button', { name: /approve release notes/iu, pressed: true })).toBeVisible();
        await page.getByRole('button', { name: 'Map', exact: true }).click();

        // The copy opens in the reader's own Happier and leaves the author's environment values behind.
        assert.match(await head.getByRole('link', { name: /Open in Happier/u }).getAttribute('href'),
            /^https:\/\/app\.example\.test\/workflows\/new\?importJson=link#workflow=/u);
        await head.getByRole('button', { name: 'Copy workflow' }).click();
        const copied = await page.evaluate(() => navigator.clipboard.readText());
        assert.equal(JSON.parse(copied).kind, 'happier.workflow');
        assert.equal(copied.includes('env-value-kept-by-the-author'), false);
        assert.equal((await page.content()).includes('env-value-kept-by-the-author'), false);

        await page.setViewportSize({ width: 390, height: 844 });
        // A view the reader chose stays on a narrower page; the list is one press away.
        await page.getByRole('button', { name: 'List', exact: true }).click();
        await page.locator('[data-testid="workflow-preview"][data-layout="list"]').waitFor();
        const phone = await Promise.all([first.boundingBox(), second.boundingBox()]);
        assert.ok(phone[0].y < phone[1].y);
        assert.equal(phone[0].x, phone[1].x);
        assert.ok(phone.every(item => item.x + item.width <= 390));
        // On a phone the open step's details follow it in place, and pressing it again closes them.
        await map.getByRole('button', { name: /Write the announcement/u }).click();
        const prompt = map.getByText('Write the announcement.', { exact: true });
        await expect(prompt).toBeVisible();
        await map.getByRole('button', { name: /Write the announcement/u }).first().click();
        await expect(prompt).toBeHidden();
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
        assert.deepEqual(pageErrors, []);
    } finally { await browser.close(); }
});
