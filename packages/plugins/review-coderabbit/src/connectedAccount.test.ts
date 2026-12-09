import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { listConnectedAccountSecretCredentialKeysV1 } from '@happier-dev/protocol/connect/pluginConnectedAccountAuthenticationV2';
import type { ConnectedAccountAuthenticationContext, ConnectedAccountReadContext, ConnectedAccountCredentialStore } from '@happier-dev/plugin-sdk/connected-accounts';
import { describe, expect, it, vi } from 'vitest';
import { PLUGIN_MANIFEST } from './manifest.js';
import { activate } from './activate.js';

describe('CodeRabbit vendor-owned manual login and selected native home', () => {
  it.each(['connected', 'missing', 'vendor-refused', 'tool-unavailable'] as const)(
    'imports only a usable saved login without writing to the original home (%s)',
    async scenario => {
      const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
      const nativeHome = await mkdtemp(join(tmpdir(), 'coderabbit-native-fixture-'));
      vi.stubEnv('HOME', nativeHome);
      vi.stubEnv('USERPROFILE', nativeHome);
      try {
        const runtime = kit.registration('connectedAccountDescriptors', 'coderabbit-account');
        const mode = runtime?.authentication.modes['native-import'];
        expect(mode?.kind).toBe('manual');
        if (!runtime || mode?.kind !== 'manual') throw new Error('Expected the CodeRabbit native import mode');

        const path = join(nativeHome, '.coderabbit', 'auth.json');
        const token = 'synthetic-imported-access-token';
        const auth = JSON.stringify({ accessToken: token, region: 'eu' }) + '\n';
        if (scenario !== 'missing') {
          await mkdir(join(nativeHome, '.coderabbit'));
          await writeFile(path, auth, { mode: 0o600 });
        }
        const values = new Map<string, string>();
        const credentials: ConnectedAccountCredentialStore = {
          async get(name) { return values.get(name) ?? null; },
          async set(name, value) { values.set(name, value); },
          async delete(name) { values.delete(name); },
        };
        let probeHome: string | undefined;
        const context = {
          signal: new AbortController().signal, attemptCredentials: credentials, credentials,
          services: { exec: { async run(request: { args?: readonly string[]; env?: Readonly<Record<string, string>> }) {
            expect(request.args).toEqual(['auth', 'status', '--agent']);
            expect(request.env?.CODERABBIT_API_KEY).toBe('');
            probeHome = request.env?.HOME;
            expect(probeHome).toBeTruthy();
            expect(probeHome).not.toBe(nativeHome);
            expect(await readFile(join(probeHome!, '.coderabbit', 'auth.json'), 'utf8')).toBe(auth);
            if (scenario === 'tool-unavailable') return {
              termination: { observed: { kind: 'failed', diagnostic: { code: 'system_tool_unavailable', severity: 'error', message: 'Fixture tool is unavailable.' } } },
            };
            return { termination: { observed: { kind: 'exit', exitCode: 0 } },
              stdout: new TextEncoder().encode(JSON.stringify({
                type: 'status', phase: 'auth', authenticated: scenario === 'connected',
              })) };
          } } },
        } as unknown as ConnectedAccountAuthenticationContext & ConnectedAccountReadContext;
        const result = await mode.complete({ fields: { source: 'native' } }, context);
        if (scenario === 'missing') {
          expect(probeHome).toBeUndefined();
        } else {
          expect(await readFile(path, 'utf8')).toBe(auth);
          await expect(readFile(join(probeHome!, '.coderabbit', 'auth.json'))).rejects.toMatchObject({ code: 'ENOENT' });
        }
        if (scenario !== 'connected') {
          expect(result).toMatchObject({ status: 'unavailable', diagnostic: {
            code: scenario === 'tool-unavailable' ? 'system_tool_unavailable' : 'coderabbit_native_credentials_unavailable',
          } });
          expect(values.size).toBe(0);
          return;
        }
        expect(result).toMatchObject({ status: 'connected', credentialKind: 'oauth' });
        const materialized = await runtime.materialize({ kind: 'files', fileIds: ['.coderabbit/auth.json'] }, context);
        expect(materialized).toEqual({ kind: 'files',
          files: { '.coderabbit/auth.json': Buffer.from(auth) }, secretValues: [auth, token] });
        expect(JSON.stringify(result)).not.toContain(token);
      } finally {
        vi.unstubAllEnvs();
        await rm(nativeHome, { recursive: true, force: true });
        await kit.dispose();
      }
    },
  );

  it('admits a Saved Secret for the Agentic API key mode', () => {
    const service = PLUGIN_MANIFEST.contributes.connectedAccountDescriptors?.find(candidate => candidate.id === 'coderabbit-account');
    const mode = service?.authentication?.modes.find(candidate => candidate.id === 'api-key');
    expect(listConnectedAccountSecretCredentialKeysV1(mode).get('apiKey')).toBe('apiKey');
  });

  it.each(['connected', 'vendor-refused', 'launch-failed', 'launch-threw'] as const)(
    'keeps the Agentic API key inside the login boundary when %s',
    async scenario => {
      const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
      const logs = [vi.spyOn(console, 'log'), vi.spyOn(console, 'info'), vi.spyOn(console, 'debug'),
        vi.spyOn(console, 'warn'), vi.spyOn(console, 'error')];
      try {
        const runtime = kit.registration('connectedAccountDescriptors', 'coderabbit-account');
        const mode = runtime?.authentication.modes['api-key'];
        if (mode?.kind !== 'manual') throw new Error('Expected the Agentic API key mode');
        const key = 'synthetic-agentic-key-never-observable';
        const auth = JSON.stringify({ apiKey: key, region: 'eu' });
        const values = new Map<string, string>();
        const credentials: ConnectedAccountCredentialStore = {
          async get(name) { return values.get(name) ?? null; },
          async set(name, value) { values.set(name, value); },
          async delete(name) { values.delete(name); },
        };
        let home = '';
        const launches: (readonly string[])[] = [];
        const observedOutput: string[] = [];
        const hostLog = vi.fn();
        const context = {
          signal: new AbortController().signal, attemptCredentials: credentials, credentials,
          services: { logger: { debug: hostLog, info: hostLog, warn: hostLog, error: hostLog },
            exec: { async run(request: { args?: readonly string[]; env?: Readonly<Record<string, string>> },
            options?: { outputDelivery?: string }) {
            const args = request.args ?? [];
            launches.push(args);
            home = request.env?.HOME ?? '';
            expect(Object.values(request.env ?? {})).not.toContain(key);
            const login = args.includes('login');
            const echo = login ? `Vendor echo: ${args.join(' ')}` : '{"type":"status","phase":"auth","authenticated":true}';
            if (options?.outputDelivery === 'invocation') observedOutput.push(echo);
            if (login && scenario === 'launch-threw') throw new Error(echo);
            if (login && scenario === 'launch-failed') return {
              termination: { observed: { kind: 'failed', diagnostic: { code: 'plugin_exec_spawn_failed', message: echo, details: { command: echo } } } },
            };
            if (login && scenario === 'connected') {
              await mkdir(join(home, '.coderabbit'), { recursive: true });
              await writeFile(join(home, '.coderabbit/auth.json'), auth, { mode: 0o600 });
            }
            return { termination: { observed: { kind: 'exit', exitCode: login && scenario === 'vendor-refused' ? 1 : 0 } },
              stdout: new TextEncoder().encode(echo), stderr: new TextEncoder().encode(echo) };
          } } },
        } as unknown as ConnectedAccountAuthenticationContext & ConnectedAccountReadContext;
        const result = await mode.complete({ fields: { region: 'eu', apiKey: key } }, context);
        expect(launches[0]).toEqual(['auth', 'login', '--api-key', key, '--region', 'eu']);
        expect(launches.slice(1).flat().includes(key)).toBe(false);
        expect(JSON.stringify({ result, invocationOutput: observedOutput,
          logs: [...logs.flatMap(log => log.mock.calls), ...hostLog.mock.calls] })).not.toContain(key);
        await expect(readFile(join(home, '.coderabbit/auth.json'))).rejects.toMatchObject({ code: 'ENOENT' });
        if (scenario !== 'connected') {
          expect(result.status).toBe('unavailable');
          expect(values.size).toBe(0);
          return;
        }
        expect(result).toMatchObject({ status: 'connected', credentialKind: 'token' });
        expect(await runtime?.status(context)).toMatchObject({ status: 'connected', credentialKind: 'token' });
        const materialized = await runtime?.materialize({ kind: 'files', fileIds: ['.coderabbit/auth.json'] }, context);
        expect(materialized?.kind).toBe('files');
        if (materialized?.kind !== 'files') throw new Error('Expected a native login file');
        expect(new TextDecoder().decode(materialized.files['.coderabbit/auth.json'])).toBe(auth);
        expect(materialized.secretValues).toContain(key);
      } finally {
        for (const log of logs) log.mockRestore();
        await kit.dispose();
      }
    },
  );

  it.each([true, false, 'tool-unavailable'] as const)('settles only a vendor-verified login (%s), keeping auth in existing custody', async authenticated => {
    const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    try {
      const runtime = kit.registration('connectedAccountDescriptors', 'coderabbit-account');
      expect(runtime, 'CodeRabbit connected-account runtime').toBeDefined();
      if (!runtime) throw new Error('Missing CodeRabbit account');
      const mode = runtime.authentication.modes['native-login'];
      if (mode?.kind !== 'manual') throw new Error('Expected vendor-run manual login');
      const values = new Map<string, string>();
      const credentials: ConnectedAccountCredentialStore = {
        async get(key) { return values.get(key) ?? null; },
        async set(key, value) { values.set(key, value); },
        async delete(key) { values.delete(key); },
      };
      // Only the native process boundary is substituted; files and serialization stay real.
      const opaqueAuth = '{"fixtureVendorToken":"synthetic-private-token"}\n';
      let acquisitionHome = '';
      const launches: { args?: readonly string[]; env?: Readonly<Record<string, string>> }[] = [];
      const context = {
        signal: new AbortController().signal, attemptCredentials: credentials, credentials,
        services: { exec: { async run(request: { args?: readonly string[]; env?: Readonly<Record<string, string>> }) {
          launches.push(request);
          acquisitionHome = request.env?.HOME ?? '';
          expect(acquisitionHome).toBeTruthy();
          expect(request.env?.CODERABBIT_API_KEY).toBe('');
          if (authenticated === 'tool-unavailable') return {
            termination: { observed: { kind: 'failed', diagnostic: { code: 'system_tool_unavailable', severity: 'error', message: 'Fixture tool is unavailable.' } }, requestedBy: { kind: 'none' } },
            stdout: new Uint8Array(), stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false,
          };
          if (request.args?.includes('login')) {
            await mkdir(join(acquisitionHome, '.coderabbit'), { recursive: true });
            await writeFile(join(acquisitionHome, '.coderabbit/auth.json'), opaqueAuth, { mode: 0o600 });
          }
          return { termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
            stdout: new TextEncoder().encode(JSON.stringify({ type: 'status', phase: 'auth', authenticated })),
            stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false };
        } } },
      } as unknown as ConnectedAccountAuthenticationContext & ConnectedAccountReadContext;
      const result = await mode.complete({ fields: { region: 'us' } }, context);
      expect(result.status).toBe(authenticated === true ? 'connected' : 'unavailable');
      expect(launches[0]?.args).toEqual(['auth', 'login', '--agent', '--region', 'us']);
      await expect(readFile(join(acquisitionHome, '.coderabbit/auth.json'))).rejects.toMatchObject({ code: 'ENOENT' });
      if (authenticated === 'tool-unavailable') expect(result).toMatchObject({ diagnostic: { code: 'system_tool_unavailable' } });
      if (authenticated !== true) { expect(values.size).toBe(0); return; }
      const material = await runtime.materialize({ kind: 'files', fileIds: ['.coderabbit/auth.json'] }, context);
      expect(material.kind).toBe('files');
      if (material.kind !== 'files') throw new Error('Missing native files');
      expect(new TextDecoder().decode(material.files['.coderabbit/auth.json'])).toBe(opaqueAuth);
      const refreshedAuth = new TextEncoder().encode('{"fixtureVendorToken":"refreshed-private-token"}\n');
      const reused = await runtime.materialize({ kind: 'files', fileIds: ['.coderabbit/auth.json'] }, context,
        { existingFiles: { '.coderabbit/auth.json': refreshedAuth } });
      // The delivered (refreshed) login text is named for the Session transcript, beside the stored one.
      expect(reused).toEqual({ kind: 'files', files: { '.coderabbit/auth.json': refreshedAuth },
        secretValues: [opaqueAuth, new TextDecoder().decode(refreshedAuth)] });
      await expect(runtime.materialize({ kind: 'environment', keys: ['CODERABBIT_API_KEY'] }, context)).rejects.toMatchObject({ code: 'plugin_connected_account_materialization_unsupported' });
      expect(result).not.toHaveProperty('providerIdentity');
    } finally { await kit.dispose(); }
  });
});
