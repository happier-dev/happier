/**
 * Tests for the `preview-env` RPC handler.
 *
 * Ensures the daemon can safely preview effective environment variable values
 * (including ${VAR} expansion) without exposing secrets by default.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { buildSpawnChildProcessEnv } from '@/daemon/spawn/buildSpawnChildProcessEnv';
import { resolveSpawnChildEnvironment } from '@/daemon/spawn/resolveSpawnChildEnvironment';
import { registerSessionHandlers } from './registerSessionHandlers';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createEncryptedRpcTestClient } from './encryptedRpc.testkit';

function createTestRpcManager(params?: { scopePrefix?: string }) {
    const scopePrefix = params?.scopePrefix ?? 'machine-test';
    return createEncryptedRpcTestClient({
        scopePrefix,
        encryptionKey: new Uint8Array(32).fill(7),
        logger: () => undefined,
        registerHandlers: (manager) => registerSessionHandlers(manager, process.cwd()),
    });
}

type EnvPreviewSecretsPolicy = 'none' | 'redacted' | 'full';
type PreviewEnvSensitivitySource = 'forced' | 'hinted' | 'none';
type PreviewEnvDisplay = 'full' | 'redacted' | 'hidden' | 'unset';

interface PreviewEnvRequest {
    keys: string[];
    presenceOnlyKeys?: string[];
    extraEnv?: Record<string, string>;
    sensitiveKeys?: string[];
}

interface PreviewEnvValue {
    value: string | null;
    isSet: boolean;
    isSensitive: boolean;
    isForcedSensitive: boolean;
    sensitivitySource: PreviewEnvSensitivitySource;
    display: PreviewEnvDisplay;
}

interface PreviewEnvResponse {
    policy: EnvPreviewSecretsPolicy;
    values: Record<string, PreviewEnvValue>;
}

describe('registerCommonHandlers preview-env', () => {
    const trackedEnvKeys = [
        'PATH',
        'DEPLOY_ENV',
        'APP_CONFIG',
        'APP_MODE',
        'APP_LITERAL',
        'HAPPIER_ENV_PREVIEW_SECRETS',
        'npm_config_registry',
        'SECRET_TOKEN',
        'ANTHROPIC_AUTH_TOKEN',
        'HAPPIER_ENV_PREVIEW_SECRET_NAME_REGEX',
        'BAR_TOKEN',
        'UNSET_PRESENCE_FIXTURE',
    ] as const;
    const baselineEnv: Record<string, string | undefined> = Object.fromEntries(
        trackedEnvKeys.map((key) => [key, process.env[key]]),
    );

    const restoreTrackedEnv = () => {
        for (const key of trackedEnvKeys) {
            const value = baselineEnv[key];
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    };

    beforeEach(() => {
        restoreTrackedEnv();
    });

    afterEach(() => {
        restoreTrackedEnv();
    });

    it('previews the same Preset references and PATH as the child receives', async () => {
        const machineEnv = { PATH: '/usr/bin', DEPLOY_ENV: 'production' };
        process.env.PATH = machineEnv.PATH;
        process.env.DEPLOY_ENV = machineEnv.DEPLOY_ENV;
        process.env.HAPPIER_ENV_PREVIEW_SECRETS = 'none';
        const presetEnv = {
            DEPLOY_TARGET: '${DEPLOY_ENV}',
            DEPLOY_ENV: 'staging',
            PATH: '/custom:${PATH}',
            LOOP_A: '${LOOP_B}',
            LOOP_B: '${LOOP_A}',
        };

        const { call } = createTestRpcManager();
        const preview = await call<PreviewEnvResponse, PreviewEnvRequest>(RPC_METHODS.PREVIEW_ENV, {
            keys: Object.keys(presetEnv),
            extraEnv: presetEnv,
        });
        const spawn = await resolveSpawnChildEnvironment({
            options: { directory: '.' },
            profileEnvironmentVariables: presetEnv,
            daemonSpawnHooks: null,
            processEnv: machineEnv,
            logDebug() {},
            logInfo() {},
            logWarn() {},
        });
        if (!spawn.ok) throw new Error(spawn.errorMessage);
        const childEnv = buildSpawnChildProcessEnv({
            processEnv: machineEnv,
            extraEnv: spawn.extraEnvForChild,
            unsetEnvKeys: spawn.unsetEnvKeys,
        });

        const previewEnv = Object.fromEntries(Object.entries(preview.values).map(([key, result]) => [key, result.value]));
        const expected = {
            DEPLOY_TARGET: 'staging',
            DEPLOY_ENV: 'staging',
            PATH: '/custom:/usr/bin',
            LOOP_A: '${LOOP_A}',
            LOOP_B: '${LOOP_A}',
        };
        expect.soft(previewEnv).toEqual(expected);
        expect.soft(childEnv).toMatchObject(expected);
        expect(childEnv).toMatchObject(previewEnv);
    });

    it.each(['machine override', undefined])('round-trips an object fallback when the Machine value is %s', async machineValue => {
        if (machineValue === undefined) delete process.env.APP_CONFIG;
        else process.env.APP_CONFIG = machineValue;
        delete process.env.APP_MODE;
        delete process.env.APP_LITERAL;
        process.env.HAPPIER_ENV_PREVIEW_SECRETS = 'none';
        const machineEnv = machineValue === undefined ? {} : { APP_CONFIG: machineValue };
        const presetEnv = {
            APP_SETTINGS: '${APP_CONFIG:-{"outer":{"mode":"${APP_MODE:-dev}","label":"closing }"}}}/suffix',
            LITERAL: '${APP_LITERAL:-an opening {} suffix',
        };
        const { call } = createTestRpcManager();
        const preview = await call<PreviewEnvResponse, PreviewEnvRequest>(RPC_METHODS.PREVIEW_ENV, {
            keys: Object.keys(presetEnv), extraEnv: presetEnv,
        });
        const spawn = await resolveSpawnChildEnvironment({
            options: { directory: '.' },
            profileEnvironmentVariables: presetEnv,
            daemonSpawnHooks: null,
            processEnv: machineEnv,
            logDebug() {},
            logInfo() {},
            logWarn() {},
        });
        if (!spawn.ok) throw new Error(spawn.errorMessage);
        const childEnv = buildSpawnChildProcessEnv({
            processEnv: machineEnv, extraEnv: spawn.extraEnvForChild, unsetEnvKeys: spawn.unsetEnvKeys,
        });
        const expected = machineValue ?? '{"outer":{"mode":"dev","label":"closing }"}}';
        expect.soft(preview.values.APP_SETTINGS.value).toBe(expected + '/suffix');
        expect.soft(childEnv.APP_SETTINGS).toBe(expected + '/suffix');
        expect(preview.values.LITERAL.value).toBe('an opening { suffix');
        expect(childEnv.LITERAL).toBe('an opening { suffix');
    });

    it('accepts lowercase env var keys', async () => {
        process.env.npm_config_registry = 'https://example.test';
        process.env.HAPPIER_ENV_PREVIEW_SECRETS = 'none';

        const { call } = createTestRpcManager();

        const result = await call<PreviewEnvResponse, PreviewEnvRequest>(RPC_METHODS.PREVIEW_ENV, {
            keys: ['npm_config_registry'],
        });

        expect(result.policy).toBe('none');
        expect(result.values.npm_config_registry.display).toBe('full');
        expect(result.values.npm_config_registry.value).toBe('https://example.test');
    });

    it('rejects dangerous prototype keys', async () => {
        process.env.HAPPIER_ENV_PREVIEW_SECRETS = 'none';

        const { call } = createTestRpcManager();

        const result = await call<{ error: string }, { keys: string[] }>(RPC_METHODS.PREVIEW_ENV, {
            keys: ['__proto__'],
        });

        expect(result.error).toMatch(/Invalid env var key/);
    });

    it('hides sensitive values when HAPPIER_ENV_PREVIEW_SECRETS=none', async () => {
        process.env.SECRET_TOKEN = 'sk-1234567890';
        process.env.HAPPIER_ENV_PREVIEW_SECRETS = 'none';

        const { call } = createTestRpcManager();

        const result = await call<PreviewEnvResponse, PreviewEnvRequest>(RPC_METHODS.PREVIEW_ENV, {
            keys: ['ANTHROPIC_AUTH_TOKEN'],
            extraEnv: {
                ANTHROPIC_AUTH_TOKEN: '${SECRET_TOKEN}',
            },
            sensitiveKeys: ['SECRET_TOKEN', 'ANTHROPIC_AUTH_TOKEN'],
        });

        expect(result.policy).toBe('none');
        expect(result.values.ANTHROPIC_AUTH_TOKEN.isSensitive).toBe(true);
        expect(result.values.ANTHROPIC_AUTH_TOKEN.isForcedSensitive).toBe(true);
        expect(result.values.ANTHROPIC_AUTH_TOKEN.sensitivitySource).toBe('forced');
        expect(result.values.ANTHROPIC_AUTH_TOKEN.display).toBe('hidden');
        expect(result.values.ANTHROPIC_AUTH_TOKEN.value).toBeNull();
    });

    it('redacts sensitive values when HAPPIER_ENV_PREVIEW_SECRETS=redacted', async () => {
        process.env.SECRET_TOKEN = 'sk-1234567890';
        process.env.HAPPIER_ENV_PREVIEW_SECRETS = 'redacted';

        const { call } = createTestRpcManager();

        const result = await call<PreviewEnvResponse, PreviewEnvRequest>(RPC_METHODS.PREVIEW_ENV, {
            keys: ['ANTHROPIC_AUTH_TOKEN'],
            extraEnv: {
                ANTHROPIC_AUTH_TOKEN: '${SECRET_TOKEN}',
            },
            sensitiveKeys: ['SECRET_TOKEN', 'ANTHROPIC_AUTH_TOKEN'],
        });

        expect(result.policy).toBe('redacted');
        expect(result.values.ANTHROPIC_AUTH_TOKEN.display).toBe('redacted');
        expect(result.values.ANTHROPIC_AUTH_TOKEN.value).toBe('sk-*******890');
    });

    it('returns full sensitive values when HAPPIER_ENV_PREVIEW_SECRETS=full', async () => {
        process.env.SECRET_TOKEN = 'sk-1234567890';
        process.env.HAPPIER_ENV_PREVIEW_SECRETS = 'full';

        const { call } = createTestRpcManager();

        const result = await call<PreviewEnvResponse, PreviewEnvRequest>(RPC_METHODS.PREVIEW_ENV, {
            keys: ['ANTHROPIC_AUTH_TOKEN'],
            extraEnv: {
                ANTHROPIC_AUTH_TOKEN: '${SECRET_TOKEN}',
            },
            sensitiveKeys: ['SECRET_TOKEN', 'ANTHROPIC_AUTH_TOKEN'],
        });

        expect(result.policy).toBe('full');
        expect(result.values.ANTHROPIC_AUTH_TOKEN.display).toBe('full');
        expect(result.values.ANTHROPIC_AUTH_TOKEN.value).toBe('sk-1234567890');
    });

    it.each(['full', 'redacted'])('returns only set status under the %s policy for a presence request', async policy => {
        process.env.SECRET_TOKEN = 'fixture-secret-value';
        process.env.APP_CONFIG = 'fixture-config-value';
        delete process.env.UNSET_PRESENCE_FIXTURE;
        process.env.HAPPIER_ENV_PREVIEW_SECRETS = policy;
        const { call } = createTestRpcManager();

        const result = await call<PreviewEnvResponse, PreviewEnvRequest>(RPC_METHODS.PREVIEW_ENV, {
            keys: [],
            presenceOnlyKeys: ['SECRET_TOKEN', 'APP_CONFIG', 'UNSET_PRESENCE_FIXTURE'],
            sensitiveKeys: ['SECRET_TOKEN'],
        });

        const statuses = Object.fromEntries(Object.entries(result.values).map(([name, row]) =>
            [name, { isSet: row.isSet, hasValue: row.value !== null, display: row.display }],
        ));
        expect(statuses).toEqual({
            SECRET_TOKEN: { isSet: true, hasValue: false, display: 'hidden' },
            APP_CONFIG: { isSet: true, hasValue: false, display: 'hidden' },
            UNSET_PRESENCE_FIXTURE: { isSet: false, hasValue: false, display: 'unset' },
        });
    });

    it('supports overriding the secret name regex via HAPPIER_ENV_PREVIEW_SECRET_NAME_REGEX', async () => {
        process.env.HAPPIER_ENV_PREVIEW_SECRETS = 'none';
        process.env.HAPPIER_ENV_PREVIEW_SECRET_NAME_REGEX = '^FOO$';
        process.env.BAR_TOKEN = 'sk-1234567890';

        const { call } = createTestRpcManager();

        const result = await call<PreviewEnvResponse, PreviewEnvRequest>(RPC_METHODS.PREVIEW_ENV, {
            keys: ['BAR_TOKEN'],
        });

        expect(result.policy).toBe('none');
        expect(result.values.BAR_TOKEN.isSensitive).toBe(false);
        expect(result.values.BAR_TOKEN.isForcedSensitive).toBe(false);
        expect(result.values.BAR_TOKEN.sensitivitySource).toBe('none');
        expect(result.values.BAR_TOKEN.display).toBe('full');
        expect(result.values.BAR_TOKEN.value).toBe('sk-1234567890');
    });

    it('falls back to default secret regex when HAPPIER_ENV_PREVIEW_SECRET_NAME_REGEX is invalid', async () => {
        process.env.HAPPIER_ENV_PREVIEW_SECRETS = 'none';
        process.env.HAPPIER_ENV_PREVIEW_SECRET_NAME_REGEX = '(';
        process.env.BAR_TOKEN = 'sk-1234567890';

        const { call } = createTestRpcManager();

        const result = await call<PreviewEnvResponse, PreviewEnvRequest>(RPC_METHODS.PREVIEW_ENV, {
            keys: ['BAR_TOKEN'],
        });

        expect(result.policy).toBe('none');
        expect(result.values.BAR_TOKEN.isSensitive).toBe(true);
        expect(result.values.BAR_TOKEN.isForcedSensitive).toBe(true);
        expect(result.values.BAR_TOKEN.sensitivitySource).toBe('forced');
        expect(result.values.BAR_TOKEN.display).toBe('hidden');
        expect(result.values.BAR_TOKEN.value).toBeNull();
    });
});
