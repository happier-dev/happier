// @ts-check

// Node resolves --import as a URL, so a Windows path would name an unknown scheme.
const SOURCE_RUNTIME_LOADER = new URL('../../../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url).href;

/**
 * Repository control scripts consume authored workspace exports after an isolated install.
 * Apply these arguments explicitly at control launches, never to shipped-artifact smokes.
 * @param {string[]} args
 */
export function releaseControlNodeArgs(args) {
  return ['--conditions=happier-source', '--import', SOURCE_RUNTIME_LOADER, ...args];
}

export function parseArgs(argv) {
  const kv = new Map();
  const flags = new Set();
  const positionals = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      positionals.push(arg);
      continue;
    }
    if (arg.includes('=')) {
      const idx = arg.indexOf('=');
      kv.set(arg.slice(0, idx), arg.slice(idx + 1));
      continue;
    }
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      kv.set(arg, next);
      i += 1;
      continue;
    }
    flags.add(arg);
  }
  return { kv, flags, positionals };
}
