import { describe, expect, it } from 'vitest';
import { buildSavedWorkflowCommands, prepareSavedWorkflowInputs } from './savedWorkflowCommands';
import { executeCommandPaletteKeyboardCommand, registerCommandPaletteActionCatalog } from '@/components/appShell/commandPalette/commandPaletteActionRuntime';

describe('saved Workflow commands', () => {
    it('uses the same invocation for palette and keyboard, keeping a deleted binding visible', async () => {
        const invoked: string[] = [];
        const commands = buildSavedWorkflowCommands({ definitions: [{ definitionId: 'review', metadata: { title: 'My review' } }],
            configuredIds: ['workflow:deleted'], invoke: async id => { invoked.push(id); } });
        const release = registerCommandPaletteActionCatalog(() => commands);
        try {
            await commands[0]!.action();
            expect(executeCommandPaletteKeyboardCommand('workflow:review')).toBe('handled');
            await Promise.resolve();
            expect(invoked).toEqual(['review', 'review']);
            await commands.find(command => command.id === 'workflow:deleted')!.action();
            expect(invoked.at(-1)).toBe('deleted');
        } finally { release(); }
    });
    it('uses declared and current Session defaults, and prepares when required input is missing', () => {
        const inputs = [{ name: 'source', valueType: 'json' as const, required: true, inputType: { hostType: 'session' as const }, defaultFrom: 'origin_session' as const },
            { name: 'instructions', valueType: 'string' as const, required: true }];
        expect(prepareSavedWorkflowInputs(inputs, { serverId: 'home', sessionId: 'current' }).complete).toBe(false);
        expect(prepareSavedWorkflowInputs([{ ...inputs[1]!, required: false, default: 'Review carefully' }, inputs[0]!],
            { serverId: 'home', sessionId: 'other' })).toEqual({ complete: true,
            inputs: { instructions: 'Review carefully', source: { serverId: 'home', sessionId: 'other' } } });
    });
});
