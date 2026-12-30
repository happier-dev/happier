import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { storage } from '@/sync/domains/state/storage';
import { seedAutocompleteSessions } from './autocompleteTestFixtures';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
    MENTION_KIND_V1,
    buildMentionRefForKindV1,
} from '@happier-dev/protocol/runtime/input/mentionRefV1';

const sessionRpcWithServerScopeMock = vi.hoisted(() => vi.fn());
const machineRpcWithServerScopeMock = vi.hoisted(() => vi.fn());
const searchFilesMock = vi.hoisted(() => vi.fn(async () => []));

vi.mock('@/sync/domains/input/suggestionFile', () => ({
    searchFiles: async (...args: Parameters<typeof searchFilesMock>) => ({
        items: await searchFilesMock(...args), corpusTruncated: false, hasMore: false,
    }),
}));

vi.mock('@/sync/domains/input/suggestionCommands', () => ({
    searchCommands: vi.fn(async () => [
        { command: 'goal', description: 'Set or inspect the session goal' },
        {
            command: 'qa',
            description: 'QA prompt',
            promptInvocation: {
                invocationId: 'tmpl_1',
                token: '/qa',
                targetArtifactId: 'artifact_prompt_1',
                behavior: 'insert',
                allowArgs: false,
            },
        },
    ]),
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc', () => ({
    sessionRpcWithServerScope: (params: unknown) => sessionRpcWithServerScopeMock(params),
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: (params: unknown) => machineRpcWithServerScopeMock(params),
}));

