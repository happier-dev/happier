/**
 * What each coding agent can do in Happier, for the table on /features/agents. The bundled agent manifests own these facts; this
 * writes the few the table shows to src/r11/generated/agent-capabilities.json. scripts/landed/generated.mjs runs it after every
 * change of a manifest, so nobody keeps the table by hand.
 *
 *   node apps/website/scripts/generate-agent-capabilities.mjs [--check]
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { writeChangedFileSync } from './writeChangedFile.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const manifests = resolve(here, '../../cli/assets/bundled-plugin-manifests');
const output = resolve(here, '../src/r11/generated/agent-capabilities.json');

/** The table's columns, read from one agent contribution of a manifest. */
export function capabilitiesOf(agent) {
  const sessions = agent.capabilities?.sessions ?? {};
  return {
    fork: sessions.open?.includes('fork') === true,
    steer: sessions.delivery?.includes('steer') === true,
    plan: /"planModeId":/.test(JSON.stringify(agent)),
    back: sessions.conversationRollback === true,
    compact: sessions.compaction?.manual === true,
    todo: (sessions.workStateSources ?? []).some(({ itemKinds }) => itemKinds.includes('todo')),
    cloud: agent.runtime?.cloud === true,
  };
}

export function readAgentCapabilities() {
  const agents = readdirSync(manifests).filter((file) => file.endsWith('.json'))
    .flatMap((file) => JSON.parse(readFileSync(resolve(manifests, file), 'utf8'))[1]?.manifest?.contributes?.agents ?? [])
    .filter(({ primary }) => primary === 'sessions');
  return Object.fromEntries(agents.map((agent) => [agent.id, capabilitiesOf(agent)]).sort(([a], [b]) => (a < b ? -1 : 1)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const text = `${JSON.stringify(readAgentCapabilities(), null, 2)}\n`;
  if (process.argv.includes('--check')) {
    let current = ''; try { current = readFileSync(output, 'utf8'); } catch { /* not written yet */ }
    if (current !== text) { console.error('apps/website/src/r11/generated/agent-capabilities.json is out of date'); process.exitCode = 1; }
  } else writeChangedFileSync(output, text);
}
