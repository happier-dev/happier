import type { CommandSuiteEntry } from './runCommandSuite.ts';

export type SharedPackageTestMode = 'local' | 'ci';

export interface SharedPackageTestCommand extends CommandSuiteEntry {
  /** The command remains mandatory in CI, whose workflow provisions its external prerequisite. */
  requiresCiProvisioning?: true;
}

/**
 * Canonical command inventory for package-level tests that do not own a dedicated CI job.
 * The executor, test-wiring classifier, and workflow parity checks all consume this list.
 */
export const SHARED_PACKAGE_TEST_COMMANDS = [
  { id: 'privacy-kit:test', args: ['--filter', 'privacy-kit', '--silent', 'run', 'test'] },
  {
    id: 'privacy-kit:bun',
    args: ['--filter', 'privacy-kit', '--silent', 'run', 'test:runtime:bun'],
    requiresCiProvisioning: true,
  },
  { id: 'protocol', args: ['--filter', '@happier-dev/protocol', '--silent', 'run', 'test'] },
  { id: 'peer-mediation', args: ['--filter', '@happier-dev/peer-mediation', '--silent', 'run', 'test'] },
  { id: 'peer-transport', args: ['--filter', '@happier-dev/peer-transport', '--silent', 'run', 'test'] },
  { id: 'transfers', args: ['--filter', '@happier-dev/transfers', '--silent', 'run', 'test'] },
  { id: 'model-packs', args: ['--filter', '@happier-dev/model-packs', '--silent', 'run', 'test'] },
  { id: 'terminal-native', args: ['--filter', '@happier-dev/terminal-native', '--silent', 'run', 'test'] },
  { id: 'sherpa-native', args: ['--filter', '@happier-dev/sherpa-native', '--silent', 'run', 'test'] },
  { id: 'agents', args: ['--filter', '@happier-dev/agents', '--silent', 'run', 'test'] },
  { id: 'cli-common', args: ['--filter', '@happier-dev/cli-common', '--silent', 'run', 'test'] },
  { id: 'release-runtime', args: ['--filter', '@happier-dev/release-runtime', '--silent', 'run', 'test'] },
  { id: 'analytics', args: ['--filter', '@happier-dev/analytics', '--silent', 'run', 'test'] },
  { id: 'brand', args: ['--filter', '@happier-dev/brand', '--silent', 'run', 'test'] },
  { id: 'database-protocol', args: ['--filter', '@happier-dev/database-protocol', '--silent', 'run', 'test'] },
  {
    id: 'databases',
    args: ['--filter', '@happier-dev/databases', '--silent', 'run', 'test'],
    requiresCiProvisioning: true,
  },
  { id: 'deployment-protocol', args: ['--filter', '@happier-dev/deployment-protocol', '--silent', 'run', 'test'] },
  { id: 'deployments', args: ['--filter', '@happier-dev/deployments', '--silent', 'run', 'test'] },
  { id: 'forge-ci', args: ['--filter', '@happier-dev/forge-ci', '--silent', 'run', 'test'] },
  { id: 'sync-client', args: ['--filter', '@happier-dev/sync-client', '--silent', 'run', 'test'] },
  { id: 'voice-realtime-bridge', args: ['--filter', '@happier-dev/voice-realtime-bridge', '--silent', 'run', 'test'] },
  { id: 'voice-visual', args: ['--filter', '@happier-dev/voice-visual', '--silent', 'run', 'test'] },
  { id: 'support', args: ['--filter', '@happier-dev/support', '--silent', 'run', 'test'] },
  { id: 'connection-supervisor', args: ['--filter', '@happier-dev/connection-supervisor', '--silent', 'run', 'test'] },
  { id: 'session-core', args: ['--filter', '@happier-dev/session-core', '--silent', 'run', 'test'] },
  { id: 'bootstrap', args: ['--filter', '@happier-dev/bootstrap', '--silent', 'run', 'test:unit:local'] },
  { id: 'bootstrap:scripts', args: ['--filter', '@happier-dev/bootstrap', '--silent', 'run', 'test:scripts:local'] },
  { id: 'channels-protocol:build', args: ['--filter', '@happier-dev/channels-protocol', '--silent', 'run', 'build'] },
  { id: 'channels-protocol:test', args: ['--filter', '@happier-dev/channels-protocol', '--silent', 'run', 'test'] },
  { id: 'email-transports-protocol:build', args: ['--filter', '@happier-dev/email-transports-protocol', '--silent', 'run', 'build'] },
  { id: 'email-transports-protocol:test', args: ['--filter', '@happier-dev/email-transports-protocol', '--silent', 'run', 'test'] },
  { id: 'triage-protocol', args: ['--filter', '@happier-dev/triage-protocol', '--silent', 'run', 'test'] },
  { id: 'triage-sources', args: ['--filter', '@happier-dev/triage-sources', '--silent', 'run', 'test'] },
  { id: 'ssh-native', args: ['--filter', '@happier-dev/ssh-native', '--silent', 'run', 'test'] },
  { id: 'audio-stream-native', args: ['--filter', '@happier-dev/audio-stream-native', '--silent', 'run', 'test'] },
  { id: 'desktop', args: ['--filter', '@happier-dev/desktop', '--silent', 'run', 'test'] },
  { id: 'desktop-native', args: ['--filter', '@happier-dev/desktop-native', '--silent', 'run', 'test'] },
  { id: 'iroh-native', args: ['--filter', '@happier-dev/iroh-native', '--silent', 'run', 'test'] },
  { id: 'docs:test', args: ['--filter', 'docs', '--silent', 'run', 'test'] },
  { id: 'docs:content', args: ['--filter', 'docs', '--silent', 'run', 'check:content'] },
  {
    id: 'website',
    args: ['--filter', '@happier-dev/website', '--silent', 'run', 'test'],
    requiresCiProvisioning: true,
  },
  { id: 'test-harness', args: ['--filter', '@happier-dev/tests', '--silent', 'run', 'test:scripts:self'] },
  {
    id: 'test-harness:live-fixtures',
    args: ['--filter', '@happier-dev/tests', '--silent', 'run', 'test:testkit:self'],
    requiresCiProvisioning: true,
  },
  { id: 'relay-server', args: ['--dir', 'packages/relay-server', '--silent', 'run', 'test'] },
  {
    id: 'plugin-ui:browser',
    requiresCiProvisioning: true,
    // Paging loses its reading anchor and ordered Collection loses focus after a host DOM move.
    args: ['exec', 'node', '--test', '--test-concurrency=1', 'packages/plugin-ui/scripts/!(collectionPaging|orderedCollection).browser.test.mjs'],
  },
  {
    id: 'repository-tooling',
    args: [
      'exec', 'node', '--test', '--test-concurrency=2',
      'scripts/pipeline/checks/lib/**/*.test.mjs',
      'scripts/pipeline/release/{lib,publishing,release-notes}/**/*.test.mjs',
      'scripts/landed/*.test.mjs', 'scripts/codemods/*.test.mjs',
      '.claude/hooks/*.test.mjs', '.codex/hooks/*.test.mjs',
    ],
  },
  {
    id: 'test-tooling',
    // These scripts check Node's own module resolution and require the unmodified loader.
    args: [
      'exec', 'node', '--experimental-strip-types', '--test', '--test-concurrency=1',
      'scripts/testing/!(uiActionParity|vitestWorkspacePackageResolution).test.ts',
      'scripts/testing/lib/!(ui*).test.ts',
    ],
  },
  {
    id: 'test-tooling:source',
    // The full UI parity and compiler partition tests need the broader UI validation lane.
    // The library Action parity suite already imports the keyboard reachability suite.
    args: [
      'exec', 'node', '--conditions=happier-source', '--import', './packages/cli-common/registerSourceRuntime.mjs',
      '--test', '--test-concurrency=1',
      'scripts/testing/!(vitestWorkers).test.mjs',
      'scripts/testing/vitestWorkspacePackageResolution.test.ts',
      'scripts/testing/lib/uiActionParity*.test.ts',
      'scripts/testing/lib/compilerBaseline.test.mjs',
      'scripts/testing/migrations/**/*.test.ts',
      'scripts/testing/process/*.test.mjs',
    ],
  },
  {
    id: 'repository-migrations',
    // The provider inventory still refers to retired managed-account declarations.
    args: [
      'exec', 'node', '--conditions=happier-source', '--import', './packages/cli-common/registerSourceRuntime.mjs', '--test',
      'scripts/migrations/*.test.ts',
      'scripts/migrations/extensions/!(bootstrapExtensionPackage|bundledProviderVerification|syncCliBundledExtensionPackaging).test.ts',
    ],
  },
] as const satisfies readonly SharedPackageTestCommand[];

export function selectSharedPackageTestCommands(
  mode: SharedPackageTestMode,
): readonly SharedPackageTestCommand[] {
  if (mode === 'ci') return SHARED_PACKAGE_TEST_COMMANDS;
  return SHARED_PACKAGE_TEST_COMMANDS.filter((command) => !('requiresCiProvisioning' in command));
}
