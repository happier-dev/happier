import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..');
const TERMINAL_FENCE_PATHS = [
  'apps/cli/src/daemon', 'apps/cli/src/api/machine/rpcHandlers.terminal.ts',
  'apps/ui/sources/hooks/machine/useMachineTerminalSession.ts',
  'apps/ui/sources/components/sessions/terminal', 'apps/ui/sources/components/terminal',
  'apps/ui/sources/sync/ops/machineTerminal.ts', 'apps/ui/sources/sync/domains/terminal/stream',
  'packages/protocol/src/index.ts', 'packages/protocol/src/rpc/methods.ts',
  'packages/protocol/src/daemon/terminal.ts', 'packages/protocol/src/terminal',
] as const;
const PLUGIN_FENCE_PATHS = [
  'apps/cli/src/plugins', 'apps/ui/sources/agents', 'packages/plugin-sdk',
  'packages/plugins', 'packages/protocol/src/plugins',
] as const;
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);
const IGNORED_SOURCE_NAMES = [/\.test\./, /\.spec\./, /\.generated\./];
export type TerminalCleanupViolation = Readonly<{
  file: string;
  line: number;
  rule: 'legacy-string-path' | 'duplicate-owner' | 'plugin-transport-exposure';
  source: string;
}>;

function collectSourceFiles(paths: readonly string[]): string[] {
  // Validation workers receive a synced tree without `.git`; keep honouring .gitignore there so
  // ignored build output (dist, node_modules) never enters the scan.
  const output = execFileSync('rg', ['--files', '--no-require-git', ...paths], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  return output.split(/\r?\n/).filter((file) => file
    && SOURCE_EXTENSIONS.has(extname(file))
    && !file.includes('/__tests__/')
    && !IGNORED_SOURCE_NAMES.some((pattern) => pattern.test(file)));
}

function scan(paths: readonly string[], rule: TerminalCleanupViolation['rule'], pattern: RegExp): TerminalCleanupViolation[] {
  return collectSourceFiles(paths).flatMap((repoRelativeFile) => {
    const file = resolve(REPO_ROOT, repoRelativeFile);
    let contents: string;
    try { contents = readFileSync(file, 'utf8'); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    return contents.split(/\r?\n/).flatMap((source, index) => {
      if (!pattern.test(source)) return [];
      return [{ file: repoRelativeFile, line: index + 1, rule, source: source.trim() }];
    });
  });
}

export function validateTerminalCleanupSourceTree(): readonly TerminalCleanupViolation[] {
  return [
    ...scan(TERMINAL_FENCE_PATHS, 'legacy-string-path', /\b(?:DaemonTerminalStreamEventData(?:Schema)?|DAEMON_TERMINAL_STREAM_READ)\b|\bdaemon\.terminal\.stream\.read\b|onData\(listener:\s*\(data:\s*string\)|write\(data:\s*string\)|legacy.*data:\s*string/i),
    ...scan(TERMINAL_FENCE_PATHS, 'duplicate-owner', /terminalPty/),
    ...scan(PLUGIN_FENCE_PATHS, 'plugin-transport-exposure', /\bctx\.terminal\b|terminal[._-]?byte[._-]?stream|\bTerminalStreamFrame\b/),
  ];
}

export function assertTerminalCleanupSourceTree(): void {
  const violations = validateTerminalCleanupSourceTree();
  if (!violations.length) return;
  throw new Error(`Terminal cleanup fence failed:\n${violations.map((item) => `${item.file}:${item.line} [${item.rule}] ${item.source}`).join('\n')}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assertTerminalCleanupSourceTree();
}
