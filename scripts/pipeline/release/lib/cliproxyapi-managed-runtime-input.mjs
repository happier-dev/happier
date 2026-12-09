import { readFile } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';

export async function resolveCliProxyApiStableSdk({ repoRoot, githubToken, fetchLatestRelease, signal }) {
  const pluginRoot = resolve(repoRoot, 'packages/plugins/cliproxyapi');
  const [goMod, goIdentity, tsCatalog] = await Promise.all([
    readFile(resolve(pluginRoot, 'managed-runtime/go.mod'), 'utf8'),
    readFile(resolve(pluginRoot, 'managed-runtime/sdk_version.generated.go'), 'utf8'),
    readFile(resolve(pluginRoot, 'src/provider/staticModels.generated.ts'), 'utf8'),
  ]);
  const goPin = /^\s*(?:require[ \t]+)?github\.com\/router-for-me\/CLIProxyAPI\/v8[ \t]+(\S+)[ \t]*(?:\/\/[^\n]*)?$/m.exec(goMod)?.[1];
  const goVersion = /^const pinnedSDKVersion = "(v[^"]+)"$/m.exec(goIdentity)?.[1];
  const tsVersion = /^export const CLIPROXYAPI_STATIC_MODEL_SDK_VERSION = "(v[^"]+)";$/m.exec(tsCatalog)?.[1];
  if (!goPin || goVersion !== goPin || tsVersion !== goPin) {
    throw new Error('CLIProxyAPI SDK module, Go health identity, and TypeScript catalog must agree. Regenerate the SDK projections together.');
  }

  const fetchRelease = fetchLatestRelease
    ?? (await import('../../../../packages/release-runtime/src/github.ts')).fetchGitHubLatestRelease;
  const latest = await fetchRelease({ githubRepo: 'router-for-me/CLIProxyAPI', githubToken, signal });
  const tag = latest?.tag_name;
  if (latest?.draft !== false || latest?.prerelease !== false || typeof tag !== 'string'
    || !/^v8\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(tag)) {
    throw new Error('CLIProxyAPI Latest must be a published stable v8 release.');
  }
  if (tag !== goPin) {
    throw new Error(`CLIProxyAPI stable SDK is ${tag}, but the authorized source uses ${goPin}. Update the Go module, SDK projections, and notices together, then rerun conformance.`);
  }
  return tag;
}

export function resolveCliProxyApiPrebuiltExecutablePath({
  rawPath,
  targets,
  repoRoot = process.cwd(),
}) {
  const value = String(rawPath ?? '').trim();
  if (!value) return undefined;
  if (targets.length !== 1) {
    throw new Error('[release] --cliproxyapi-managed-runtime-executable requires exactly one CLI target');
  }
  return isAbsolute(value) ? value : resolve(repoRoot, value);
}
