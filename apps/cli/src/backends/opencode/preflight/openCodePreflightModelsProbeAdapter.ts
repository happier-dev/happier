import type { PreflightSessionControlsProbeAdapter } from '@/capabilities/probes/preflightSessionControlsProbeAdapterTypes';
import { remainingCatalogProbeMs } from '@/capabilities/probes/catalogProbeLifecycle';
import { killProcessTree } from '@/agent/runtime/process/killProcessTree';
import {
  resolveOpenCodeCliLaunchSpec,
  type OpenCodeCliLaunchSpec,
} from '@/backends/opencode/utils/resolveOpenCodeCliCommand';
import { prepareOpenCodeConnectedAuthAssets } from '@/backends/opencode/brokerPlugin';
import { resolveWindowsCommandInvocation } from '@happier-dev/cli-common/process';
import { spawn } from 'node:child_process';

import { asRecord, normalizeString } from '../server/openCodeParsing';
import { isOpenCodeModelSelectable, modelSupportsReasoningVariants, parseOpenCodeModelId } from '../server/openCodeModelParsing';
import { buildOpenCodeThinkingModelOptionsFromVariants } from '../modelOptions/openCodeThinkingModelOption';
import { readContextWindowTokensFromModelRecord } from '@/backends/modelCapabilities/contextWindowTokens';
import { withOpenCodePreflightServer } from './withOpenCodePreflightServer';

type OpenCodePreflightModelRecord = Readonly<{
  id?: string;
  providerID?: string;
  name?: string;
  family?: string;
  status?: string;
  capabilities?: unknown;
  variants?: unknown;
}>;

type OpenCodePreflightModelBlock = Readonly<{
  fullId: string;
  record: OpenCodePreflightModelRecord;
}>;

function tryParseJsonObject(text: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function extractJsonBlockFromLines(lines: string[], startIndex: number): { jsonText: string; endIndexInclusive: number } | null {
  let depth = 0;
  let started = false;
  let jsonText = '';

  for (let i = startIndex; i < lines.length; i++) {
    const line = lines[i] ?? '';
    jsonText += `${line}\n`;
    for (const ch of line) {
      if (ch === '{') {
        depth += 1;
        started = true;
      } else if (ch === '}') {
        depth -= 1;
      }
    }
    if (started && depth === 0) {
      return { jsonText, endIndexInclusive: i };
    }
  }

  return null;
}

function parseOpenCodeModelsVerboseOutput(outputRaw: string): OpenCodePreflightModelBlock[] | null {
  const output = typeof outputRaw === 'string' ? outputRaw : '';
  if (!output.trim()) return [];

  const lines = output.split('\n');
  const parsed: OpenCodePreflightModelBlock[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = String(lines[i] ?? '').trim();
    if (!line) continue;

    const fullId = line;
    let cursor = i + 1;
    while (cursor < lines.length) {
      const next = String(lines[cursor] ?? '').trim();
      if (next === '') {
        cursor += 1;
        continue;
      }
      break;
    }
    if (cursor >= lines.length || !String(lines[cursor] ?? '').trim().startsWith('{')) continue;

    const block = extractJsonBlockFromLines(lines, cursor);
    if (!block) return null;

    const record = tryParseJsonObject(block.jsonText);
    if (!record) return null;

    const parsedId = parseOpenCodeModelId(fullId);
    if (
      !parsedId
      || parsedId.providerID !== normalizeString(record.providerID)
      || parsedId.modelID !== normalizeString(record.id)
    ) return null;

    parsed.push({ fullId, record });
    i = block.endIndexInclusive;
  }

  return parsed.length > 0 ? parsed : null;
}

function buildOpenCodePreflightModels(
  blocks: readonly OpenCodePreflightModelBlock[],
): unknown[] {
  const models = blocks
    .map((block) => {
      const record = block.record;
      const fullId = block.fullId;
      const model = parseOpenCodeModelId(fullId);
      if (!model || !isOpenCodeModelSelectable({ ...model, modelRecord: record })) return null;
      const name = normalizeString(record.name) || fullId;
      const description = normalizeString(record.family) || normalizeString(record.providerID) || undefined;
      const supportsReasoning = modelSupportsReasoningVariants(record);
      const contextWindowTokens = readContextWindowTokensFromModelRecord(record);
      const modelOptions = supportsReasoning
        ? buildOpenCodeThinkingModelOptionsFromVariants(record.variants, null)
        : null;
      return {
        id: fullId,
        name,
        ...(description ? { description } : {}),
        ...(contextWindowTokens !== undefined ? { contextWindowTokens } : {}),
        ...(modelOptions ? { modelOptions } : {}),
      };
    })
    .filter((model): model is NonNullable<typeof model> => model !== null);

  return models;
}

async function probeOpenCodeV1Models(params: Readonly<{
  cwd: string;
  timeoutMs: number;
  signal?: AbortSignal;
  processEnv: NodeJS.ProcessEnv;
  launch: OpenCodeCliLaunchSpec;
}>): Promise<unknown[] | null> {
  params.signal?.throwIfAborted();
  const command = params.launch.command;
  const args = [...params.launch.args, 'models', '--verbose'];

  return await new Promise((resolve) => {
    let stdout = '';
    let settled = false;

    const finish = (result: unknown[] | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      params.signal?.removeEventListener('abort', stop);
      resolve(result);
    };

    const invocation = resolveWindowsCommandInvocation({
      command,
      args,
      resolveCommandOnPath: true,
    });

    const child = spawn(invocation.command, invocation.args, {
      cwd: params.cwd,
      env: { ...params.processEnv, CI: '1' },
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
      windowsVerbatimArguments: invocation.windowsVerbatimArguments,
    });

    const stop = () => {
      if (process.platform === 'win32') {
        void killProcessTree(child, { graceMs: 250 }).catch(() => undefined);
      } else {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
      }
      finish(null);
    };
    const timer = setTimeout(stop, params.timeoutMs);
    params.signal?.addEventListener('abort', stop, { once: true });

    child.on('error', () => finish(null));

    if (child.stdout) {
      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
      });
    }

    child.on('close', (code) => {
      if (typeof code !== 'number' || code !== 0) return finish(null);

      const blocks = parseOpenCodeModelsVerboseOutput(stdout);
      if (!blocks) return finish(null);
      finish(buildOpenCodePreflightModels(blocks));
    });
  });
}

