import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
    PluginContributionPointProtocolV1Schema,
    rehydratePluginContributionPointSemanticsV1,
} from '@happier-dev/protocol/plugins/contributions/targeted';
import type { DefinedPlugin } from '@happier-dev/plugin-sdk';

import { parsePluginManifest, type PluginManifest } from '../manifest.js';
import type { NotificationsService } from '../notifications.js';
import type { SecretsService } from '../secrets.js';
import { createPluginTestkit } from '../testing/index.js';

const packageRoot = fileURLToPath(new URL('../..', import.meta.url));
const examplesRoot = join(packageRoot, 'examples');
const authoringSupportMetadataPath = join(examplesRoot, 'authoring-support.json');

function shippedExampleAssetPaths(): readonly string[] {
    const packageJson = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as {
        files?: unknown;
    };
    const paths = Array.isArray(packageJson.files) ? packageJson.files : [];
    return [...new Set(paths.flatMap((path) => {
        if (typeof path !== 'string') return [];
        const match = /^examples\/([^/]+)\//u.exec(path);
        return match ? [`examples/${match[1]}`] : [];
    }))].sort();
}

type ExampleActivationEntry = Readonly<{
    manifest: PluginManifest;
    activate: DefinedPlugin['activate'];
}>;

type ExampleName =
    | 'action-contract-producer'
    | 'action-contract-consumer'
    | 'triage-source-target'
    | 'triage-source-contributor';

const exampleNames = [
    'action-contract-consumer',
    'action-contract-producer',
    'triage-source-contributor',
    'triage-source-target',
] as const satisfies readonly ExampleName[];
let exampleEntries: ReadonlyMap<ExampleName, ExampleActivationEntry> | undefined;

beforeAll(async () => {
    exampleEntries = new Map(await Promise.all(exampleNames.map(async (name) => {
        const imported = await import(pathToFileURL(join(examplesRoot, name, 'src', 'index.ts')).href);
        const entry = imported as Partial<ExampleActivationEntry>;
        if (!entry.manifest || typeof entry.activate !== 'function') {
            throw new TypeError(`targeted_contribution_${name}_missing_activation`);
        }
        return [name, entry as ExampleActivationEntry] as const;
    })));
});

async function loadExample(
    name: ExampleName,
): Promise<ExampleActivationEntry> {
    const entry = exampleEntries?.get(name);
    if (entry === undefined) {
        throw new Error(`targeted_contribution_${name}_fixture_not_preloaded`);
    }
    return entry;
}

function expectTriageSourcePointSemantics(
    manifest: PluginManifest,
    pointId: string,
    descriptor: Readonly<Record<string, unknown>>,
    protocolId = 'happier.triage/sources',
): void {
    const parsed = parsePluginManifest(manifest);
    if (!parsed.ok) throw new Error(`targeted_contribution_${pointId}_manifest_invalid`);
    const declaration = parsed.manifest.contributes.pluginContributionPoints
        .find((candidate) => candidate.id === pointId);
    const protocol = declaration?.protocols.find((candidate) =>
        candidate.id === protocolId && candidate.version === 1);
    if (!protocol) throw new Error(`targeted_contribution_${pointId}_manifest_protocol_missing`);
    const admittedProtocol = PluginContributionPointProtocolV1Schema.safeParse(protocol);
    if (!admittedProtocol.success) {
        throw new Error(`targeted_contribution_${pointId}_manifest_protocol_invalid`);
    }
    const semantics = rehydratePluginContributionPointSemanticsV1(admittedProtocol.data);
    if (!semantics || !semantics.descriptor) {
        throw new Error(`targeted_contribution_${pointId}_semantic_rehydration_unavailable`);
    }

    expect(semantics.descriptor.safeParse(descriptor).success).toBe(true);
    expect(semantics.descriptor.safeParse({
        v: 1,
        purpose: 'project-issues',
        displayName: 'Project issues',
    }).success).toBe(false);
    expect(semantics.operations.map(({ role }) => role)).toEqual(Object.keys(protocol.operations).sort());
    expect(semantics.surfaces.map(({ role, presentation }) => ({ role, presentation })))
        .toEqual([{ role: 'detail', presentation: 'fill' }]);
    expect(semantics.surfaces[0]?.inputSchema.jsonSchema)
        .toEqual(admittedProtocol.data.surfaces?.detail?.inputSchema);
}

