import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectFileInventory } from '../../../../../scripts/testing/migrations/lib/collectFileInventory.ts';
import type { InventoryFile } from '../../../../../scripts/testing/migrations/lib/migrationTypes.ts';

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
const SOURCE_FILE = /^(?!\.).*\.(?:tsx?|jsx?|[cm]js)$/;
const CHECKED_IN_PLUGIN_FIXTURE_DIST = 'apps/cli/src/plugins/testkit/fixtures/packed-external-voice-provider/dist';
const SDK_LOCAL_PROJECTIONS = /^packages\/plugin-sdk\/protocolFacade\.(?:inference-current\.ts|protocol-current\.d\.ts)$/;
const IGNORED_SOURCE_NAMES = [/\.test\./, /\.spec\./, /\.generated\./];
export type TerminalCleanupViolation = Readonly<{
  file: string;
  line: number;
  rule: 'legacy-string-path' | 'duplicate-owner' | 'plugin-transport-exposure';
  source: string;
}>;

function collectSourceFiles(paths: readonly string[]): InventoryFile[] {
  return collectFileInventory({
    rootDir: REPO_ROOT,
    searchRoots: paths,
    include: SOURCE_FILE,
    ignoreDirectory: (filePath) => {
      const name = basename(filePath);
      return name.startsWith('.') || name === 'node_modules' || name === '__tests__' || name === 'web-build'
        || (name === 'dist' && filePath !== CHECKED_IN_PLUGIN_FIXTURE_DIST);
    },
  })
    .filter(({ filePath }) => !SDK_LOCAL_PROJECTIONS.test(filePath)
      && !IGNORED_SOURCE_NAMES.some((pattern) => pattern.test(filePath)));
}

function scan(files: readonly InventoryFile[], rule: TerminalCleanupViolation['rule'], pattern: RegExp): TerminalCleanupViolation[] {
  return files.flatMap(({ filePath, content }) => {
    return content.split(/\r?\n/).flatMap((source, index) => {
      if (!pattern.test(source)) return [];
      return [{ file: filePath, line: index + 1, rule, source: source.trim() }];
    });
  });
}

export function validateTerminalCleanupSourceTree(): readonly TerminalCleanupViolation[] {
  const terminalSources = collectSourceFiles(TERMINAL_FENCE_PATHS);
  return [
    ...scan(terminalSources, 'legacy-string-path', /\b(?:DaemonTerminalStreamEventData(?:Schema)?|DAEMON_TERMINAL_STREAM_READ)\b|\bdaemon\.terminal\.stream\.read\b|onData\(listener:\s*\(data:\s*string\)|write\(data:\s*string\)|legacy.*data:\s*string/i),
    ...scan(terminalSources, 'duplicate-owner', /terminalPty/),
    ...scan(collectSourceFiles(PLUGIN_FENCE_PATHS), 'plugin-transport-exposure', /\bctx\.terminal\b|terminal[._-]?byte[._-]?stream|\bTerminalStreamFrame\b/),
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
