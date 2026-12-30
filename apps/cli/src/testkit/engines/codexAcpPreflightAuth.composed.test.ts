import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';

import { probeAgentModelsBestEffort } from '@/capabilities/probes/agentModelsProbe';
import { projectAgentPreflightSessionControlsCatalogEntry } from '@/plugins/projection/registry/agentCatalogEntryHooks';
import { CODEX_PREFLIGHT_SESSION_CONTROLS } from '../../../../../packages/plugins/codex/src/agent/lifecycle/preflight/sessionControls';
import { withCodexAcpEngine } from './acp';

it('authenticates Codex ACP preflight with a key already in the launch environment', () =>
  withCodexAcpEngine(async engine => {
    const trace = join(engine.cwd, 'acp-preflight-methods.jsonl');
    const script = join(engine.cwd, 'auth-preflight.cjs');
    const key = 'OPENAI_API_KEY';
    const methodId = 'openai-api-key';
    const keyValue = 'fixture-codex-preflight-key';
    await writeFile(script, `
      const fs = require('node:fs');
      let authenticated = false;
      require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
        const { id, method, params } = JSON.parse(line);
        if (id === undefined) return;
        fs.appendFileSync(${JSON.stringify(trace)}, JSON.stringify(method) + '\\n');
        let result;
        if (method === 'initialize') result = { protocolVersion: 1, agentCapabilities: {}, authMethods: [
          { id: 'openai-api-key', name: 'OpenAI API key' }, { id: 'codex-api-key', name: 'Codex API key' },
        ] };
        else if (method === 'authenticate' && params.methodId === ${JSON.stringify(methodId)}
          && process.env[${JSON.stringify(key)}] === ${JSON.stringify(keyValue)}) {
          authenticated = true;
          result = {};
        } else if (method === 'session/new' && authenticated) {
          result = { sessionId: 'fixture-native', configOptions: [{ id: 'model', name: 'Model', category: 'model',
            type: 'select', currentValue: 'key-model', options: [{ value: 'key-model', name: 'Key model' }] }] };
        }
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...(result
          ? { result } : { error: { code: -32000, message: 'Authentication required' } }) }) + '\\n');
      });
    `);
    const environment = { OPENAI_API_KEY: '', CODEX_API_KEY: '', ...engine.env };
    const catalogEntry = {
      id: 'codex' as const, cliSubcommand: 'codex', vendorResumeSupport: 'unsupported' as const,
      ...projectAgentPreflightSessionControlsCatalogEntry({
        agentId: 'codex', preflightSessionControls: CODEX_PREFLIGHT_SESSION_CONTROLS, systemTools: [],
        managedExecutableRefs: [{ kind: 'managedDependency', id: 'codex-acp' }],
        resolveReadyManagedExecutable: async () => ({ command: process.execPath, args: [script] }),
        retirementSignal: new AbortController().signal, isCurrent: () => true,
      }),
    };
    const result = await probeAgentModelsBestEffort({
      agentId: 'codex', cwd: engine.cwd, catalogEntry, bypassCache: true,
      accountSettings: { codexBackendMode: 'acp' },
      env: environment,
      materializedEnv: { [key]: keyValue },
    });
    const methods = (await readFile(trace, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    expect(methods.slice(0, 3)).toEqual(['initialize', 'authenticate', 'session/new']);
    expect(result).toMatchObject({ source: 'dynamic', availableModels: expect.arrayContaining([expect.objectContaining({ id: 'key-model', name: 'Key model' })]) });
  }));
