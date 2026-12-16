import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Expo prebuild, autolinking and the native postinstall all run before compilation.
const common = [
  /^(?:package\.json|(?:pnpm-lock|pnpm-workspace)\.yaml|yarn\.lock)$/,
  /^apps\/ui\/(?:package\.json|eas\.json|app\.json|app\.config\.[jt]s|app(?:Variant|Project)Config\.cjs|google-services\.json)$/,
  /^apps\/ui\/(?:certs\/|plugins\/|patches\/|scripts\/patch|tools\/postinstall(?:[/.]|$)|tools\/(?:ensureNohoistPeerLinks|resolveUiPostinstallTasks)\.mjs$)/,
  /^apps\/ui\/sources\/assets\/images\/(?:app-icons\/|icon(?:-adaptive|-notification)?\.png$|splash-android-(?:dark|light)\.png$)/,
  /^apps\/ui\/sources\/components\/settings\/appearance\/appIcon\/appIcons\.json$/,
  /^apps\/ui\/modules\/[^/]+\/(?:package\.json|expo-module\.config\.json|app\.plugin\.js)$/,
  /^packages\/[^/]+-native\/(?:scripts\/|(?:package\.json|expo-module\.config\.json|app\.plugin\.js)$)/,
  /^(?:patches\/|scripts\/pipeline\/expo\/|scripts\/mobile\/)/,
];

const platforms = {
  android: /^(?:apps\/ui\/(?:modules\/[^/]+\/)?android\/|packages\/[^/]+\/android\/)/,
  ios: /^(?:apps\/ui\/(?:modules\/[^/]+\/)?ios\/|packages\/[^/]+\/ios\/)|^(?:apps\/ui\/modules\/[^/]+|packages\/[^/]+)\/[^/]+\.podspec$/,
};

export function isNativeBuildInput(path, platform) {
  return common.some((pattern) => pattern.test(path))
    || (platform ? platforms[platform]?.test(path) === true : Object.values(platforms).some((pattern) => pattern.test(path)));
}

export function nativeBuildCacheDigest(repoRoot, sourceSha, platform) {
  if (!Object.hasOwn(platforms, platform)) throw new Error(`Unsupported native cache platform: ${platform}`);
  const tree = execFileSync('git', ['ls-tree', '-r', '-z', sourceSha, '--', 'apps/ui', 'packages',
    'patches', 'scripts/pipeline/expo', 'scripts/mobile', 'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'yarn.lock'],
  { cwd: repoRoot, encoding: 'utf8', maxBuffer: Infinity });
  const selected = tree.split('\0').filter((entry) => entry && isNativeBuildInput(entry.slice(entry.indexOf('\t') + 1), platform));
  return execFileSync('git', ['hash-object', '--stdin'], {
    cwd: repoRoot, encoding: 'utf8', input: selected.map((entry) => `${entry}\n`).join(''),
  }).trim();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , sourceSha, platform] = process.argv;
  appendFileSync(process.env.GITHUB_OUTPUT, `digest=${nativeBuildCacheDigest(process.cwd(), sourceSha, platform)}\n`);
}
