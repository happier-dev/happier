import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect as browserExpect, type Page } from '@playwright/test';
import { expect, it } from 'vitest';

import { buildUniversalPluginUiArtifacts } from '../../../plugin-sdk/src/ui/build/buildUniversalUiArtifacts';
import type { PluginUiHostApiClientBootstrap } from '../../../plugin-sdk/src/ui/clientBootstrap';
import { PLUGIN_UI_HOST_API_CLIENT_BOOTSTRAP_KEY } from '../../../plugin-sdk/src/ui/clientBootstrapKey';
import { PLUGIN_UI_PRIVATE_HOSTED_WEB_GUEST_CONTROLLER_KEY } from '../../../plugin-sdk/src/ui/privateCarrierKeys';
import { createSurfaceContextFixture } from '../../../plugin-sdk/src/ui/surfaceContext.fixture';
import { manifest } from '../../../plugins/document-previews/src/manifest';
import { OfficeSelectionDragReferenceSchema } from '../../../plugins/document-previews/src/office/composer/officeSelectionDragSource';
import type { OfficeSelectionAttachmentValue } from '../../../plugins/document-previews/src/office/composer/officeSelectionAttachment';
import type { OfficeChange } from '../../../plugins/document-previews/src/office/contracts';
import { OFFICE_ACTION_REFS } from '../../../plugins/document-previews/src/office/officeActionIds';
import { PluginUiRendererV2Schema } from '../../../protocol/src/plugins/contributions/ui/v2';
import { PluginUiUpdateEntityDragDropRequestV1Schema } from '../../../protocol/src/plugins/ui/entityDragDropHost';
import { PLUGIN_UI_HOST_API_VERSION_V1 } from '../../../protocol/src/plugins/ui/hostApiDefinition';
import { PluginUiExecuteActionRequestV1Schema } from '../../../protocol/src/plugins/ui/hostApiRequests';
import type { PluginUiHostApiWireEnvelopeV1 } from '../../../protocol/src/plugins/ui/hostApiWire';
import { resolveHostedWebAssetContentTypeV1 } from '../../../protocol/src/plugins/ui/hostedWebAssetMime';
import { appendBrowserDiagnostics, collectBrowserDiagnostics } from '../../src/testkit/uiE2e/browserDiagnostics';

const pluginRoot = fileURLToPath(new URL('../../../plugins/document-previews/', import.meta.url));
const workbookMime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const file = { kind: 'workspaceFile', workspaceId: 'ws', machineId: 'machine', path: 'Riverbank prices 2026.xlsx' } as const;
const ref = { kind: 'workspaceFile', handle: 'opaque-workbook-review-fixture' } as const;
const selection = { format: 'xlsx', sheet: 'Prices', range: 'B4:B9' } as const;

async function workbookEdition(name: 'before' | 'after') {
    const bytes = await readFile(join(pluginRoot, 'test/fixtures/office', `workbook-review-${name}.xlsx`));
    return { sha256: createHash('sha256').update(bytes).digest('hex'), sizeBytes: bytes.length, base64: bytes.toString('base64') };
}

async function selectPrices(page: Page) {
    // The pinned workbook fixture puts B4 at this position at the desktop viewport.
    await page.locator('.office-viewer').click({ position: { x: 254, y: 126 } });
    const toolbar = page.getByTestId('office-selection-bar');
    await browserExpect(toolbar).toContainText('B4');
    for (const cell of ['B5', 'B6', 'B7', 'B8', 'B9']) {
        await page.keyboard.press('Shift+ArrowDown');
        await browserExpect(toolbar).toContainText(cell);
    }
    await page.getByTestId('office-add-to-message').click();
}