describe('structured input autocomplete suggestions', () => {
    it('writes inline vendor and skill selections through the envelope boundary', async () => {
        const { getSuggestions } = await import('./suggestions');
        const { createStructuredInputMentionFromSuggestion, buildStructuredInputMetaOverrides } = await import(
            '@/components/sessions/agentInput/structuredInputMentions'
        );
        const cases = [
            { query: '@plugin:mail', catalogs: { vendorPlugins: [{ name: 'mail', displayName: 'Mail',
                vendorPluginRef: 'plugin:mail', installed: true, enabled: true }] }, token: '[Mail](happier-ref:vendorPlugin:plugin:mail)' },
            { query: '$review', catalogs: { skills: [{ id: 'review-id', name: 'review', displayName: 'Review',
                origin: 'happier' }] }, token: '[Review](happier-ref:skill:review-id)' },
        ];
        for (const item of cases) {
            const suggestions = await getSuggestions('s1', item.query, { catalogs: item.catalogs });
            const suggestion = suggestions[0];
            expect(suggestion?.text).toBe(item.token);
            if (!suggestion) throw new Error('Missing reference suggestion');
            const mention = createStructuredInputMentionFromSuggestion({ suggestion, start: 0 });
            const meta = buildStructuredInputMetaOverrides({ text: item.token, mentions: mention ? [mention] : [] });
            expect(meta).toMatchObject({ happierStructuredInputV1: { mentions: [expect.objectContaining({ token: item.token })] } });
        }
    });
    beforeEach(() => {
        sessionRpcWithServerScopeMock.mockReset();
        machineRpcWithServerScopeMock.mockReset();
        storage.setState({ machines: {} });
        searchFilesMock.mockClear();
        seedAutocompleteSessions({
            s1: {
                id: 's1',
                active: true,
                metadata: {
                    path: '/repo',
                },
            },
        });
    });

    // Scoping is about which kinds a trigger RESOLVES, not about when their modules
    // load: the registry imports its dependencies eagerly on purpose, because on
    // native a deferred first-party import never completes in a dev client
    // (`composerSuggestionKinds.moduleLoad.native.test.ts` owns that contract).
    it('searches files for mention queries only, never for other triggers', async () => {
        const { getCommandSuggestions } = await import('./commandSuggestions');
        const { getSuggestions } = await import('./suggestions');

        await getCommandSuggestions('s1', '/go');
        await getSuggestions('s1', '$rev', {
            catalogs: {
                skills: [{ name: 'review' }],
            },
        });

        // A trigger the file kind does not serve never reaches the file search.
        expect(searchFilesMock).not.toHaveBeenCalled();

        // `@gmail` deliberately DOES reach file search now: a bare-word `@` query used to be
        // classified as "not path-like" and had its whole Files section suppressed whenever a
        // plugin matched (INV-2).
        // Addressed by the host's machine + folder, forwarded unchanged: asserting `null`
        // here would pass just as well with the scope dropped.
        const workspace = { serverId: 'server-a', machineId: 'm1', rootPath: '/repo' } as const;
        await getSuggestions('s1', '@/src', { workspace });

        expect(searchFilesMock).toHaveBeenCalledWith(workspace, '/src', expect.objectContaining({
            limit: 12,
            signal: expect.any(AbortSignal),
        }));
    });

    it('uses a taller row height for slash commands with descriptions', async () => {
        const { getCommandSuggestions } = await import('./commandSuggestions');

        const suggestions = await getCommandSuggestions('s1', '/go');

        expect(suggestions[0]).toMatchObject({
            key: 'cmd-goal',
            text: '/goal',
            label: '/goal',
            description: 'Set or inspect the session goal',
            rowHeight: 52,
        });
    });

    it('carries prompt invocation metadata on slash command suggestions', async () => {
        const { getCommandSuggestions } = await import('./commandSuggestions');

        const suggestions = await getCommandSuggestions('s1', '/qa');

        expect(suggestions.find((suggestion) => suggestion.key === 'cmd-qa')).toMatchObject({
            key: 'cmd-qa',
            text: '/qa',
            promptInvocation: {
                invocationId: 'tmpl_1',
                token: '/qa',
                targetArtifactId: 'artifact_prompt_1',
                behavior: 'insert',
                allowArgs: false,
            },
        });
    });

    it('returns vendor plugin suggestions from explicit plugin namespace queries', async () => {
        const { getSuggestions } = await import('./suggestions');

        const suggestions = await getSuggestions('s1', '@plugin:gmail', {
            catalogs: {
                vendorPlugins: [
                    {
                        name: 'gmail',
                        displayName: 'Gmail',
                        description: 'Mail and calendar',
                        vendorPluginRef: 'plugin://gmail@openai-curated',
                        marketplace: 'openai-curated',
                        installed: true,
                        enabled: true,
                    },
                ],
        },
        } as never);

        expect(suggestions).toHaveLength(1);
        expect(suggestions[0]).toMatchObject({
            key: 'vendor-plugin-plugin://gmail@openai-curated',
            text: '[Gmail](happier-ref:vendorPlugin:plugin://gmail@openai-curated)',
            structuredInput: {
                kind: 'vendorPlugin',
                vendorPluginRef: 'plugin://gmail@openai-curated',
            },
        });
    });

    it('hides explicitly unmentionable vendor plugins', async () => {
        const { getSuggestions } = await import('./suggestions');

        const suggestions = await getSuggestions('s1', '@plugin:gmail', {
            catalogs: {
                vendorPlugins: [
                    {
                        name: 'gmail',
                        displayName: 'Gmail',
                        vendorPluginRef: 'plugin://gmail@openai-curated',
                        installed: true,
                        enabled: true,
                        mentionable: false,
                    },
                ],
        },
        } as never);

        expect(suggestions).toEqual([]);
    });

    it('hides a vendor plugin that is neither explicitly mentionable nor installed-and-enabled', async () => {
        // `mentionable` WINS when present; absent, the fallback demands `installed === true`
        // AND `enabled === true`. A snapshot that states neither is not mentionable — a
        // weaker "not explicitly false" rule would leak uninstalled plugins into the picker.
        const { getSuggestions } = await import('./suggestions');

        await expect(getSuggestions('s1', '@plugin:gmail', {
            catalogs: {
                vendorPlugins: [
                    {
                        name: 'gmail',
                        displayName: 'Gmail',
                        vendorPluginRef: 'plugin://gmail@openai-curated',
                    },
                ],
            },
        })).resolves.toEqual([]);

        const mentionable = await getSuggestions('s1', '@plugin:gmail', {
            catalogs: {
                vendorPlugins: [
                    {
                        name: 'gmail',
                        displayName: 'Gmail',
                        vendorPluginRef: 'plugin://gmail@openai-curated',
                        mentionable: true,
                    },
                ],
            },
        });
        expect(mentionable.map((suggestion) => suggestion.key))
            .toEqual(['vendor-plugin-plugin://gmail@openai-curated']);
    });

    it('populates selected vendor plugin suggestions from the session catalog RPC', async () => {
        sessionRpcWithServerScopeMock.mockImplementation(async (params: { method?: string }) => {
            if (params.method === 'session.vendorPluginCatalog.list') {
                return {
                    catalog: {
                        v: 1,
                        backendId: 'codex',
                        agentId: 'codex-agent',
                        updatedAt: 100,
                        items: [
                            {
                                v: 1,
                                backendId: 'codex',
                                agentId: 'codex-agent',
                                displayName: 'Gmail',
                                description: 'Mail and calendar',
                                vendorPluginRef: 'plugin://gmail@openai-curated',
                                installed: true,
                                enabled: true,
                            },
                        ],
                    },
                };
            }
            if (params.method === 'session.skillCatalog.list') {
                return { skills: [] };
            }
            return {};
        });
        const { getSuggestions } = await import('./suggestions');
        const { createStructuredInputMentionFromSuggestion, buildStructuredInputMetaOverrides } = await import(
            '@/components/sessions/agentInput/structuredInputMentions'
        );

        const suggestions = await getSuggestions('s1', '@plugin:gmail');
        const mention = suggestions[0]
            ? createStructuredInputMentionFromSuggestion({ suggestion: suggestions[0], start: 0 })
            : null;
        const meta = buildStructuredInputMetaOverrides({
            mentions: mention ? [mention] : [],
            text: '[Gmail](happier-ref:vendorPlugin:plugin://gmail@openai-curated)',
        });

        expect(sessionRpcWithServerScopeMock).toHaveBeenCalledWith({
            sessionId: 's1',
            serverId: 'server-a',
            method: 'session.vendorPluginCatalog.list',
            payload: { cwd: '/repo' },
        });
        expect(storage.getState().sessions.s1).toMatchObject({
                id: 's1',
                metadata: expect.objectContaining({
                    sessionVendorPluginCatalogV1: expect.objectContaining({
                        catalog: expect.objectContaining({
                            items: [
                                expect.objectContaining({
                                    backendId: 'codex',
                                    agentId: 'codex-agent',
                                    vendorPluginRef: 'plugin://gmail@openai-curated',
                                }),
                            ],
                        }),
                    }),
                }),
        });
        expect(suggestions[0]).toMatchObject({
            key: 'vendor-plugin-plugin://gmail@openai-curated',
            text: '[Gmail](happier-ref:vendorPlugin:plugin://gmail@openai-curated)',
            structuredInput: {
                kind: 'vendorPlugin',
                vendorPluginRef: 'plugin://gmail@openai-curated',
            },
        });
        expect(meta).toMatchObject({
            happierStructuredInputV1: {
                v: 1,
                mentions: [{
                    kind: MENTION_KIND_V1.vendorPlugin,
                    ref: buildMentionRefForKindV1(
                        MENTION_KIND_V1.vendorPlugin,
                        'plugin://gmail@openai-curated',
                    ),
                    token: '[Gmail](happier-ref:vendorPlugin:plugin://gmail@openai-curated)',
                    label: 'Gmail',
                }],
                vendorPluginMentions: [
                    {
                        vendorPluginRef: 'plugin://gmail@openai-curated',
                        label: 'Gmail',
                        backendId: 'codex',
                        agentId: 'codex-agent',
                    },
                ],
            },
        });
    });

    it.each([
        { reply: undefined, diagnostic: undefined },
        { reply: { ok: false, error: 'Catalog unavailable', errorCode: 'catalog_request_failed' }, diagnostic: 'catalog_request_failed' },
        { reply: { error: 'Method not found', errorCode: 'RPC_METHOD_NOT_FOUND' }, diagnostic: 'RPC_METHOD_NOT_FOUND' },
    ])('reads vendor plugins again after a failed catalog read ($diagnostic)', async ({ reply, diagnostic }) => {
        if (reply) sessionRpcWithServerScopeMock.mockResolvedValueOnce(reply);
        else sessionRpcWithServerScopeMock.mockRejectedValueOnce(new Error('temporary catalog failure'));
        sessionRpcWithServerScopeMock.mockResolvedValueOnce({
            vendorPlugins: [
                {
                    name: 'gmail',
                    displayName: 'Gmail',
                    vendorPluginRef: 'plugin://gmail@openai-curated',
                    installed: true,
                    enabled: true,
                },
            ],
        });
        const { getSuggestions } = await import('./suggestions');

        await expect(getSuggestions('s1', '@plugin:gmail')).resolves.toEqual([]);
        const failed = storage.getState().sessions.s1?.metadata?.sessionVendorPluginCatalogV1;
        if (diagnostic) expect.soft(failed).toMatchObject({ diagnostic });
        else expect(failed).toBeUndefined();

        await expect(getSuggestions('s1', '@plugin:gmail')).resolves.toEqual([
            expect.objectContaining({
                structuredInput: expect.objectContaining({
                    kind: 'vendorPlugin',
                    vendorPluginRef: 'plugin://gmail@openai-curated',
                }),
            }),
        ]);
        expect(sessionRpcWithServerScopeMock).toHaveBeenCalledTimes(2);
    });

    it('reuses a successful empty vendor plugin catalog on the next open', async () => {
        sessionRpcWithServerScopeMock.mockResolvedValueOnce({ vendorPlugins: [] });
        const { getSuggestions } = await import('./suggestions');

        await expect(getSuggestions('s1', '@plugin:mail')).resolves.toEqual([]);
        expect(storage.getState().sessions.s1?.metadata?.sessionVendorPluginCatalogV1).toEqual({ vendorPlugins: [] });
        await expect(getSuggestions('s1', '@plugin:mail')).resolves.toEqual([]);
        expect(sessionRpcWithServerScopeMock).toHaveBeenCalledTimes(1);
    });

    it('keeps path-like at queries file-first', async () => {
        const { getSuggestions } = await import('./suggestions');
        const { createStructuredInputMentionFromSuggestion, buildStructuredInputMetaOverrides } = await import(
            '@/components/sessions/agentInput/structuredInputMentions'
        );

        const suggestions = await getSuggestions('s1', '@/src', {
            catalogs: {
                files: [
                    {
                        fileName: 'index.ts',
                        filePath: 'src/',
                        fullPath: 'src/index.ts',
                        fileType: 'file',
                    },
                ],
                vendorPlugins: [
                    {
                        name: 'src',
                        displayName: 'Source Plugin',
                        vendorPluginRef: 'plugin://src@openai-curated',
                        installed: true,
                        enabled: true,
                    },
                ],
        },
        } as never);

        expect(suggestions).toHaveLength(1);
        expect(suggestions[0]).toMatchObject({
            key: 'file-src/index.ts',
            text: '[index.ts](happier-ref:file:src/index.ts)',
        });
        expect(suggestions[0]?.structuredInput).toEqual({
            kind: MENTION_KIND_V1.file,
            ref: buildMentionRefForKindV1(MENTION_KIND_V1.file, 'src/index.ts'),
            label: 'index.ts',
        });

        const mention = suggestions[0]
            ? createStructuredInputMentionFromSuggestion({ suggestion: suggestions[0], start: 0 })
            : null;
        expect(buildStructuredInputMetaOverrides({
            mentions: mention ? [mention] : [],
            text: '[index.ts](happier-ref:file:src/index.ts)',
        })).toEqual({
            happierStructuredInputV1: {
                v: 1,
                mentions: [{
                    kind: MENTION_KIND_V1.file,
                    ref: buildMentionRefForKindV1(MENTION_KIND_V1.file, 'src/index.ts'),
                    label: 'index.ts',
                    token: '[index.ts](happier-ref:file:src/index.ts)',
                }],
            },
        });
    });

    it('populates selected skill suggestions from the session catalog RPC', async () => {
        sessionRpcWithServerScopeMock.mockImplementation(async (params: { method?: string }) => {
            if (params.method === 'session.vendorPluginCatalog.list') {
                return { vendorPlugins: [] };
            }
            if (params.method === 'session.skillCatalog.list') {
                return {
                    catalog: {
                        v: 1,
                        backendId: 'codex',
                        agentId: 'codex-agent',
                        updatedAt: 200,
                        items: [
                            {
                                v: 1,
                                id: 'codex:review',
                                name: 'review',
                                displayName: 'Review',
                                description: 'Review code',
                                path: '/skills/review/SKILL.md',
                                origin: 'vendor',
                                backendId: 'codex',
                                agentId: 'codex-agent',
                                projectionRef: 'codex-native:review',
                                enabled: true,
                            },
                        ],
                    },
                };
            }
            return {};
        });
        const { getSuggestions } = await import('./suggestions');
        const { createStructuredInputMentionFromSuggestion, buildStructuredInputMetaOverrides } = await import(
            '@/components/sessions/agentInput/structuredInputMentions'
        );

        const suggestions = await getSuggestions('s1', '$rev');
        const mention = suggestions[0]
            ? createStructuredInputMentionFromSuggestion({ suggestion: suggestions[0], start: 0 })
            : null;
        const fileMention = createStructuredInputMentionFromSuggestion({
            suggestion: {
                kind: 'file',
                key: 'file-src/index.ts',
                text: '@src/index.ts',
            },
            start: 0,
        });
        const meta = buildStructuredInputMetaOverrides({
            mentions: mention ? [mention] : [],
            text: '[Review](happier-ref:skill:codex:review)',
        });

        expect(fileMention).toBeNull();
        expect(sessionRpcWithServerScopeMock).toHaveBeenCalledWith({
            sessionId: 's1',
            serverId: 'server-a',
            method: 'session.skillCatalog.list',
            payload: { cwd: '/repo' },
        });
        expect(suggestions[0]).toMatchObject({
            key: 'skill-codex:review',
            text: '[Review](happier-ref:skill:codex:review)',
            structuredInput: {
                kind: 'skill',
                name: 'review',
                path: '/skills/review/SKILL.md',
                origin: 'vendor',
                projectionRef: 'codex-native:review',
                backendId: 'codex',
                agentId: 'codex-agent',
            },
        });
        expect(storage.getState().sessions.s1).toMatchObject({
                id: 's1',
                metadata: expect.objectContaining({
                    sessionSkillCatalogV1: expect.objectContaining({
                        catalog: expect.objectContaining({
                            items: [
                                expect.objectContaining({
                                    origin: 'vendor',
                                    backendId: 'codex',
                                    agentId: 'codex-agent',
                                    projectionRef: 'codex-native:review',
                                }),
                            ],
                        }),
                    }),
                }),
        });
        expect(meta).toMatchObject({
            happierStructuredInputV1: {
                v: 1,
                mentions: [{
                    kind: MENTION_KIND_V1.skill,
                    ref: buildMentionRefForKindV1(MENTION_KIND_V1.skill, 'codex:review'),
                    token: '[Review](happier-ref:skill:codex:review)',
                    label: 'Review',
                }],
                skillMentions: [
                    {
                        name: 'review',
                        path: '/skills/review/SKILL.md',
                        displayName: 'Review',
                        origin: 'vendor',
                        projectionRef: 'codex-native:review',
                        backendId: 'codex',
                        agentId: 'codex-agent',
                    },
                ],
            },
        });
    });

    it('hydrates missing inactive-session catalogs through daemon machine RPCs', async () => {
        seedAutocompleteSessions({
            s1: {
                id: 's1',
                active: false,
                metadata: {
                    path: '/repo',
                    machineId: 'machine-1',
                },
            },
        });
        storage.setState({ machines: {
            'machine-1': createMachineFixture({
                id: 'machine-1',
                active: true,
                activeAt: 20,
                metadata: { host: 'host.local', platform: 'linux', happyCliVersion: 'test', happyHomeDir: '/home/test/.happier', homeDir: '/home/test' },
            }),
        } });
        machineRpcWithServerScopeMock.mockImplementation(async (params: { method?: string }) => {
            if (params.method === 'daemon.sessionVendorPluginCatalog.list') {
                return {
                    vendorPlugins: [
                        {
                            name: 'gmail',
                            displayName: 'Gmail',
                            vendorPluginRef: 'plugin://gmail@openai-curated',
                            installed: true,
                            enabled: true,
                        },
                    ],
                };
            }
            if (params.method === 'daemon.sessionSkillCatalog.list') {
                return {
                    skills: [
                        {
                            name: 'review',
                            displayName: 'Review',
                            path: '/skills/review/SKILL.md',
                            origin: 'codex_native',
                            enabled: true,
                        },
                    ],
                };
            }
            return {};
        });
        const { getSuggestions } = await import('./suggestions');

        await expect(getSuggestions('s1', '@plugin:gmail')).resolves.toEqual([
            expect.objectContaining({
                structuredInput: expect.objectContaining({
                    kind: 'vendorPlugin',
                    vendorPluginRef: 'plugin://gmail@openai-curated',
                }),
            }),
        ]);
        await expect(getSuggestions('s1', '$rev')).resolves.toEqual([
            expect.objectContaining({
                structuredInput: expect.objectContaining({
                    kind: 'skill',
                    name: 'review',
                    path: '/skills/review/SKILL.md',
                }),
            }),
        ]);

        expect(sessionRpcWithServerScopeMock).not.toHaveBeenCalled();
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith(expect.objectContaining({
            machineId: 'machine-1',
            serverId: 'server-a',
            method: 'daemon.sessionVendorPluginCatalog.list',
            payload: { sessionId: 's1', cwd: '/repo' },
        }));
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith(expect.objectContaining({
            machineId: 'machine-1',
            serverId: 'server-a',
            method: 'daemon.sessionSkillCatalog.list',
            payload: { sessionId: 's1', cwd: '/repo' },
        }));
    });

    it('returns skill suggestions for dollar queries', async () => {
        const { getSuggestions } = await import('./suggestions');

        const suggestions = await getSuggestions('s1', '$rev', {
            catalogs: {
                skills: [
                    {
                        name: 'review',
                        displayName: 'Review',
                        description: 'Review code',
                        path: '/skills/review/SKILL.md',
                        enabled: true,
                        projectionKind: 'codex_native',
                    },
                ],
        },
        } as never);

        expect(suggestions).toHaveLength(1);
        expect(suggestions[0]).toMatchObject({
            key: 'skill-codex_native:/skills/review/skill.md:review',
            text: '[Review](happier-ref:skill:vendor:codex:codex_native:review)',
            structuredInput: {
                kind: 'skill',
                name: 'review',
                path: '/skills/review/SKILL.md',
            },
        });
    });

    it('keeps same-name skill suggestions distinct when their origins differ', async () => {
        const { getSuggestions } = await import('./suggestions');

        const suggestions = await getSuggestions('s1', '$rev', {
            catalogs: {
                skills: [
                    {
                        id: 'vendor-review',
                        name: 'review',
                        displayName: 'Review',
                        enabled: true,
                        origin: 'vendor',
                        backendId: 'cursor',
                        projectionRef: 'cursor/review',
                    },
                    {
                        id: 'happier-review',
                        name: 'review',
                        displayName: 'Review',
                        enabled: true,
                        origin: 'happier',
                        projectionRef: 'happier/review',
                    },
                ],
        },
        } as never);

        expect(suggestions).toHaveLength(2);
        expect(suggestions.map((suggestion) => suggestion.key)).toEqual([
            'skill-vendor-review',
            'skill-happier-review',
        ]);
        expect(suggestions.map((suggestion) => suggestion.structuredInput)).toEqual([
            expect.objectContaining({
                kind: 'skill',
                id: 'vendor-review',
                name: 'review',
                origin: 'vendor',
                backendId: 'cursor',
                projectionRef: 'cursor/review',
            }),
            expect.objectContaining({
                kind: 'skill',
                id: 'happier-review',
                name: 'review',
                origin: 'happier',
                projectionRef: 'happier/review',
            }),
        ]);
    });

    it('uses structured identity for same-name skill suggestion keys when ids are absent', async () => {
        const { getSuggestions } = await import('./suggestions');

        const suggestions = await getSuggestions('s1', '$rev', {
            catalogs: {
                skills: [
                    {
                        name: 'review',
                        displayName: 'Review',
                        enabled: true,
                        origin: 'vendor',
                        backendId: 'cursor',
                        projectionRef: 'cursor/review',
                    },
                    {
                        name: 'review',
                        displayName: 'Review',
                        enabled: true,
                        origin: 'happier',
                        projectionRef: 'happier/review',
                    },
                ],
        },
        } as never);

        expect(suggestions).toHaveLength(2);
        expect(new Set(suggestions.map((suggestion) => suggestion.key)).size).toBe(2);
        expect(suggestions.map((suggestion) => suggestion.key)).toEqual([
            'skill-vendor:cursor:cursor/review:review',
            'skill-happier:happier/review:review',
        ]);
    });
});
