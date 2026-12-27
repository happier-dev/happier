import { readFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, posix, relative, sep } from 'node:path';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isCanonicalAbsolutePathInsideRoot } from '@/utils/path/expandHomeDirPath';
import type { AgentLaunchSelectedMaterial } from './agentLaunchFrame';

/** Select only declared launch dependencies for the native publisher. The plugin
 * still owns disposal of its host-side generated files. */
export async function selectRequiredAgentLaunchFiles(input: Readonly<{
  runtimeHome: string;
  args: readonly string[];
  environment: Readonly<Record<string, string>>;
  nativeEnvironment?: Readonly<Record<string, string>>;
  selectedMaterials: readonly AgentLaunchSelectedMaterial[];
  requiredFiles?: readonly string[];
  signal: AbortSignal;
  /** Managed guests use POSIX paths independently of the runner's host OS. */
  targetPathStyle?: 'posix';
  /** A launch-owned directory when several Agents share one target Session. */
  requiredFilesDirectory?: string;
}>): Promise<Readonly<{
  args: readonly string[];
  environment: Readonly<Record<string, string>>;
  selectedMaterials: readonly AgentLaunchSelectedMaterial[];
  requiredFiles: readonly string[];
}>> {
  const targetPath = input.targetPathStyle === 'posix' ? posix : { join, relative };
  const withinTarget = (path: string) => isCanonicalAbsolutePathInsideRoot(input.runtimeHome, path,
    input.targetPathStyle === 'posix' ? { platform: 'linux' } : {});
  const mapSource = (target: string, source: string, path: string) => targetPath.join(target, ...relative(source, path).split(sep));
  const selected = new Map(input.selectedMaterials.map(file => [targetPath.join(input.runtimeHome, file.relativePath), file]));
  // Consume the materializer's admitted native roots, never infer a new home.
  const roots = Object.entries(input.nativeEnvironment ?? {}).flatMap(([key, target]) => {
    const source = input.environment[key];
    return source && isAbsolute(source) && isAbsolute(target) && source !== target
      && withinTarget(target) ? [{ source, target }] : [];
  }).sort((a, b) => b.source.length - a.source.length);
  // Some programs read a file argument as @path.
  const argSet = new Set(input.args.map(arg => arg.startsWith('@') ? arg.slice(1) : arg));
  const envValueSet = new Set(Object.values(input.environment));
  const generatedRoots = new Map<string, string>();
  const paths = new Map<string, string>();
  const pendingReads: Array<Readonly<{ source: string; target: string }>> = [];
  const plannedTargets = new Set<string>(selected.keys());
  for (const source of new Set(input.requiredFiles)) {
    input.signal.throwIfAborted();
    // An already-native path must be supplied by its incumbent materializer.
    // Do not read a member's native home back through the daemon identity.
    if (selected.has(source) || !isAbsolute(source) || withinTarget(source)) {
      paths.set(source, source);
      continue;
    }
    const root = roots.find(root => isCanonicalAbsolutePathInsideRoot(root.source, source));
    let target: string;
    if (root) target = mapSource(root.target, root.source, source);
    else if (!argSet.has(source) && !envValueSet.has(source)) {
      // A directory-based dependency requires the incumbent native-root
      // projection; copying its leaf alone cannot establish native discovery.
      paths.set(source, source);
      continue;
    } else {
      const parent = dirname(source);
      let targetParent = generatedRoots.get(parent);
      if (!targetParent) {
        targetParent = targetPath.join(input.requiredFilesDirectory ?? targetPath.join(input.runtimeHome, 'files', 'required'), String(generatedRoots.size));
        generatedRoots.set(parent, targetParent);
      }
      target = targetPath.join(targetParent, basename(source));
    }
    paths.set(source, target);
    if (plannedTargets.has(target)) continue;
    plannedTargets.add(target);
    pendingReads.push({ source, target });
  }
  if (pendingReads.length > 0) {
    const readOutcomes = await Promise.allSettled(pendingReads.map(async ({ source, target }) => {
      const bytes = await readFile(source, { signal: input.signal });
      return { target, bytes };
    }));
    input.signal.throwIfAborted();
    for (const outcome of readOutcomes) {
      if (outcome.status === 'rejected') {
        const error = outcome.reason;
        const causeCode = (error as NodeJS.ErrnoException).code;
        throw new PluginError({ code: 'agent_launch_required_file_unavailable',
          message: 'Required Agent extension or configuration could not be selected for the native launch', retryable: false,
          failureCause: projectActionFailureCauseV1(error),
          details: { phase: 'materialization', reason: 'unreadable',
            ...(causeCode ? { causeCode } : {}) } });
      }
      const { target, bytes } = outcome.value;
      const relativePath = targetPath.relative(input.runtimeHome, target);
      selected.set(target, { relativePath: input.targetPathStyle === 'posix' ? relativePath : relativePath.split('\\').join('/'),
        contentBase64: bytes.toString('base64') });
    }
  }
  const rewrites = [...roots, ...[...generatedRoots].map(([source, target]) => ({ source, target }))]
    .sort((a, b) => b.source.length - a.source.length);
  const rewritePath = (value: string): string => {
    const exact = paths.get(value);
    if (exact) return exact;
    if (!isAbsolute(value)) return value;
    const root = rewrites.find(root => isCanonicalAbsolutePathInsideRoot(root.source, value));
    return root ? mapSource(root.target, root.source, value) : value;
  };
  const rewriteJson = (value: unknown): unknown => {
    if (typeof value === 'string') return rewritePath(value);
    if (Array.isArray(value)) return value.map(rewriteJson);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, value]) => [key, rewriteJson(value)]));
    return value;
  };
  const rewriteValue = (value: string): string => {
    // Native configs may reference a generated plugin directory in JSON env.
    if (/^\s*[\[{]/u.test(value)) {
      try { return JSON.stringify(rewriteJson(JSON.parse(value))); } catch { /* An opaque non-JSON value is preserved. */ }
    }
    const atPath = value.startsWith('@') ? paths.get(value.slice(1)) : undefined;
    return atPath ? `@${atPath}` : rewritePath(value);
  };
  return { args: input.args.map(rewriteValue),
    environment: Object.fromEntries(Object.entries({ ...input.environment, ...input.nativeEnvironment })
      .map(([key, value]) => [key, rewriteValue(value)])),
    selectedMaterials: [...selected.values()], requiredFiles: [...paths.values()] };
}