export const openCodePreflightModelsProbeAdapter: PreflightSessionControlsProbeAdapter = {
  connectedServiceAuth: 'materialized-env',
  failureCacheStrategy: 'cooldown',
  probeModelsRaw: async (params) => {
    const deadlineAt = params.deadlineAt ?? Date.now() + params.timeoutMs;
    const processEnv = { ...(params.processEnv ?? process.env), CI: '1' };
    const probe = { ...params, deadlineAt, processEnv };
    try {
      remainingCatalogProbeMs(probe);
      const launch = resolveOpenCodeCliLaunchSpec(processEnv);
      if (launch.apiGeneration === 'auto') {
        // V1's verbose CLI catalog has different availability semantics from its /provider route.
        // V2 rejects --verbose and supplies its metadata through the native server.
        const prepared = await prepareOpenCodeConnectedAuthAssets({ env: processEnv, apiGeneration: 'auto' });
        const models = await probeOpenCodeV1Models({
          cwd: params.cwd,
          signal: params.signal,
          timeoutMs: remainingCatalogProbeMs(probe),
          processEnv: prepared.openCodeConfigContent === undefined
            ? processEnv
            : { ...processEnv, OPENCODE_CONFIG_CONTENT: prepared.openCodeConfigContent },
          launch,
        });
        if (models !== null) return models;
      }

      return await withOpenCodePreflightServer(probe, async (client) => {
        if (await client.getApiGeneration() !== 'v2') return null;
        const providers = await client.providersList();
        return buildOpenCodePreflightModels(providers.flatMap((provider) =>
          Object.entries(provider.models ?? {}).flatMap(([modelId, value]) => {
            const record = asRecord(value);
            return record ? [{ fullId: `${provider.id}/${modelId}`, record }] : [];
          })));
      });
    } catch {
      return null;
    }
  },
};
