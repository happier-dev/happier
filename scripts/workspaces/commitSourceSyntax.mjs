import { execFileSync } from 'node:child_process';
import { extname } from 'node:path';

const LOADERS = { '.ts': 'ts', '.mts': 'ts', '.cts': 'ts', '.tsx': 'tsx', '.js': 'js', '.mjs': 'js', '.cjs': 'js', '.jsx': 'jsx' };

function duplicateImportBindings(ts, path, source) {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest);
  const seen = new Set();
  const findings = [];
  for (const statement of file.statements) {
    const names = [];
    if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause;
      if (!clause || clause.isTypeOnly) continue;
      if (clause.name) names.push(clause.name);
      const bindings = clause.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) names.push(bindings.name);
      else if (bindings) names.push(...bindings.elements.filter(binding => !binding.isTypeOnly).map(binding => binding.name));
    } else if (ts.isImportEqualsDeclaration(statement) && !statement.isTypeOnly) {
      names.push(statement.name);
    }
    for (const name of names) {
      if (seen.has(name.text)) {
        const { line, character } = file.getLineAndCharacterOfPosition(name.getStart(file));
        findings.push(`${path}:${line + 1}:${character}: Duplicate import binding: ${name.text}`);
      }
      seen.add(name.text);
    }
  }
  return findings;
}

/**
 * Parses every source file a commit packet adds or changes, from the packet's Git objects (never the
 * moving working tree). Both HEAD writers refuse on findings: the commit wrapper's gate
 * (scripts/workspaces/commitGate.mjs) and scripts/git/commitFromPrivateIndex.mjs
 * (P03 GATE-PARITY 2026-11-18: 5346aa3091c landed an unparsable spec through the helper).
 *
 * Returns `{ findings, parsed }`, one `<path>:<line>:<column>: <message>` finding per parser error.
 * Throws when the check cannot judge (esbuild missing, service crash, unreadable objects); callers
 * report that as unavailable, never as a refusal.
 */
export function readTreeSourcesBatch(repo, tree, paths) {
  if (paths.some((path) => path.includes('\n'))) {
    return paths.map((path) => execFileSync('git', ['show', `${tree}:${path}`], { cwd: repo, encoding: 'utf8', maxBuffer: Infinity }));
  }
  const input = Buffer.from(`${paths.map((path) => `${tree}:${path}`).join('\n')}\n`, 'utf8');
  const bytes = execFileSync('git', ['cat-file', '--batch'], { cwd: repo, input, maxBuffer: Infinity });
  const sources = new Array(paths.length);
  let offset = 0;
  for (let i = 0; i < paths.length; i += 1) {
    const end = bytes.indexOf(0x0a, offset);
    if (end < 0) throw new Error(`git cat-file --batch truncated before ${paths[i]}`);
    const header = bytes.subarray(offset, end).toString('utf8');
    const parts = header.split(' ');
    if (parts.length < 3 || parts[1] !== 'blob') {
      throw new Error(`unreadable Git blob for ${tree}:${paths[i]} (${header})`);
    }
    const size = Number(parts[2]);
    const bodyStart = end + 1;
    const bodyEnd = bodyStart + size;
    sources[i] = bytes.subarray(bodyStart, bodyEnd).toString('utf8');
    offset = bodyEnd + 1;
  }
  return sources;
}

export async function commitSourceSyntax({ repo, base, tree }) {
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', maxBuffer: Infinity });
  // Loaded here: a missing esbuild (in-place dependency refresh) is unavailable, never a refusal.
  const paths = git('diff', '--no-renames', '--diff-filter=ACMRT', '--name-only', '-z', base, tree)
    // Declaration files hold ambient declarations esbuild cannot transform; the typecheck owns them.
    .split('\0').filter((path) => Object.hasOwn(LOADERS, extname(path)) && !/\.d\.[cm]?ts$/.test(path));
  if (!paths.length) return { findings: [], parsed: 0 };
  const sources = readTreeSourcesBatch(repo, tree, paths);
  const hasTypeScript = paths.some((path) => {
    const loader = LOADERS[extname(path)];
    return loader === 'ts' || loader === 'tsx';
  });
  const [{ transform }, tsModule] = await Promise.all([
    import('esbuild'),
    hasTypeScript ? import('typescript') : Promise.resolve(null),
  ]);
  const ts = tsModule?.default ?? null;
  const perFileFindings = await Promise.all(paths.map(async (path, index) => {
    const loader = LOADERS[extname(path)];
    const source = sources[index];
    try {
      await transform(source, { sourcefile: path, loader,
        tsconfigRaw: { compilerOptions: { experimentalDecorators: true } } });
    } catch (error) {
      // esbuild's structured parser errors are findings; anything else means the check could not judge.
      if (!error.errors?.length) throw error;
      return error.errors.map((detail) => `${path}:${detail.location?.line ?? 0}:${detail.location?.column ?? 0}: ${detail.text}`);
    }
    if (loader === 'ts' || loader === 'tsx') {
      // esbuild's TypeScript transform can elide a duplicate runtime import.
      return duplicateImportBindings(ts, path, source);
    }
    return [];
  }));
  return { findings: perFileFindings.flat(), parsed: paths.length };
}
