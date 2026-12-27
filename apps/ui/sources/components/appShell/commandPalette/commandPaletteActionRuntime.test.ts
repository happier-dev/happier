import { describe, expect, it, vi } from 'vitest';
import { executeCommandPaletteAction, executeCommandPaletteKeyboardCommand, isPaletteActionShortcutAvailable, registerCommandPaletteActionCatalog } from './commandPaletteActionRuntime';
import type { Command } from './types';

describe('mounted command palette Actions', () => {
    it('requests the configured Action without broadening ordinary palette discovery', async () => {
        let invoked = false;
        const release = registerCommandPaletteActionCatalog(commandId => commandId === 'action:session.stop'
            ? [{ id: commandId, title: 'Stop', action: () => { invoked = true; } }] : []);
        try {
            expect(executeCommandPaletteKeyboardCommand('action:session.stop')).toBe('handled');
            await Promise.resolve();
            expect(invoked).toBe(true);
        } finally { release(); }
    });
    it('passes an Ask binding to the current Action command without changing ordinary invocation', async () => {
        const invocations: unknown[] = [];
        const release = registerCommandPaletteActionCatalog(() => [{ id: 'action:session.open', title: 'Open',
            action: invocation => { invocations.push(invocation); } }]);
        try {
            executeCommandPaletteKeyboardCommand('action:session.open', { targetMode: 'ask' });
            await Promise.resolve();
            expect(invocations).toEqual([{ targetMode: 'ask' }]);
        } finally { release(); }
    });
    it('invokes the current plugin contribution for its durable qualified binding id', async () => {
        let invoked = false;
        const release = registerCommandPaletteActionCatalog(() => [{
            id: 'plugin-action:acme.tools/run', actionSpecId: 'acme.tools/run', title: 'Run',
            action: () => { invoked = true; },
        }]);
        try {
            expect(executeCommandPaletteKeyboardCommand('action:acme.tools/actions/run')).toBe('handled');
            await Promise.resolve();
            expect(invoked).toBe(true);
        } finally { release(); }
    });

    it('runs the current palette callback for bound Actions including bespoke variants and releases unavailable commands', async () => {
        let invoked = '';
        let commands: readonly Command[] = [{ id: 'voice-mode:0', actionSpecId: 'ui.voice_global.reset', title: 'Reset', action: () => { invoked = 'voice'; } },
            { id: 'session.action:ui.session.rename', title: 'Rename', action: () => { invoked = 'rename'; } }];
        const release = registerCommandPaletteActionCatalog(() => commands);
        try {
            expect(isPaletteActionShortcutAvailable('action:ui.voice_global.reset')).toBe(true);
            expect(executeCommandPaletteKeyboardCommand('action:ui.voice_global.reset')).toBe('handled');
            await Promise.resolve();
            expect(invoked).toBe('voice');
            expect(executeCommandPaletteKeyboardCommand('session.action:ui.session.rename')).toBe('handled');
            await Promise.resolve();
            expect(invoked).toBe('rename');
            commands = [];
            expect(isPaletteActionShortcutAvailable('action:ui.voice_global.reset')).toBe(false);
            expect(executeCommandPaletteKeyboardCommand('action:ui.voice_global.reset')).toBe('pass');
            expect(executeCommandPaletteKeyboardCommand('session.action:ui.session.rename')).toBe('pass');
        } finally { release(); }
    });
    it('does not reclassify commands with an existing Action policy as generic host commands', async () => {
        let invoked = false;
        const release = registerCommandPaletteActionCatalog(() => [{
            id: 'action:ui.voice_global.reset', title: 'Reset voice', actionSpecId: 'ui.voice_global.reset',
            action: () => { invoked = true; },
        }]);
        try {
            await expect(executeCommandPaletteAction({ actionId: 'ui.command_palette.list', input: {}, context: { surface: 'agent' } }))
                .resolves.toEqual({ ok: true, result: { commands: [] } });
            await expect(executeCommandPaletteAction({ actionId: 'ui.command_palette.invoke', input: { commandId: 'action:ui.voice_global.reset' }, context: { surface: 'agent' } }))
                .resolves.toMatchObject({ ok: false, errorCode: 'unsupported_action' });
            expect(invoked).toBe(false);
        } finally { release(); }
    });
    it('reads current entries and invokes the latest callback instead of a retained command', async () => {
        let destination = '';
        let commands: readonly Command[] = [{ id: 'account', title: 'Account', action: () => { destination = 'old'; } }];
        const release = registerCommandPaletteActionCatalog(() => commands);
        try {
            await expect(executeCommandPaletteAction({ actionId: 'ui.command_palette.list', input: {}, context: {} }))
                .resolves.toEqual({ ok: true, result: { commands: [{ id: 'account', title: 'Account' }] } });
            commands = [{ id: 'account', title: 'Current account', action: () => { destination = 'current'; } }];
            await expect(executeCommandPaletteAction({ actionId: 'ui.command_palette.invoke', input: { commandId: 'account' }, context: {} }))
                .resolves.toEqual({ ok: true, result: { invoked: true } });
            expect(destination).toBe('current');
            commands = [];
            await expect(executeCommandPaletteAction({ actionId: 'ui.command_palette.invoke', input: { commandId: 'account' }, context: {} }))
                .resolves.toMatchObject({ ok: false, errorCode: 'unsupported_action' });
            expect(destination).toBe('current');
        } finally { release(); }
    });

    it('invokes an already available command without preparing the voice settings catalog', async () => {
        const openAccount = vi.fn();
        const prepareSettings = vi.fn(async () => { throw new Error('settings module unavailable'); });
        const release = registerCommandPaletteActionCatalog(() => [
            { id: 'account', title: 'Account', action: openAccount },
        ], prepareSettings);
        try {
            await expect(executeCommandPaletteAction({ actionId: 'ui.command_palette.invoke', input: { commandId: 'account' }, context: {} }))
                .resolves.toEqual({ ok: true, result: { invoked: true } });
            expect(openAccount).toHaveBeenCalledOnce();
            expect(prepareSettings).not.toHaveBeenCalled();
        } finally { release(); }
    });

    it('prepares the catalog when a lazy settings operation is requested', async () => {
        const openSetting = vi.fn();
        const commandId = 'setting-operation:voice-test';
        let prepared = false;
        const release = registerCommandPaletteActionCatalog(() => prepared ? [
            { id: commandId, title: 'Voice setting', action: openSetting },
        ] : [], async () => { prepared = true; });
        try {
            await expect(executeCommandPaletteAction({ actionId: 'ui.command_palette.invoke', input: { commandId }, context: {} }))
                .resolves.toEqual({ ok: true, result: { invoked: true } });
            expect(openSetting).toHaveBeenCalledOnce();
        } finally { release(); }
    });

    it('lists available entries after optional settings preparation fails and preserves the refusal on settings invocation', async () => {
        const release = registerCommandPaletteActionCatalog(() => [
            { id: 'account', title: 'Account', action: () => {} },
        ], async () => { throw Object.assign(new Error('settings module unavailable'), { code: 'voice_module_unavailable' }); });
        try {
            await expect(executeCommandPaletteAction({ actionId: 'ui.command_palette.list', input: {}, context: {} }))
                .resolves.toEqual({ ok: true, result: { commands: [{ id: 'account', title: 'Account' }] } });
            await expect(executeCommandPaletteAction({
                actionId: 'ui.command_palette.invoke', input: { commandId: 'setting-operation:voice-test' }, context: {},
            })).resolves.toMatchObject({ ok: false, errorCode: 'voice_module_unavailable' });
        } finally { release(); }
    });

    it('retires mounts without clearing a newer owner and refuses cancelled or unmounted invocation', async () => {
        let invoked = false;
        const oldRelease = registerCommandPaletteActionCatalog(() => []);
        const release = registerCommandPaletteActionCatalog(() => [{ id: 'new-session', title: 'New session', action: () => { invoked = true; } }]);
        oldRelease();
        const cancellation = new AbortController();
        cancellation.abort();
        try {
            await expect(executeCommandPaletteAction({ actionId: 'ui.command_palette.invoke', input: { commandId: 'new-session' }, context: { signal: cancellation.signal } }))
                .resolves.toMatchObject({ ok: false });
            expect(invoked).toBe(false);
            await expect(executeCommandPaletteAction({ actionId: 'ui.command_palette.invoke', input: { commandId: 'new-session' }, context: {} }))
                .resolves.toMatchObject({ ok: true });
            expect(invoked).toBe(true);
        } finally { release(); }
        await expect(executeCommandPaletteAction({ actionId: 'ui.command_palette.list', input: {}, context: {} }))
            .resolves.toMatchObject({ ok: false, errorCode: 'unsupported_action' });
    });
});
