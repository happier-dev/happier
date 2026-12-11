import { describe, expect, it } from 'vitest';

import { composeActionCliInput, parseActionCliCommandInput } from './parseCommandInput';
import { findCompiledActionCliCommand } from './compiledCommands';
import { stripTransportTokens } from './executeCommand';

describe('Browser bridge CLI setup', () => {
    it('binds native-host installation to the registered Browser bridge Action', () => {
        const path = ['browser', 'bridge', 'install'];
        const command = findCompiledActionCliCommand(path);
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