it('opens, selects, reviews and reopens an undone workbook in the built hosted page', async () => {
    const viewer = manifest.contributes.openableContentViewers?.find(candidate => candidate.id === 'xlsx-project-file-viewer');
    const ui = manifest.contributes.ui;
    const view = ui?.views?.find(candidate => viewer && 'destination' in viewer && candidate.id === viewer.destination);
    const renderer = ui?.renderers?.find(candidate => candidate.id === view?.renderer);
    const source: unknown = renderer?.kind === 'hostedWeb' ? renderer.source : undefined;
    if (!view || !renderer || typeof source !== 'object' || !source || !('kind' in source) || source.kind !== 'artifact'
        || !('artifact' in source) || typeof source.artifact !== 'string') {
        throw new Error('Files does not use a built hosted artifact for .xlsx');
    }
    const artifactId = source.artifact;

    const [before, after] = await Promise.all([workbookEdition('before'), workbookEdition('after')]);
    const change = {
        changeId: 'c0d0e0f0-1234-1234-1234-123456789012',
        source: file,
        before: { sha256: before.sha256 },
        after: { sha256: after.sha256 },
        changes: [{ place: { ...selection, range: 'B6' }, label: 'Prices!B6', name: 'Porcelain', before: 24, after: 19, beforeText: '€24', afterText: '€19' }],
        consequences: [],
        notices: [],
    } satisfies OfficeChange;
    let edition = before;
    let review = false;
    let inspectedSha256: string | undefined;
    const mountedSelections = new Map<string, OfficeSelectionAttachmentValue>();
    const composerAttachments: OfficeSelectionAttachmentValue[] = [];

    const output = await mkdtemp(join(tmpdir(), 'happier-workbook-browser-'));
    try {
        const manifestPath = join(output, 'plugin.json');
        await writeFile(manifestPath, JSON.stringify(manifest));
        const built = await buildUniversalPluginUiArtifacts(pluginRoot, manifestPath, {
            outputDir: join(output, 'artifacts'),
            exportConditions: ['happier-source'],
        });
        const artifact = built.manifest.entries.find(entry => entry.artifactId === artifactId);
        if (!artifact || artifact.tier !== 'hostedWeb') throw new Error('Workbook renderer was not built');
        const files = new Set(artifact.files.map(file => '/' + file.relativePath));
        const server = createServer(async (request, response) => {
            const path = new URL(request.url ?? '/', 'http://localhost').pathname;
            if (!files.has(path)) { response.writeHead(404).end(); return; }
            try {
                const bytes = await readFile(join(built.artifactsRoot, path.slice(1)));
                response.writeHead(200, { 'content-type': resolveHostedWebAssetContentTypeV1(path) ?? 'application/octet-stream' });
                response.end(bytes);
            } catch {
                response.writeHead(500).end();
            }
        });
        await new Promise<void>((resolve, reject) => {
            server.once('error', reject);
            server.listen(0, '127.0.0.1', resolve);
        });
        try {
            const address = server.address();
            if (!address || typeof address === 'string') throw new Error('Workbook asset server has no port');
            const browser = await chromium.launch();
            try {
                const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
                const diagnostics = collectBrowserDiagnostics({ page });
                await page.exposeFunction('officeFixtureRequest', (message: Extract<PluginUiHostApiWireEnvelopeV1, { kind: 'request' }>) => {
                    switch (message.method) {
                        case 'statOpenableContent':
                            expect(message.payload).toEqual({ ref });
                            return { status: 'ready', mimeType: workbookMime, sizeBytes: edition.sizeBytes, contentClass: 'binary', revision: edition.sha256 };
                        case 'readOpenableContent':
                            return { status: 'ready', revision: edition.sha256, content: { kind: 'base64', base64: edition.base64 } };
                        case 'activeComposer':
                            return null;
                        case 'updateEntityDragDrop': {
                            const update = PluginUiUpdateEntityDragDropRequestV1Schema.parse(message.payload);
                            if (update.kind === 'mountSource') {
                                mountedSelections.set(update.mountId, OfficeSelectionDragReferenceSchema.parse(update.reference).value);
                            } else if (update.kind === 'mentionInComposer') {
                                const mounted = mountedSelections.get(update.mountId);
                                if (!mounted) throw new Error('No selection was handed to the composer');
                                composerAttachments.push(mounted);
                                return { accepted: true, outcome: { status: 'applied' } };
                            } else if (update.kind === 'unmount') {
                                mountedSelections.delete(update.mountId);
                            }
                            return { accepted: true };
                        }
                        case 'executeAction': {
                            const { action, input } = PluginUiExecuteActionRequestV1Schema.parse(message.payload);
                            if (typeof action === 'object' && action.localId === OFFICE_ACTION_REFS.inspect.localId) {
                                expect(action).toEqual(OFFICE_ACTION_REFS.inspect);
                                expect(input).toMatchObject({ source: file, observedSha256: edition.sha256 });
                                inspectedSha256 = edition.sha256;
                                return review ? { kind: 'review', state: 'prepared', change } : { kind: 'no_review' };
                            }
                            expect(action).toEqual(OFFICE_ACTION_REFS.edit);
                            expect(input).toEqual({ changeId: change.changeId, operation: { kind: 'undo' } });
                            expect(edition.sha256).toBe(change.after.sha256);
                            edition = before;
                            review = false;
                            return { kind: 'undone', change };
                        }
                        default: throw new Error(`Unexpected workbook host request: ${message.method}`);
                    }
                });
                await page.addInitScript(({ controllerKey, bootstrapKey, apiVersion, methods, authorPlugin, launchInput, surfaceJson }) => {
                    // Stand in for the Files host at the transport boundary; the guest uses the bundled SDK.
                    const identity = { instanceId: 'workbook-browser', mountNonce: crypto.randomUUID() };
                    const subscriptions = new Set<(message: unknown) => void>();
                    let watch: string | undefined;
                    const push = (message: object) => subscriptions.forEach(listener => listener({ wireVersion: 1, identity, ...message }));
                    const request = (message: unknown) => Reflect.get(window, 'officeFixtureRequest')(message);
                    const bootstrap: PluginUiHostApiClientBootstrap = {
                        identity, authorPlugin, launchInput,
                        transport: {
                            subscribe(listener) {
                                subscriptions.add(listener);
                                return { dispose() { subscriptions.delete(listener); } };
                            },
                            async send(message) {
                                if (message.kind === 'negotiate') {
                                    push({ kind: 'negotiated', apiVersion, methods });
                                } else if (message.kind === 'subscribe' || message.kind === 'request') {
                                    if (message.kind === 'subscribe' && message.method === 'watchOpenableContent') watch = message.subscriptionId;
                                    const result = message.kind === 'subscribe' ? undefined
                                        : message.method === 'context' ? { surface: JSON.parse(surfaceJson), activity: { active: true } }
                                            : await request(message);
                                    push({ kind: 'result', method: message.method, requestId: message.requestId, ...(result === undefined ? {} : { result }) });
                                }
                            },
                        },
                    };
                    Reflect.set(globalThis, bootstrapKey, bootstrap);
                    Reflect.set(globalThis, Symbol.for(controllerKey), { awaitReady: () => Promise.resolve(bootstrap) });
                    Reflect.set(window, 'invalidateWorkbookFixture', () => {
                        if (!watch) throw new Error('Workbook has no open file subscription');
                        push({ kind: 'subscription', subscriptionId: watch, event: 'invalidated' });
                    });
                }, {
                    bootstrapKey: PLUGIN_UI_HOST_API_CLIENT_BOOTSTRAP_KEY,
                    controllerKey: Symbol.keyFor(PLUGIN_UI_PRIVATE_HOSTED_WEB_GUEST_CONTROLLER_KEY)!,
                    apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                    // Optional for the page; without it nothing can be typed.
                    methods: [...PluginUiRendererV2Schema.parse(renderer).requiredHostMethods ?? [], 'saveOpenableContent'],
                    authorPlugin: { id: manifest.id, version: manifest.version },
                    launchInput: { ...ref, ref, workspaceFile: file },
                    surfaceJson: JSON.stringify(createSurfaceContextFixture({
                        mount: {
                            kind: 'destination',
                            destination: { pluginId: manifest.id, localId: view.id },
                            container: 'detailsTab',
                        },
                        target: { kind: 'project', projectKey: 'workbook-review' },
                        targetedContributions: undefined,
                    })),
                });
                const errors: string[] = [];
                page.on('pageerror', error => errors.push(error.message));
                const ready = page.locator('[data-testid="office-page"][data-format="xlsx"][data-viewer="ready"]');
                const reviewCard = page.getByTestId('office-change-card');
                try {
                    await page.goto(`http://127.0.0.1:${address.port}/${artifact.entry}`);
                    await browserExpect(ready).toBeVisible();
                    await browserExpect(page.getByRole('tab', { name: 'Prices' })).toHaveAttribute('aria-selected', 'true');
                    await browserExpect(page.getByRole('tab', { name: 'Delivery' })).toBeVisible();
                    await selectPrices(page);
                    await expect.poll(() => composerAttachments[0]).toMatchObject({
                        address: { source: file, sha256: before.sha256, place: selection },
                    });

                    edition = after;
                    review = true;
                    await page.evaluate(() => Reflect.get(window, 'invalidateWorkbookFixture')());
                    await browserExpect(reviewCard.getByText('€24', { exact: true })).toBeVisible();
                    await browserExpect(reviewCard.getByText('€19', { exact: true })).toBeVisible();
                    await browserExpect(reviewCard.getByTestId('office-change-keep')).toBeEnabled();
                    await reviewCard.getByTestId('office-change-undo').click();
                    await browserExpect(reviewCard).toBeHidden();
                    await expect.poll(() => inspectedSha256).toBe(before.sha256);

                    inspectedSha256 = undefined;
                    await page.reload();
                    await browserExpect(ready).toBeVisible();
                    await expect.poll(() => inspectedSha256).toBe(before.sha256);
                    await browserExpect(reviewCard).toBeHidden();
                    await selectPrices(page);
                    await expect.poll(() => composerAttachments[1]?.address).toEqual(composerAttachments[0]?.address);

                    // Somebody types slowly: the sheet is worked out again between two digits, and the window loses the focus once.
                    await page.locator('.office-viewer').click({ position: { x: 254, y: 126 } });
                    await page.getByTestId('office-edit').click();
                    const field = page.getByTestId('office-typing-field');
                    await browserExpect(field).toBeFocused();
                    await page.keyboard.press('1');
                    await browserExpect(page.getByTestId('office-typing-hint')).toBeVisible();
                    await page.keyboard.press('9');
                    await browserExpect(field).toHaveValue('19');
                    await field.evaluate(element => { (element as HTMLInputElement).blur(); (element as HTMLInputElement).focus(); });
                    await page.keyboard.press('5');
                    await browserExpect(field).toHaveValue('195');
                    expect(errors).toEqual([]);
                } catch (error) {
                    throw appendBrowserDiagnostics(error, diagnostics());
                }
            } finally {
                await browser.close();
            }
        } finally {
            await new Promise<void>(resolve => server.close(() => resolve()));
        }
    } finally {
        await rm(output, { recursive: true, force: true });
    }
});
