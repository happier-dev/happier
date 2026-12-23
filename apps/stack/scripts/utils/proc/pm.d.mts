export type WorkspaceBuildResult = {
  ok: boolean;
  built: string[];
  skipped: string[];
};

type DependencyAdmissionOptions = {
  quiet?: boolean;
  env?: NodeJS.ProcessEnv;
  refreshExisting?: boolean;
  prepareComponentOutputs?: boolean;
  onDependenciesReady?: ((ready: { env: NodeJS.ProcessEnv }) => void | Promise<void>) | null;
  signal?: AbortSignal;
};

type PrepareDependencies = (dir: string, label: string, options?: DependencyAdmissionOptions) => Promise<unknown>;

export function createCommandDependencyAdmission(options?: {
  ensureDepsInstalledImpl?: PrepareDependencies;
  ensureComponentPrerequisitesImpl?: PrepareDependencies;
}): (dir: string, label: string, options?: DependencyAdmissionOptions) => Promise<{
  admitted: boolean;
  installRoot: string;
}>;

export function ensureWorkspacePackagesBuiltByName(
  monorepoPath: string,
  packageNames: string[],
  options?: {
    quiet?: boolean;
    env?: NodeJS.ProcessEnv;
    force?: boolean;
    publicationMode?: 'live' | 'artifact';
  },
): Promise<WorkspaceBuildResult>;

export function ensureWorkspacePackagesBuiltForComponent(
  componentDir: string,
  options?: {
    quiet?: boolean;
    env?: NodeJS.ProcessEnv;
    publicationMode?: 'live' | 'artifact';
  },
): Promise<WorkspaceBuildResult>;

export function isCliDistBuildLockActive(
  lockPath: string,
  options?: {
    staleAfterMs?: number;
    nowMs?: number;
  },
): boolean;

export function isCliDistFreshForInputs(
  distEntrypoint: string,
  inputFreshness: import('./cli_runtime_inputs.mjs').HappyCliRuntimeInputFreshness | null,
): Promise<boolean>;
