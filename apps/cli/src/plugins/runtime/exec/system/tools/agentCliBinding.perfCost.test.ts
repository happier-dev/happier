import { describe, expect, it } from 'vitest';

import { createAgentCliHostResolutionEnvironment } from './agentCliBinding';

describe('createAgentCliHostResolutionEnvironment cost contract', () => {
    it('reuses the input processEnv directly when happyHomeDir is omitted or already matches HAPPIER_HOME_DIR', () => {
        const env: NodeJS.ProcessEnv = {
            HOME: '/tmp/user-home',
            HAPPIER_HOME_DIR: '/tmp/user-home/.happier',
            PATH: '/usr/bin',
        };

        expect(createAgentCliHostResolutionEnvironment({ processEnv: env })).toBe(env);
        expect(createAgentCliHostResolutionEnvironment({
            processEnv: env,
            happyHomeDir: '/tmp/user-home/.happier',
        })).toBe(env);

        const overridden = createAgentCliHostResolutionEnvironment({
            processEnv: env,
            happyHomeDir: '/tmp/other/.happier',
        });
        expect(overridden).not.toBe(env);
        expect(overridden.HAPPIER_HOME_DIR).toBe('/tmp/other/.happier');
        expect(overridden.HOME).toBe('/tmp/user-home');
    });
});
