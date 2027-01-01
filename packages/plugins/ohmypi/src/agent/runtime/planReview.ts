import { createReadStream } from 'node:fs';
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { createInterface } from 'node:readline';
import { isNativeError } from 'node:util/types';

import { isRecord } from '@happier-dev/plugin-sdk';
import type { AgentAcpRuntimeDefinition } from '@happier-dev/plugin-sdk/agents/runtime';
import { isCanonicalAbsolutePathInsideRoot } from '@happier-dev/plugin-sdk/fs';

import { resolveOhMyPiSessionFile } from '../surfaces/sessions/external/files.js';
import { projectOhMyPiExternalSessionSource } from '../surfaces/sessions/external/source.js';

type ProjectPlan = NonNullable<NonNullable<AgentAcpRuntimeDefinition['permissions']>['projectElicitationPlanReview']>;
const startValue = 'Approve and execute';
const reviseValue = 'Refine plan';
const previewLineCount = 12;

function isMissing(error: unknown): boolean {
  return isNativeError(error) && 'code' in error && error.code === 'ENOENT';
}

async function readRetainedPlan(filePath: string): Promise<string | undefined> {
  const input = createReadStream(filePath);
  const lines = createInterface({ input, crlfDelay: Infinity });
  let retained: string | undefined;
  try {
    for await (const line of lines) {
      let entry: unknown;
      try { entry = JSON.parse(line); } catch { continue; }
      if (!isRecord(entry) || entry.type !== 'mode_change') continue;
      retained = entry.mode === 'plan' && isRecord(entry.data) && typeof entry.data.planFilePath === 'string'
        ? entry.data.planFilePath : undefined;
    }
  } finally {
    lines.close();
    input.destroy();
  }
  return retained;
}

async function readMatchingPlan(
  session: NonNullable<Parameters<ProjectPlan>[0]['session']>,
  prefix: string,
): Promise<string | undefined> {
  const source = projectOhMyPiExternalSessionSource(session.source);
  if (!source?.agentDir) return;
  const locator = { source, remoteSessionId: session.providerSessionId };
  const found = await resolveOhMyPiSessionFile(locator);
  if (!found.ok) return;
  const verified = await resolveOhMyPiSessionFile({ ...locator, sessionFilePath: found.filePath });
  if (!verified.ok) return;

  // OMP's persistent local:// root is a sibling of the Session journal. On Windows OMP 19.8.15 keeps a root of
  // 180 characters or more in the temp directory instead (its internal-urls/local-root.ts).
  const beside = join(verified.filePath.slice(0, -'.jsonl'.length), 'local');
  const local = process.platform === 'win32' && beside.length >= 180
    ? join(tmpdir(), 'omp-local', session.providerSessionId.replace(/[^a-zA-Z0-9_.-]/g, '_')) : beside;
  if (!(await lstat(local)).isDirectory()) return;
  const root = await realpath(local);

  // The slug lookup can follow a symlink even though OMP's listing omits links.
  const entries = await readdir(root, { withFileTypes: true });
  const plans = entries.filter(entry => (entry.isFile() || entry.isSymbolicLink()) && /plan\.md$/i.test(entry.name));
  // OMP resolves URLs. A spelling that needs URL decoding or another root cannot prove a unique match.
  if (plans.some(entry => !/^[a-z0-9._-]+$/i.test(entry.name))) return;
  const retained = await readRetainedPlan(verified.filePath);
  const localPath = retained && /^local:\/{1,2}([a-z0-9._-]+(?:\/[a-z0-9._-]+)*)$/i.exec(retained)?.[1];
  if (!localPath) return;
  const candidates = [...plans.map(entry => join(root, entry.name)), resolve(root, localPath)];

  let match: string | undefined;
  for (const candidate of candidates) {
    try {
      const file = await realpath(candidate);
      if (!isCanonicalAbsolutePathInsideRoot(root, file) || !(await lstat(file)).isFile()) return;
      const text = await readFile(file, 'utf8');
      if (!text.startsWith(prefix + '\n')) continue;
      if (match !== undefined && match !== text) return;
      match = text;
    } catch (error) {
      if (!isMissing(error)) return;
    }
  }
  return match;
}

export const projectOhMyPiElicitationPlanReview: ProjectPlan = form => {
  const { message, requestedSchema } = form;
  if (!isRecord(requestedSchema) || requestedSchema.type !== 'object'
    || !isRecord(requestedSchema.properties) || Object.keys(requestedSchema.properties).length !== 1
    || !Array.isArray(requestedSchema.required) || requestedSchema.required.length !== 1
    || requestedSchema.required[0] !== 'value') return null;
  const fieldId = 'value';
  const field = requestedSchema.properties[fieldId];
  if (!isRecord(field) || field.type !== 'string' || !Array.isArray(field.enum)
    || field.enum.length !== 2 || !field.enum.includes(startValue) || !field.enum.includes(reviseValue)) return null;

  const bodyStart = message.indexOf('\n\n');
  if (bodyStart < 0 || !/^Approve plan "[A-Za-z0-9_-]+" and start implementation\?$/.test(message.slice(0, bodyStart))) {
    return null;
  }
  const plan = message.slice(bodyStart + 2);
  if (!plan.trim()) return null;

  const result = { plan, fieldId, startValue, reviseValue };
  const lines = plan.split('\n');
  if (lines.length !== previewLineCount + 1 || lines[previewLineCount] !== '…') return result;
  const incomplete = { ...result, incomplete: { fullPlanLocation: 'agent_session_plan_file' as const } };
  const session = form.session;
  if (!session) return incomplete;
  return readMatchingPlan(session, lines.slice(0, previewLineCount).join('\n')).then(
    text => text === undefined ? incomplete : { ...result, plan: text },
    () => incomplete,
  );
};
