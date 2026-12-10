import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../..');

function resolveLocal(fromFile: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null;
  const raw = path.resolve(path.dirname(fromFile), spec);
  const candidates = [raw, `${raw}.ts`, `${raw}.mts`, path.join(raw, 'index.ts')];
  if (raw.endsWith('.js') || raw.endsWith('.mjs')) {
    const stem = raw.replace(/\.(m?)js$/, '');
    candidates.unshift(`${stem}.ts`, `${stem}.mts`);
  }
  for (const c of candidates) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
  }
  return null;
}

function getValueImports(file: string): string[] {
  const src = fs.readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  const specs: string[] = [];
  const reSingle = /^\s*(import|export)\s+(?!type\b)(?:[^;\n]*?\s+from\s+)?["']([^"']+)["']/gm;
  for (const m of src.matchAll(reSingle)) {
    const stmt = m[0];
    const brace = stmt.match(/\{([^}]*)\}/);
    if (brace && !stmt.includes('*') && !/^\s*import\s+[A-Za-z_$]/.test(stmt)) {
      const items = brace[1]!.split(',').map((s) => s.trim()).filter(Boolean);
      if (items.length > 0 && items.every((it) => it.startsWith('type '))) continue;
    }
    specs.push(m[2]!);
  }
  const reMulti = /^\s*(import|export)\s+(?!type\b)\{([\s\S]*?)\}\s*from\s*["']([^"']+)["']/gm;
  for (const m of src.matchAll(reMulti)) {
    const items = m[2]!.split(',').map((s) => s.trim()).filter(Boolean);
    if (items.length > 0 && items.every((it) => it.startsWith('type '))) continue;
    specs.push(m[3]!);
  }
  return [...new Set(specs)];
}

function walkCliCommonLocalGraph(entryRel: string): Set<string> {
  const visited = new Set<string>();
  const stack = [path.resolve(REPO_ROOT, entryRel)];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (visited.has(cur)) continue;
    visited.add(cur);
    for (const sp of getValueImports(cur)) {
      const target = resolveLocal(cur, sp);
      if (target && !visited.has(target)) stack.push(target);
    }
  }
  return visited;
}

describe('W75 cli-common cold-import barrel isolation', () => {
  const entries = [
    'packages/cli-common/src/happierRuntime/installations/discoverHappierInstallations.ts',
    'packages/cli-common/src/happierRuntime/maintenance/cliUninstall.ts',
    'packages/cli-common/src/systemTasks/executors/cliUpdateFact.ts',
    'packages/cli-common/src/systemTasks/executors/happierJsonExecutor.ts',
    'packages/cli-common/src/systemTasks/kinds/remoteFirstPartyPayloadInstaller.ts',
  ];

  for (const entry of entries) {
    it(`${entry} does not transitively pull firstPartyRuntime/index.ts or relayRuntimeInstall.ts`, () => {
      const graph = walkCliCommonLocalGraph(entry);
      const rels = [...graph].map((p) => path.relative(REPO_ROOT, p));
      expect(rels).not.toContain('packages/cli-common/src/firstPartyRuntime/index.ts');
      expect(rels).not.toContain('packages/cli-common/src/firstPartyRuntime/relayRuntimeInstall.ts');
    });
  }
});
