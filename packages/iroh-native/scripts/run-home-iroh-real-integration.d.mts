type Command<Env = undefined> = Readonly<{ args: string[]; cwd: string }> & (Env extends undefined ? unknown : Readonly<{ env: Env }>);
type AddonEnv = Readonly<{ HAPPIER_TEST_IROH_NODE_ADDON_PATH: string }>;

export function createHomeIrohRealIntegrationPlan(options?: Readonly<{
  platform?: NodeJS.Platform;
  arch?: NodeJS.Architecture;
  packageDir?: string;
  serverDir?: string;
  cliDir?: string;
  testsDir?: string;
  repoRoot?: string;
}>): Readonly<{
  builds: Command[];
  workspacePreparation: Command;
  cliWorkspacePreparation: Command;
  tests: Readonly<Record<'server' | 'machine' | 'clientMachineDirect' | 'clientMachineRelay' | 'composed', Command<AddonEnv>>>;
}>;
