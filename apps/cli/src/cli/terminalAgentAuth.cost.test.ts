import { expect, it } from 'vitest';

import { eagerSourceModules, readSourceModuleInputs } from '@/testkit/sourceModuleGraph';

it('keeps the generic Action executor out of direct Agent auth until named inventory is requested', async () => {
    const root = 'src/cli/connectedServices/resolveDirectCliConnectedServiceBindings.ts';
    const inputs = await readSourceModuleInputs([root]);
    const closure = eagerSourceModules(inputs, [root]);
    const bytes = [...closure].reduce((sum, path) => sum + inputs[path]!.bytes, 0);
    console.info(`Direct Agent auth source inputs: ${closure.size} files, ${bytes} bytes`);
    expect(closure.has('src/session/actions/createCliActionExecutorFromCredentials.ts')).toBe(false);
}, 240_000);
