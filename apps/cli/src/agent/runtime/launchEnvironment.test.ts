import { describe, expect, it } from 'vitest';

import { WITHHELD_SESSION_ACCOUNT } from '@/agent/runtime/lifecycle/withheldSessionAccount';

import { HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR } from '@/daemon/spawn/spawnExplicitEnvKeysMarker';
import { readProviderNamesOfPickedLaunch, resolveNativeAgentLaunchEnvironment } from './launchEnvironment';

describe('resolveNativeAgentLaunchEnvironment', () => {
    it.each(['linux', 'darwin', 'win32'] as const)('inherits tool idle values and preserves authored overrides, unsets and Off on %s', platform => {
        const key = platform === 'win32' ? 'Agent_Browser_Idle_Timeout_Ms' : 'AGENT_BROWSER_IDLE_TIMEOUT_MS';
        const processEnv = { [key]: '300000' };
        expect(resolveNativeAgentLaunchEnvironment({ processEnv, platform }).values)
            .toEqual({ [key]: '300000' });
        expect(resolveNativeAgentLaunchEnvironment({ processEnv, platform,
            environmentVariables: { AGENT_BROWSER_IDLE_TIMEOUT_MS: '' } }).values)
            .toEqual({ AGENT_BROWSER_IDLE_TIMEOUT_MS: '' });
        expect(resolveNativeAgentLaunchEnvironment({ processEnv, platform,
            unsetEnvironmentVariables: ['AGENT_BROWSER_IDLE_TIMEOUT_MS'] }).values).toEqual({});
        // Off is already captured at Session birth; no new policy read/default is invented here.
        expect(resolveNativeAgentLaunchEnvironment({ processEnv: {}, platform }).values).toEqual({});
    });
    it('passes on what the person exported, without Happier\'s own controls and what another launch prepared', () => {
        const exported = { PATH: '/usr/local/bin:/usr/bin:/bin', NODE_EXTRA_CA_CERTS: '/host/trusted-ca.pem',
            HTTPS_PROXY: 'http://proxy.test:3128', PLAYWRIGHT_BROWSERS_PATH: '/browsers', ANTHROPIC_API_KEY: 'exported-key' };
        expect(resolveNativeAgentLaunchEnvironment({
            processEnv: { ...exported, HAPPIER_TOKEN: 'ambient-account-token',
                HAPPIER_SESSION_ATTACH_FILE: '/private/runner-attach', HAPPIER_HOME_DIR: '/private/happier-home',
                HAPPIER_STACK_PROCESS_KIND: 'session', HAPPIER_STACK_TOOL_TRACE_DIR: '/private/trace',
                [HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR]: '[]',
                HAPPIER_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_JSON: '["OPENAI_API_KEY"]', OPENAI_API_KEY: 'prepared-for-another-launch' },
            environmentVariables: { PROFILE_SECRET: 'admitted-secret' },
            platform: 'linux',
        })).toEqual({ values: { ...exported, PROFILE_SECRET: 'admitted-secret' },
            unset: ['OPENAI_API_KEY', 'HAPPIER_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_JSON'] });
    });

    it.each(['linux', 'win32'] as const)('removes inherited spellings and keeps the selected launch value on %s', platform => {
        expect(resolveNativeAgentLaunchEnvironment({
            processEnv: {
                parent_materialized_value: 'parent-value',
                UNRELATED_PROCESS_ENV: 'native-value',
                HAPPIER_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_JSON: '["PARENT_MATERIALIZED_VALUE"]',
            },
            environmentVariables: { PARENT_MATERIALIZED_VALUE: 'selected-value' },
            platform,
        })).toEqual({
            values: { PARENT_MATERIALIZED_VALUE: 'selected-value', UNRELATED_PROCESS_ENV: 'native-value' },
            unset: ['parent_materialized_value', 'HAPPIER_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_JSON'],
        });
    });

    it('names everything an exported value could use to compete with a picked account or key', () => {
        const agent = { cliMetadata: { auth: { environmentVariables: ['EXAMPLE_API_KEY', 'EXAMPLE_TOKEN'] } },
            definition: { providerRequirements: { acceptsProtocols: ['anthropic'], required: { streaming: true },
                credentialSupport: { supportsNoAuth: true, apiKeyTransports: [] },
                authIsolation: { suppressConnectedServiceIds: [], ownedEnvKeys: ['EXAMPLE_TOKEN', 'EXAMPLE_BASE_URL'], optionalOwnedEnvKeys: ['EXAMPLE_MODEL'] },
                materialization: 'spawnEnv', applyPolicy: 'restart_session', supportsFreeformModelIds: true } } };
        expect(readProviderNamesOfPickedLaunch([agent] as never, { EXAMPLE_API_KEY: 'picked' }))
            .toEqual(['EXAMPLE_TOKEN', 'EXAMPLE_BASE_URL', 'EXAMPLE_MODEL']);
    });

    it.each(['linux', 'win32'] as const)('tells the Agent its Session has no sign-in on this Machine, and never names a sign-in file, on %s', platform => {
        const key = platform === 'win32' ? 'Happier_Session_Requester_Credential_File' : 'HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE';
        expect(resolveNativeAgentLaunchEnvironment({ processEnv: { [key]: WITHHELD_SESSION_ACCOUNT }, platform }).values)
            .toEqual({ [key]: WITHHELD_SESSION_ACCOUNT });
        expect(resolveNativeAgentLaunchEnvironment({ processEnv: { [key]: '/private/requester-session.key' }, platform }).values)
            .toEqual({});
    });

    it.each(['linux', 'darwin', 'win32'] as const)('preserves explicit empty PATH and explicit unsets on %s', platform => {
        const processEnv = { PATH: '/inherited', PATHEXT: '.EXE', NODE_EXTRA_CA_CERTS: '/host/trusted-ca.pem' };
        expect(resolveNativeAgentLaunchEnvironment({ processEnv, environmentVariables: { PATH: '' }, platform }).values.PATH).toBe('');
        expect(resolveNativeAgentLaunchEnvironment({ processEnv,
            environmentVariables: { NODE_EXTRA_CA_CERTS: '/profile/trusted-ca.pem' }, platform }).values.NODE_EXTRA_CA_CERTS).toBe('/profile/trusted-ca.pem');
        const unset = resolveNativeAgentLaunchEnvironment({ processEnv, unsetEnvironmentVariables: ['PATH', 'NODE_EXTRA_CA_CERTS'], platform });
        expect(unset.values).not.toHaveProperty('PATH');
        expect(unset.values).not.toHaveProperty('NODE_EXTRA_CA_CERTS');
        expect(unset.unset).toEqual(['PATH', 'NODE_EXTRA_CA_CERTS']);
        expect(processEnv.PATH).toBe('/inherited');
    });

    it('uses Windows environment identity for inherited Path and PATHEXT plus explicit overrides', () => {
        expect(resolveNativeAgentLaunchEnvironment({
            processEnv: { Path: 'C:\\Windows\\System32;C:\\Tools', PathExt: '.CMD;.EXE',
                Node_Extra_Ca_Certs: 'C:\\trust\\host.pem' },
            environmentVariables: { PATH: 'D:\\SelectedTools', NODE_EXTRA_CA_CERTS: 'D:\\trust\\profile.pem' },
            platform: 'win32',
        })).toEqual({ values: { PATH: 'D:\\SelectedTools', PathExt: '.CMD;.EXE', NODE_EXTRA_CA_CERTS: 'D:\\trust\\profile.pem' }, unset: [] });
    });

    it.each(['linux', 'darwin', 'win32'] as const)('preserves native home discovery and Windows machine paths on %s', platform => {
        const windowsEnvironment = {
            SystemRoot: 'D:\\Windows', ComSpec: 'D:\\Windows\\System32\\cmd.exe', PATHEXT: '.EXE;.CMD', WINDIR: 'D:\\Windows',
            ProgramFiles: 'D:\\Applications', 'ProgramFiles(x86)': 'D:\\Applications (x86)', ProgramW6432: 'D:\\Applications',
            CommonProgramFiles: 'D:\\Applications\\Common Files', 'CommonProgramFiles(x86)': 'D:\\Applications (x86)\\Common Files',
            CommonProgramW6432: 'D:\\Applications\\Common Files', pRoGrAmDaTa: 'D:\\ProgramData',
            ALLUSERSPROFILE: 'D:\\ProgramData', PUBLIC: 'D:\\Users\\Public', COMPUTERNAME: 'WINDOWS-HOST',
            OS: 'Windows_NT', pRoCeSsOr_ArChItEcTuRe: 'AMD64',
        };
        const processEnv = { ...windowsEnvironment, HOME: 'D:\\Users\\private', USERPROFILE: 'D:\\Users\\private',
            APPDATA: 'D:\\Users\\private\\AppData\\Roaming' };
        const result = resolveNativeAgentLaunchEnvironment({ processEnv, platform });
        expect(result.values).toEqual(processEnv);
        expect(resolveNativeAgentLaunchEnvironment({ processEnv, platform,
            environmentVariables: { HOME: '/selected/home' }, unsetEnvironmentVariables: ['USERPROFILE'] }).values.HOME)
            .toBe('/selected/home');
        expect(resolveNativeAgentLaunchEnvironment({ processEnv, platform,
            unsetEnvironmentVariables: ['HOME', 'USERPROFILE'] }).values).not.toHaveProperty('HOME');
        expect(processEnv.ProgramFiles).toBe('D:\\Applications');
        if (platform === 'win32') {
            const overridden = resolveNativeAgentLaunchEnvironment({ processEnv, platform,
                environmentVariables: { PROGRAMFILES: 'E:\\Selected' }, unsetEnvironmentVariables: ['programfiles(x86)'] });
            expect(overridden.values.PROGRAMFILES).toBe('E:\\Selected');
            expect(overridden.values).not.toHaveProperty('ProgramFiles');
            expect(overridden.values).not.toHaveProperty('ProgramFiles(x86)');
            expect(overridden.unset).toEqual(['programfiles(x86)']);
        }
    });
});
