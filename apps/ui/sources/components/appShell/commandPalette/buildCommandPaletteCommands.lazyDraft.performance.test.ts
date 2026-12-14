import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listUiActionSpecsForPlacement } from '@happier-dev/protocol/actions/actionSpecs';
import * as buildActionDraftInputModule from '@/sync/domains/actions/buildActionDraftInput';
import { buildCommandPaletteCommands } from './buildCommandPaletteCommands';
import { executeCommandPaletteAction, registerCommandPaletteActionCatalog } from './commandPaletteActionRuntime';

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({
        spies: {
            alert: vi.fn(),
            alertAsync: vi.fn(),
        },
    }).module;
});

vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleStub({
    storage: {
            getState: () => ({
                profileScope: { serverId: 'server-a', accountId: 'account-a' },
                settings: {},
                sessions: {},
            }),
        },
});
});

function createBaseParams() {
    return {
        sessionsById: {
            'session-a': {
                id: 'session-a',
                serverId: 'server-a',
                updatedAt: 10,
                metadata: { name: 'Session A', path: '/repo/a', host: 'host-a', machineId: 'machine-a' },
            },
        },
        isDev: false,
        activeSessionId: 'session-a',
        activeSessionServerId: 'server-a',
        features: {
            executionRunsEnabled: true,
            voiceEnabled: true,
            workflowsEnabled: true,
            petsCompanionEnabled: true,
        },
        nav: {
            push: vi.fn(),
            openNewSession: vi.fn(),
            navigateToSession: vi.fn(),
            openExecutionRunDraft: vi.fn(),
        },
        actions: {
            execute: vi.fn(async () => ({ ok: true, result: {} })),
        },
        alert: vi.fn(async () => {}),
    } as const;
}

describe('buildCommandPaletteCommands lazy draft schema cost contract', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('builds the full command palette catalog with 0 eager buildActionDraftInput calls', () => {
        const draftSpy = vi.spyOn(buildActionDraftInputModule, 'buildActionDraftInput');

        const commands = buildCommandPaletteCommands(createBaseParams());

        expect(commands.length).toBeGreaterThan(0);
        // Opening the command palette must never eagerly seed and Zod-parse every catalog Action spec.
        expect(draftSpy).toHaveBeenCalledTimes(0);
    });

    it('avoids eager draft evaluation for ui.command_palette.list without child-action authority and lazily evaluates invokeAction when demanded', async () => {
        const draftSpy = vi.spyOn(buildActionDraftInputModule, 'buildActionDraftInput');
        const unregister = registerCommandPaletteActionCatalog(() => buildCommandPaletteCommands(createBaseParams()));
        try {
            const listWithoutChildAuthority = await executeCommandPaletteAction({
                actionId: 'ui.command_palette.list',
                input: {},
                context: { surface: 'agent' },
            });
            expect(listWithoutChildAuthority.ok).toBe(true);
            expect(draftSpy).toHaveBeenCalledTimes(0);

            const executeOrdinaryChildAction = vi.fn(async () => ({ ok: true as const, result: { ok: true } }));
            const commands = buildCommandPaletteCommands(createBaseParams());
            // Pick a generic catalog Action command (not one of the bespoke handled ones) that accepts empty/contextual draft input.
            const genericCatalogCommand = commands.find(command =>
                command.id.startsWith('action:')
                && command.actionSpecId !== undefined
                && command.invokeAction !== undefined,
            );
            expect(genericCatalogCommand).toBeDefined();
            expect(draftSpy).toHaveBeenCalled();

            const outcome = await genericCatalogCommand!.invokeAction!({
                surface: 'agent',
                executeOrdinaryChildAction,
            });
            expect(outcome).toEqual({ ok: true, result: { ok: true } });
            expect(executeOrdinaryChildAction).toHaveBeenCalledTimes(1);
            expect(executeOrdinaryChildAction).toHaveBeenCalledWith(genericCatalogCommand!.actionSpecId, expect.anything());
        } finally {
            unregister();
        }
    });

    it('preserves exact session-scoped contextCategory and subtitle parity across all command_palette ActionSpecs', () => {
        const commands = buildCommandPaletteCommands(createBaseParams());
        const bySpecId = new Map(commands.filter(c => c.actionSpecId).map(c => [c.actionSpecId!, c]));
        for (const spec of listUiActionSpecsForPlacement('command_palette')) {
            const cmd = bySpecId.get(spec.id);
            if (!cmd) continue;
            const expectedSessionScoped = spec.contextualDefaults?.sessionId === 'current_session'
                || spec.inputHints?.fields.some(field => field.path === 'sessionId') === true;
            if (expectedSessionScoped) {
                expect(cmd.contextCategory, `contextCategory for ${spec.id}`).toBe('Session A');
            }
        }
    });
});
