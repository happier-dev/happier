import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { AGENTS } from '../data/agents';
import { AGENT_ROSTER, REVIEW_ENGINES, agentHref } from './agentRoster';
import { MARKS } from './engines/marks-r11.js';

/**
 * The roster is a transcription of the bundled Agent manifests; this reads them back so a newly bundled,
 * removed or renamed Agent fails here instead of quietly missing from the menu and /agents.
 */
const MANIFEST_DIR = path.resolve(
  __dirname,
  '../../../cli/assets/bundled-plugin-manifests',
);

type LocalizedText = string | { fallback?: string };
type ManifestAgent = {
  id: string;
  primary?: string;
  title?: LocalizedText;
  description?: LocalizedText;
  cli?: { displayName?: string };
};

const text = (value: LocalizedText | undefined): string =>
  typeof value === 'string' ? value : (value?.fallback ?? '');

function readBundledAgents(): ManifestAgent[] {
  return readdirSync(MANIFEST_DIR)
    .filter((file) => file.endsWith('.json'))
    .flatMap((file) => {
      const record = JSON.parse(
        readFileSync(path.join(MANIFEST_DIR, file), 'utf8'),
      ) as unknown[];
      const manifest = (
        record[1] as
          | { manifest?: { contributes?: { agents?: ManifestAgent[] } } }
          | undefined
      )?.manifest;
      return manifest?.contributes?.agents ?? [];
    });
}

/** The names a manifest gives an Agent, with the vendor prefix and the CLI/Agent suffix each optional. */
function officialNames(agent: ManifestAgent): Set<string> {
  const names = new Set<string>();
  for (const raw of [text(agent.title), agent.cli?.displayName ?? '']) {
    if (!raw) continue;
    for (const unprefixed of [raw, raw.replace(/^(Google|OpenAI) /, '')]) {
      names.add(unprefixed);
      names.add(unprefixed.replace(/ (CLI|Agent)$/, ''));
    }
  }
  return names;
}

describe('the Agent roster matches the bundled Agent manifests', () => {
  const bundled = readBundledAgents();
  const coding = bundled.filter((agent) => agent.primary === 'sessions' && agent.id !== 'gemini');
  const review = bundled.filter((agent) => agent.primary === 'executionRuns');

  it('lists the bundled coding Agents once, with Antigravity representing Google', () => {
    expect(coding.length).toBeGreaterThan(0);
    expect(AGENT_ROSTER.map((agent) => agent.id).sort()).toEqual(
      coding.map((agent) => agent.id).sort(),
    );
  });

  it('lists every bundled review engine', () => {
    expect(REVIEW_ENGINES.map((agent) => agent.id).sort()).toEqual(
      review.map((agent) => agent.id).sort(),
    );
  });

  it('uses a name the manifest gives each Agent', () => {
    for (const agent of [...AGENT_ROSTER, ...REVIEW_ENGINES]) {
      const declared = bundled.find((entry) => entry.id === agent.id)!;
      expect(
        officialNames(declared),
        `${agent.id} is called ${agent.name}`,
      ).toContain(agent.name);
    }
  });

  it('marks an Agent experimental exactly where its manifest does', () => {
    for (const agent of AGENT_ROSTER) {
      const declared = bundled.find((entry) => entry.id === agent.id)!;
      expect(Boolean(agent.experimental), agent.id).toBe(
        /\(experimental\)/i.test(text(declared.description)),
      );
    }
  });
});

describe('every roster Agent is reachable and drawn', () => {
  it('links a detail page only where one exists, and a directory card otherwise', () => {
    const pages = new Map(AGENTS.map((agent) => [agent.slug, agent.id]));
    for (const agent of AGENT_ROSTER) {
      if (agent.page) expect(pages.get(agent.page), agent.id).toBe(agent.id);
      else expect(agent.card, `${agent.id} needs a /agents card`).toBeDefined();
    }
    expect(AGENT_ROSTER.filter((agent) => agent.page)).toHaveLength(
      AGENTS.length,
    );
    expect(agentHref({ id: 'muse' })).toBe('/agents#agent-muse');
  });

  it('has a dotted mark for every Agent', () => {
    for (const agent of [...AGENT_ROSTER, ...REVIEW_ENGINES])
      expect(MARKS, agent.id).toHaveProperty(agent.mark);
  });
});
