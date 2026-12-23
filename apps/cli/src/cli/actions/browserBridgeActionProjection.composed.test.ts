import { describe, expect, it } from 'vitest';

import { composeActionCliInput, parseActionCliCommandInput } from './parseCommandInput';
import { findCompiledActionCliCommandAsync } from './compiledCommands';
import { stripTransportTokens } from './executeCommand';

describe('Browser bridge CLI setup', () => {
    it('selects the Firefox installer from the actual capture-only popup command', async () => {
        const { setupCommand } = await import('../../../../browser-extension/popup.js');
        const path = ['browser', 'bridge', 'install'];
        const command = await findCompiledActionCliCommandAsync(path);
        if (!command) throw new Error('Browser bridge install command unavailable');
        const argv = setupCommand('browser-bridge@happier.dev').split(' ').slice(1);
        const parsed = parseActionCliCommandInput(command, stripTransportTokens(command, argv));
        expect(parsed).toMatchObject({ ok: true });
        if (!parsed.ok) throw new Error('Popup setup command was refused');
        expect(composeActionCliInput({ parsed, canonicalSchema: command.spec.inputSchema,
            callerSchema: command.callerSchema, context: { actionId: command.actionId, invocationId: 'firefox-setup' },
        })).toMatchObject({ ok: true, input: { extensionIds: ['browser-bridge@happier.dev'] } });
    });

    it('binds native-host installation to the registered Browser bridge Action', async () => {
        const path = ['browser', 'bridge', 'install'];
        const command = await findCompiledActionCliCommandAsync(path);
        expect(command?.actionId).toBe('browser.bridge.installHost');
        if (!command) throw new Error('Browser bridge install command unavailable');
        const argv = [...path, '--input-json', '{"browsers":["chrome"]}'];
        const parsed = parseActionCliCommandInput(command, stripTransportTokens(command, argv));
        expect(parsed).toMatchObject({ ok: true, canonicalBase: { browsers: ['chrome'] } });
        if (!parsed.ok) throw new Error('Browser bridge install arguments were refused');
        expect(composeActionCliInput({ parsed, canonicalSchema: command.spec.inputSchema,
            callerSchema: command.callerSchema, context: { actionId: command.actionId, invocationId: 'native-host-install' },
        })).toMatchObject({ ok: true, input: { browsers: ['chrome'] } });
    });
});
