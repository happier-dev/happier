import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { ACTION_SPEC_FAMILY_IDS } from './actionSpecFamilies.generated.js';
import {
  ACTION_SPEC_FAMILY_ASYNC_IDS,
  ACTION_SPEC_FAMILY_LOADERS,
  getActionSpecFamilyById,
} from './actionSpecFamiliesAsync.generated.js';
import { getActionSpec, SignedRootActionIdSchema } from './actionSpecs.js';
import { loadActionSpecAsync, loadSignedRootActionSpecAsync } from './actionSpecsAsync.js';
import { HUMAN_SECRET_API_EXCLUSION_ACTION_IDS, INTERNAL_ACTION_IDS } from './pluginActionSurface.js';

describe('Family-lazy async Action spec loader', () => {
  it('generates actionSpecFamiliesAsync.generated.ts with zero static value imports', () => {
    const generatedPath = fileURLToPath(new URL('./actionSpecFamiliesAsync.generated.ts', import.meta.url));
    const source = readFileSync(generatedPath, 'utf8');
    const staticValueImports = [...source.matchAll(/^[ \t]*import\s+(?!type\b)/gmu)];
    expect(staticValueImports).toEqual([]);
    expect(ACTION_SPEC_FAMILY_ASYNC_IDS).toEqual(ACTION_SPEC_FAMILY_IDS);
    expect(ACTION_SPEC_FAMILY_LOADERS).toHaveLength(ACTION_SPEC_FAMILY_IDS.length);
  });

  it('maps every family id to its exact family index and returns undefined for unknown ids', () => {
    for (let familyIndex = 0; familyIndex < ACTION_SPEC_FAMILY_IDS.length; familyIndex += 1) {
      for (const id of ACTION_SPEC_FAMILY_IDS[familyIndex]!) {
        expect(getActionSpecFamilyById(id)).toBe(familyIndex);
      }
    }
    expect(getActionSpecFamilyById('nonexistent.action.id')).toBeUndefined();
    expect(getActionSpecFamilyById('')).toBeUndefined();
  });

  it('loads the exact same ActionSpec as getActionSpec across every family and returns undefined for unknown ids', async () => {
    // Cover representative actions from every single family (including factory-generated families).
    for (const ids of ACTION_SPEC_FAMILY_IDS) {
      const sampleId = ids[0];
      if (!sampleId) continue;
      const loaded = await loadActionSpecAsync(sampleId);
      const sync = getActionSpec(sampleId as Parameters<typeof getActionSpec>[0]);
      expect(loaded, sampleId).toBe(sync);
    }

    // Explicitly verify multi-spec & factory-built families as well.
    for (const id of [
      'projects.compute.exec',
      'projects.script.run',
      'session.message.send',
      'action.spec.search',
      'plugins.dev.submit',
      'plugins.settings.list',
      'plugins.permissions.grants.list',
      'plugin.webhook.endpoint.read',
      'automation.event.admit',
      'automation.conversation.admit',
      'reviews.comments.create',
      'computer.targets.list',
    ] as const) {
      expect(await loadActionSpecAsync(id), id).toBe(getActionSpec(id));
    }

    expect(await loadActionSpecAsync('unknown.action.id')).toBeUndefined();
    expect(await loadActionSpecAsync('')).toBeUndefined();
  });

  it('loads only the target family in an isolated process without loading actionSpecs or unrelated families', () => {
    const asyncEntry = new URL('./actionSpecsAsync.ts', import.meta.url).href;
    const code = [
      'import { registerHooks } from "node:module";',
      'const loaded = [];',
      'registerHooks({ load(url, context, nextLoad) { loaded.push(url); return nextLoad(url, context); } });',
      `const { loadActionSpecAsync } = await import(${JSON.stringify(asyncEntry)});`,
      'const spec = await loadActionSpecAsync("projects.compute.exec");',
      'console.log(JSON.stringify({',
      '  id: spec?.id ?? null,',
      '  hasCli: Boolean(spec?.cli?.commands?.length),',
      '  loadedActionSpecs: loaded.some(u => u.endsWith("/actionSpecs.ts") || u.endsWith("/actionSpecs.js")),',
      '  loadedSyncFamilies: loaded.some(u => u.includes("actionSpecFamilies.generated.")),',
      '  loadedUnrelatedTeams: loaded.some(u => u.endsWith("/specs/teams.ts") || u.endsWith("/specs/teams.js")),',
      '  loadedUnrelatedScmGit: loaded.some(u => u.includes("scmGitActionSpecs")),',
      '  loadedTargetFamily: loaded.some(u => u.includes("projectActionFamily")),',
      '}));',
    ].join('\n');
    const output = execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code], {
      cwd: fileURLToPath(new URL('../../../../', import.meta.url)),
      encoding: 'utf8',
      maxBuffer: 16 << 20,
    });
    const report = JSON.parse(output.trim().split('\n').at(-1)!) as Record<string, unknown>;
    expect(report).toEqual({
      id: 'projects.compute.exec',
      hasCli: true,
      loadedActionSpecs: false,
      loadedSyncFamilies: false,
      loadedUnrelatedTeams: false,
      loadedUnrelatedScmGit: false,
      loadedTargetFamily: true,
    });
  }, 60_000);

  it('uses the same signed-root admission as the synchronous catalog', async () => {
    for (const id of ['session.list', 'unknown.action.id', ...INTERNAL_ACTION_IDS, ...HUMAN_SECRET_API_EXCLUSION_ACTION_IDS]) {
      const signedRootId = SignedRootActionIdSchema.safeParse(id);
      expect(await loadSignedRootActionSpecAsync(id), id).toBe(
        signedRootId.success ? getActionSpec(signedRootId.data) : undefined,
      );
    }
  });
});
