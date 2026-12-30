import { createHash } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { canonicalizePath, isCanonicalAbsolutePathInsideRoot, writeAtomicTextFile } from '@happier-dev/plugin-sdk/fs';
import type { MachineProvisionerNativeCauseV1 } from '@happier-dev/plugin-sdk/machine-provisioners';
import type { DevcontainerLaunch, DevcontainerReviewQuery } from './schemas.js';

type ConfigUnreadableCause = Extract<MachineProvisionerNativeCauseV1, { localCause: 'devcontainer_config_unreadable' }>;

export class DevcontainerConfigUnreadable extends Error {
  readonly code: ConfigUnreadableCause['localCause'] = 'devcontainer_config_unreadable';
  readonly nativeCause: ConfigUnreadableCause;

  constructor(location?: ConfigUnreadableCause['location']) {
    super(location ? `Couldn’t read devcontainer.json (${location.line}:${location.column}).` : 'Couldn’t read devcontainer.json.');
    this.nativeCause = { localCause: this.code, ...(location ? { location } : {}) };
  }
}

export class DevcontainerReviewRefusal extends Error {
  readonly code = 'invalid_request';

  constructor(status: string, readonly fieldPath?: 'workspaceFolder' | 'configPath') {
    super(status);
  }
}

async function parseDevcontainerConfiguration(source: string): Promise<Record<string, unknown>> {
  const { default: json5 } = await import('json5');
  let value: unknown;
  try { value = json5.parse<unknown>(source); }
  catch (error) {
    // JSON5's message can quote contents of the configuration. Send only coordinates.
    const line = error && typeof error === 'object' && 'lineNumber' in error ? error.lineNumber : undefined;
    const column = error && typeof error === 'object' && 'columnNumber' in error ? error.columnNumber : undefined;
    const location = typeof line === 'number' && Number.isSafeInteger(line) && line > 0
      && typeof column === 'number' && Number.isSafeInteger(column) && column > 0 ? { line, column } : undefined;
    throw new DevcontainerConfigUnreadable(location);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new DevcontainerConfigUnreadable();
  return value as Record<string, unknown>;
}

export async function readDevcontainerConfiguration(path: string) {
  let source: string;
  try { source = await readFile(path, 'utf8'); }
  catch { throw new DevcontainerConfigUnreadable(); }
  return { source, configuration: await parseDevcontainerConfiguration(source) };
}

/** Native override reads the generated content while keeping relative file
 * references at their authored .devcontainer origin (CLI 0.90.0 configContainer). */
export function devcontainerNativeFlags(launch: Pick<DevcontainerLaunch, 'workspaceFolder' | 'configPath' | 'configuration' | 'runtime'>): string[] {
  if (!launch.workspaceFolder || !launch.configPath) throw Object.assign(new Error('invalid_request'), { code: 'invalid_request' });
  return ['--workspace-folder', launch.workspaceFolder,
    '--config', launch.configuration?.kind === 'inline' ? join(dirname(launch.configPath), 'devcontainer.json') : launch.configPath,
    '--override-config', managedWorkspaceConfigurationPath(launch.configPath),
    ...(launch.runtime === 'podman' ? ['--docker-path', 'podman'] : [])];
}

function managedWorkspaceConfigurationPath(configPath: string): string {
  return `${configPath}.happier-workspace.json`;
}

/** Keep native relative references anchored at the authored file while placing
 * Project files on this Machine's own volume. Compose owns its service volumes. */
async function materializeManagedWorkspaceConfiguration(launch: Omit<DevcontainerLaunch, 'reviewedEffectDigest'>) {
  if (!launch.workspaceFolder || !launch.configPath) throw Object.assign(new Error('invalid_request'), { code: 'invalid_request' });
  const { configuration } = await readDevcontainerConfiguration(launch.configPath);
  const workspaceFolder = typeof configuration.workspaceFolder === 'string' ? configuration.workspaceFolder
    : '/workspaces/${localWorkspaceFolderBasename}';
  const effective = 'dockerComposeFile' in configuration ? configuration : { ...configuration, workspaceFolder,
    workspaceMount: `type=volume,source=\${localEnv:COMPOSE_PROJECT_NAME}-workspace,target=${workspaceFolder}` };
  await writeAtomicTextFile({ path: await containedDevcontainerPath(launch.workspaceFolder, managedWorkspaceConfigurationPath(launch.configPath)),
    contents: JSON.stringify(effective) });
  return launch;
}

export async function containedDevcontainerPath(root: string, candidate: string, fieldPath?: 'configPath'): Promise<string> {
  const path = await canonicalizePath(candidate);
  if (!isCanonicalAbsolutePathInsideRoot(root, path)) {
    throw new DevcontainerReviewRefusal('Configuration and build files must be inside the configuration folder.', fieldPath);
  }
  return path;
}

/** The saved source owns generated files; ordinary file launches retain their
 * existing file authority. Content names let distinct presets share a workspace. */
export async function materializeDevcontainerConfiguration(query: DevcontainerReviewQuery): Promise<Omit<DevcontainerLaunch, 'reviewedEffectDigest'>> {
  if (query.configuration?.kind === 'image') {
    return { ...(query.runtime ? { runtime: query.runtime } : {}),
      configuration: { kind: 'image' as const, image: query.configuration.image,
        ...(query.configuration.setupScript ? { setupScript: query.configuration.setupScript } : {}) } };
  }
  if (!query.workspaceFolder) throw Object.assign(new Error('invalid_request'), { code: 'invalid_request' });
  if (!isAbsolute(query.workspaceFolder)) {
    throw new DevcontainerReviewRefusal('Use an absolute path for the configuration folder.', 'workspaceFolder');
  }
  const workspaceFolder = await canonicalizePath(query.workspaceFolder);
  const source = query.configuration;
  if (!source || source.kind === 'file') {
    if (!query.configPath) throw Object.assign(new Error('invalid_request'), { code: 'invalid_request' });
    if (/^~(?:[\\/]|$)/u.test(query.configPath)) {
      throw new DevcontainerReviewRefusal('Use an absolute path or a path relative to the configuration folder.', 'configPath');
    }
    const candidate = isAbsolute(query.configPath) ? query.configPath : resolve(workspaceFolder, query.configPath);
    return materializeManagedWorkspaceConfiguration({ ...(query.runtime ? { runtime: query.runtime } : {}), workspaceFolder,
      configPath: await containedDevcontainerPath(workspaceFolder, candidate, 'configPath') });
  }
  const content = JSON.stringify(await parseDevcontainerConfiguration(source.config));
  const digest = createHash('sha256').update(content).digest('hex');
  const directory = await containedDevcontainerPath(workspaceFolder, join(workspaceFolder, '.devcontainer'));
  await mkdir(directory, { recursive: true });
  const configPath = await containedDevcontainerPath(workspaceFolder, join(directory, `happier-${digest}.json`));
  await writeAtomicTextFile({ path: configPath, contents: content });
  const configuration: NonNullable<DevcontainerLaunch['configuration']> = { kind: 'inline', config: source.config };
  return materializeManagedWorkspaceConfiguration({ ...(query.runtime ? { runtime: query.runtime } : {}), workspaceFolder, configPath, configuration });
}