describe('cross-plugin contribution public authoring example', () => {
    it('classifies every shipped example and validates source-designated assets without promoting SDK capabilities', () => {
        const support = JSON.parse(readFileSync(authoringSupportMetadataPath, 'utf8')) as {
            purpose?: unknown;
            assets?: Record<string, unknown>;
        };
        expect(support.purpose).toBe(
            'Example and fixture support guidance only; this does not define SDK capability availability.',
        );
        const assets = support.assets ?? {};
        const shippedExamples = shippedExampleAssetPaths();
        // Support metadata owns source examples and fixtures, not publication
        // eligibility. A source reference may depend on a feature protocol the
        // SDK publication does not publish and therefore cannot ship.
        expect(shippedExamples.filter((asset) => !Object.hasOwn(assets, asset))).toEqual([]);
        expect(Object.values(assets).every((classification) => [
            'maintained-public-reference',
            'advanced-public-preview',
            'conformance-reference',
            'inference-fixture',
        ].includes(String(classification)))).toBe(true);
        for (const asset of Object.keys(assets)) {
            expect(asset).toMatch(/^(?:examples|fixtures)\/[^/]+$/u);
            expect(existsSync(join(packageRoot, asset)), asset).toBe(true);
        }

        const operationTargetSource = readFileSync(
            join(examplesRoot, 'action-contract-producer', 'src', 'index.ts'),
            'utf8',
        );
        const operationContributorSource = readFileSync(
            join(examplesRoot, 'action-contract-consumer', 'src', 'index.ts'),
            'utf8',
        );
        const triageContributorSource = readFileSync(
            join(examplesRoot, 'triage-source-contributor', 'src', 'index.ts'),
            'utf8',
        );

        expect(operationTargetSource).toContain("from '@happier-dev/triage-protocol/v1'");
        expect(operationContributorSource).toContain("from '@happier-dev/triage-protocol/v1'");
        expect(operationTargetSource).not.toContain('defineContributionProtocol');
        expect(operationContributorSource).not.toContain('defineContributionProtocol');
        expect(operationTargetSource).toContain('browserTargets:');
        expect(operationTargetSource).toContain('browserActions:');
        expect(operationTargetSource).toContain('requestInterceptors:');
        expect(operationTargetSource).not.toContain("capability: 'network.intercept'");
        expect(operationTargetSource).toContain("capability: 'filesystem'");
        expect(operationContributorSource).toMatch(/\.contribute\(\{[\s\S]*?\bsurfaces\s*:/u);
        expect(triageContributorSource).toMatch(/sources\.operations\.listInstances\.bind\(/u);
        expect(triageContributorSource).toMatch(/sources\.operations\.scan\.bind\(/u);
        expect(triageContributorSource).toMatch(/sources\.operations\.get\.bind\(/u);
        expect(triageContributorSource).toMatch(/\.contribute\(\{[\s\S]*?\bsurfaces\s*:/u);
    });

    it('uses one feature-owned protocol package in the copyable target and contributor examples', () => {
        for (const name of ['action-contract-producer', 'action-contract-consumer'] as const) {
            const source = readFileSync(join(examplesRoot, name, 'src', 'index.ts'), 'utf8');
            expect(source).toContain("from '@happier-dev/triage-protocol/v1'");
            expect(source).not.toContain('defineContributionProtocol');
            expect(source).not.toContain('defineTargetedContribution');
            expect(readFileSync(join(examplesRoot, name, 'package.json'), 'utf8'))
                .toContain('"@happier-dev/triage-protocol": "0.0.0"');
            expect(readFileSync(join(examplesRoot, name, 'test', 'index.test.mjs'), 'utf8'))
                .toContain('@happier-dev/triage-protocol');
        }
    });

    it('uses only the public SDK package surface from each independently authored package', () => {
        for (const name of ['action-contract-producer', 'action-contract-consumer'] as const) {
            const source = readFileSync(join(examplesRoot, name, 'src', 'index.ts'), 'utf8');
            const imports = [...source.matchAll(/\bfrom\s+['"]([^'"]+)['"]/gu)]
                .map(([, specifier]) => specifier)
                .sort();
            expect(imports).toEqual(name === 'action-contract-producer'
                ? [
                    '@happier-dev/plugin-sdk',
                    '@happier-dev/plugin-sdk/actions',
                    '@happier-dev/plugin-sdk/browser',
                    '@happier-dev/plugin-sdk/connected-accounts',
                    '@happier-dev/plugin-sdk/contributions',
                    '@happier-dev/plugin-sdk/http',
                    '@happier-dev/plugin-sdk/notifications',
                    '@happier-dev/plugin-sdk/providers',
                    '@happier-dev/plugin-sdk/secrets',
                    '@happier-dev/triage-protocol/v1',
                ]
                : [
                    '@happier-dev/plugin-sdk',
                    '@happier-dev/plugin-sdk/browser',
                    '@happier-dev/triage-protocol/v1',
                ]);
        }
    });

    it('declares a target point while its independent contributor executes an arbitrary local Action without that target', async () => {
        const [target, contributor] = await Promise.all([
            loadExample('action-contract-producer'),
            loadExample('action-contract-consumer'),
        ]);

        expect(target.manifest).toMatchObject({
            id: 'examples.action-contract-producer',
            contributes: {
                requestInterceptors: [{
                    id: 'document-review-api-policy',
                    origins: ['https://api.example.test'],
                    methods: ['GET'],
                }],
                pluginContributionPoints: [{
                    id: 'document-reviewers',
                    protocols: [{
                        id: 'happier.triage/sources',
                        version: 1,
                        operations: {
                            listInstances: {
                                required: true,
                                input: { kind: 'protocolDefined' },
                                action: { surfaces: ['plugin', 'ui', 'agent', 'mcp', 'cli'], dangerLevel: 'safe' },
                            },
                            scan: { required: true },
                            get: { required: true },
                        },
                    }],
                }],
            },
        });
        // `definePlugin` emits the example's narrow declared filesystem
        // authority as a cold declaration fact; host manifest parsing remains
        // the sole normalizer for consumers.
        expect(target.manifest.hostAccess).toEqual({
            required: [{
                id: 'document-review-service-files',
                capability: 'filesystem',
                reason: 'Inspect and remove the plugin-local document review service check.',
                scope: {
                    locations: [{ root: 'pluginData', pathPrefix: 'service-check' }],
                    access: ['read', 'write', 'delete'],
                },
            }, {
                id: 'document-review-session-send',
                capability: 'sessions',
                reason: 'Send trusted document-review messages to selected Sessions and their retained execution runs.',
                // The public handler resolves the selected Session before it
                // writes. Its declaration must cover both public operations.
                scope: { access: ['read', 'write'] },
            }],
        });
        expect(target.manifest.contributes?.actions?.find(
            (action) => action.id === 'forward-to-session-run',
        )?.surfaces).toEqual(['cli', 'mcp', 'agent', 'plugin']);
        expect(contributor.manifest).toMatchObject({
            id: 'examples.action-contract-consumer',
            contributes: {
                targetedPluginContributions: [{
                    id: 'local-document-reviewer',
                    target: {
                        pluginId: 'examples.action-contract-producer',
                        pointId: 'document-reviewers',
                    },
                    protocol: { id: 'happier.triage/sources', version: 1 },
                    descriptor: {
                        v: 1,
                        purpose: 'document-review',
                        displayName: 'Document review',
                    },
                    operations: {
                        listInstances: 'list-document-review-instances',
                        scan: 'scan-document-reviews',
                        get: 'get-document-review',
                    },
                    surfaces: {
                        detail: { renderer: 'document-review-detail' },
                    },
                }],
            },
        });
        expectTriageSourcePointSemantics(
            target.manifest,
            'document-reviewers',
            {
                v: 1,
                purpose: 'document-review',
                displayName: 'Document review',
                kinds: [{
                    id: 'document-review',
                    workflowSubject: 'issue',
                    displayName: 'Document review',
                    pluralDisplayName: 'Document reviews',
                }],
            },
            'happier.triage/sources',
        );

        // No target fixture is installed. The contributor's unrelated Action
        // remains host-dispatched and usable while its target is absent.
        const contributorTestkit = await createPluginTestkit({
            manifest: contributor.manifest,
            module: { activate: contributor.activate },
        });
        try {
            await expect(contributorTestkit.invokeAction('list-document-review-instances', {
                v: 1,
            }, { surface: 'plugin' })).resolves.toEqual({
                kind: 'failed',
                failure: {
                    class: 'unknown',
                    code: 'example-not-connected',
                    detail: 'This copyable example has no provider connection.',
                },
            });
        } finally {
            await contributorTestkit.dispose();
        }
    }, 15_000);

    it('proves a public author command and tool through a registered notification channel and service invocation', async () => {
        const target = await loadExample('action-contract-producer');
        const send = vi.fn(async (_request: Readonly<{ clientRequestId: string }>) => ({
            deliveries: [{
                deliveryId: 'document-review-delivery',
                channelId: 'webhook',
                status: 'accepted' as const,
                evidence: 'provider' as const,
            }],
            replayed: false,
        }));
        const notifications = Object.freeze({
            send,
            listChannels: async () => ({ items: [] }),
            listCategories: async () => ({ items: [] }),
            preferences: async (categoryId: string) => ({
                categoryId,
                enabled: true,
                channelIds: ['webhook'],
                revision: '1',
            }),
            watchPreferences: () => Object.freeze({ dispose(): void {} }),
        }) satisfies NotificationsService;

        const contributes = target.manifest.contributes;
        expect(contributes).toBeDefined();
        if (!contributes) throw new Error('target_manifest_contributions_missing');

        expect(contributes.actions).toEqual(expect.arrayContaining([
            expect.objectContaining({
                id: 'send-document-review-ready',
                cli: { path: ['document-review', 'notify-ready'] },
                tool: expect.objectContaining({ name: 'document_review_notify_ready' }),
            }),
        ]));
        expect(contributes.notifications).toEqual(expect.arrayContaining([
            expect.objectContaining({
                id: 'document-review-ready',
                defaultChannels: ['webhook'],
            }),
        ]));
        expect(contributes.notificationChannels).toEqual(expect.arrayContaining([
            expect.objectContaining({
                id: 'webhook',
                configurable: true,
                settings: [expect.objectContaining({ id: 'endpoint' })],
            }),
        ]));

        const testkit = await createPluginTestkit({
            manifest: target.manifest,
            module: { activate: target.activate },
            services: { notifications },
        });
        try {
            expect(testkit.registration('notificationChannels', 'webhook')).toBeDefined();
            await expect(testkit.invokeAction(
                'send-document-review-ready',
                null,
                { surface: 'cli' },
            )).resolves.toEqual({
                deliveries: [{
                    deliveryId: 'document-review-delivery',
                    channelId: 'webhook',
                    status: 'accepted',
                    evidence: 'provider',
                }],
                replayed: false,
            });
            expect(send).toHaveBeenCalledWith({
                clientRequestId: expect.any(String),
                categoryId: 'document-review-ready',
                title: 'Document review ready',
            }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
            await testkit.invokeAction('send-document-review-ready', null, { surface: 'cli' });
            const requestIds = send.mock.calls.map(([request]) => request.clientRequestId);
            expect(new Set(requestIds).size).toBe(2);
        } finally {
            await testkit.dispose();
        }
    });

    it('rotates a declared plugin secret through the public SecretsService without returning the value', async () => {
        const target = await loadExample('action-contract-producer');

        expect(target.manifest).toMatchObject({
            secrets: [{ id: 'document-review-webhook-token' }],
        });

        const stored = new Map<string, string>();
        let revisionCounter = 0;
        const calls: string[] = [];
        const nextRevision = (): string => {
            revisionCounter += 1;
            return `secret-r${revisionCounter}`;
        };
        let revision = 'secret-r0';
        const secrets = Object.freeze({
            async readSavedSecret(): Promise<never> {
                throw new Error('Saved Secret reference reads are not provided by this fixture');
            },
            async saveShared(): Promise<never> {
                throw new Error('plugin_secret_save_not_admitted');
            },
            async status(id: string) {
                calls.push(`status:${id}`);
                return stored.has(id)
                    ? { state: 'configured' as const, revision }
                    : { state: 'missing' as const, revision };
            },
            async get(id: string, options?: { reason?: string }) {
                calls.push(`get:${id}:${options?.reason ?? ''}`);
                const value = stored.get(id);
                if (value === undefined) throw new Error('plugin_secret_missing');
                return value;
            },
            async set(id: string, value: string, options?: { expectedRevision?: string }) {
                calls.push(`set:${id}:${options?.expectedRevision ?? 'none'}`);
                if (options?.expectedRevision !== undefined && options.expectedRevision !== revision) {
                    throw new Error('plugin_secret_revision_conflict');
                }
                stored.set(id, value);
                revision = nextRevision();
                return { revision };
            },
            async delete(id: string, options?: { expectedRevision?: string }) {
                calls.push(`delete:${id}:${options?.expectedRevision ?? 'none'}`);
                if (options?.expectedRevision !== undefined && options.expectedRevision !== revision) {
                    throw new Error('plugin_secret_revision_conflict');
                }
                stored.delete(id);
                revision = nextRevision();
                return { revision };
            },
        }) satisfies SecretsService;

        const testkit = await createPluginTestkit({
            manifest: target.manifest,
            module: { activate: target.activate },
            services: { secrets },
        });
        try {
            await expect(testkit.invokeAction(
                'rotate-document-review-webhook-token',
                { token: 'first-webhook-token' },
                { surface: 'cli' },
            )).resolves.toEqual({ state: 'configured', revision: 'secret-r1' });

            await expect(testkit.invokeAction(
                'rotate-document-review-webhook-token',
                { token: 'second-webhook-token' },
                { surface: 'cli' },
            )).resolves.toEqual({ state: 'configured', revision: 'secret-r2' });

            await expect(testkit.invokeAction(
                'rotate-document-review-webhook-token',
                {},
                { surface: 'cli' },
            )).resolves.toEqual({ state: 'missing', revision: 'secret-r3' });
        } finally {
            await testkit.dispose();
        }

        // The incumbent revision is read before every mutation, the read-back
        // uses a user-readable reason, and no result carries the value.
        expect(calls).toEqual([
            'status:document-review-webhook-token',
            'set:document-review-webhook-token:none',
            'get:document-review-webhook-token:Confirm the rotated document review webhook credential',
            'status:document-review-webhook-token',
            'set:document-review-webhook-token:secret-r1',
            'get:document-review-webhook-token:Confirm the rotated document review webhook credential',
            'status:document-review-webhook-token',
            'delete:document-review-webhook-token:secret-r2',
        ]);
        expect(stored.size).toBe(0);
    });

    it('declares Triage-shaped source detail through the canonical protocol point and contributor-owned renderer chain', async () => {
        for (const name of ['triage-source-target', 'triage-source-contributor'] as const) {
            const source = readFileSync(join(examplesRoot, name, 'src', 'index.ts'), 'utf8');
            const imports = [...source.matchAll(/\bfrom\s+['"]([^'"]+)['"]/gu)]
                .map(([, specifier]) => specifier)
                .sort();
            expect(imports).toEqual([
                '@happier-dev/plugin-sdk',
                '@happier-dev/plugin-sdk/browser',
                '@happier-dev/triage-protocol/v1',
            ]);
            expect(source).not.toContain('triage-sources-protocol');
        }

        const [target, contributor] = await Promise.all([
            loadExample('triage-source-target'),
            loadExample('triage-source-contributor'),
        ]);

        expect(target.manifest).toMatchObject({
            id: 'examples.triage-source-target',
            contributes: {
                pluginContributionPoints: [{
                    id: 'sources',
                    protocols: [{
                        id: 'happier.triage/sources',
                        version: 1,
                        operations: {
                            listInstances: {
                                required: true,
                                input: { kind: 'protocolDefined' },
                                action: { surfaces: ['plugin', 'ui', 'agent', 'mcp', 'cli'], dangerLevel: 'safe' },
                            },
                            scan: { required: true },
                            get: { required: true },
                        },
                        surfaces: {
                            detail: {
                                required: true,
                                presentation: 'fill',
                            },
                        },
                    }],
                }],
            },
        });
        expect(contributor.manifest).toMatchObject({
            id: 'examples.triage-source-contributor',
            contributes: {
                targetedPluginContributions: [{
                    id: 'local-triage-source',
                    target: {
                        pluginId: 'examples.triage-source-target',
                        pointId: 'sources',
                    },
                    protocol: { id: 'happier.triage/sources', version: 1 },
                    descriptor: {
                        v: 1,
                        purpose: 'project-issues',
                        displayName: 'Project issues',
                        kinds: [{
                            id: 'issue',
                            workflowSubject: 'issue',
                            displayName: 'Issue',
                            pluralDisplayName: 'Issues',
                        }],
                    },
                    operations: {
                        listInstances: 'list-project-issue-instances',
                        scan: 'scan-project-issues',
                        get: 'get-project-issue',
                    },
                    surfaces: {
                        detail: {
                            renderer: 'triage-detail-card',
                            fallbackRenderers: ['triage-detail-fallback'],
                        },
                    },
                }],
                ui: {
                    renderers: expect.arrayContaining([
                        expect.objectContaining({ id: 'triage-detail-card' }),
                        expect.objectContaining({ id: 'triage-detail-fallback' }),
                    ]),
                },
            },
        });
        expectTriageSourcePointSemantics(
            target.manifest,
            'sources',
            {
                v: 1,
                purpose: 'project-issues',
                displayName: 'Project issues',
                kinds: [{
                    id: 'issue',
                    workflowSubject: 'issue',
                    displayName: 'Issue',
                    pluralDisplayName: 'Issues',
                }],
            },
        );

        const contributorTestkit = await createPluginTestkit({
            manifest: contributor.manifest,
            module: { activate: contributor.activate },
        });
        try {
            await expect(contributorTestkit.invokeAction('list-project-issue-instances', {
                v: 1,
            }, { surface: 'plugin' })).resolves.toEqual({
                kind: 'failed',
                failure: {
                    class: 'unknown',
                    code: 'example-not-connected',
                    detail: 'This example has no provider connection.',
                },
            });
        } finally {
            await contributorTestkit.dispose();
        }
    }, 15_000);
});
