import { availableParallelism } from 'node:os';

export function isNativeTypeScriptCompile(args) {
  return Array.isArray(args) && !args.some(arg => /^(-h|--help|-v|--version|--showconfig|--api)$/i.test(arg));
}

function isSingleThreaded(args) {
  const index = args.findLastIndex(arg => /^--singlethreaded(?:=|$)/i.test(arg));
  if (index === -1) return false;
  const [, value] = args[index].toLowerCase().split('=');
  return value === undefined ? args[index + 1]?.toLowerCase() !== 'false' : value === 'true';
}

// Both compilers would otherwise take every core of a computer that others use too.
// The cores each used in measured checks: the Rust one for the App, the Go one for a package.
const CORES = { tsrs: 17, microsoft: 6 };

export function resolveNativeTypeScriptThreadBudget({ compiler, args, env }) {
  const granted = Number(env.GOMAXPROCS);
  const cores = Math.min(availableParallelism(), Number.isSafeInteger(granted) && granted > 0 ? granted : CORES[compiler]);
  const serial = isSingleThreaded(args);
  const rust = compiler === 'tsrs';
  // Native Rust checkers and the Rayon front end have separate pools. Leave
  // one core for their coordinator. Go shares one scheduler across its pools.
  const limit = rust ? (serial ? 1 : Math.max(1, Math.floor((cores - 1) / 2))) : cores;
  const rayon = Number(env.RAYON_NUM_THREADS);
  const compilerThreadEnv = rust
    ? { RAYON_NUM_THREADS: String(Number.isSafeInteger(rayon) && rayon > 0 ? Math.min(rayon, limit) : limit) }
    : { GOMAXPROCS: String(cores) };
  const checkerIndex = args.findLastIndex(arg => /^--checkers(?:=|$)/i.test(arg));
  const requested = checkerIndex === -1 ? undefined : Number(args[checkerIndex].includes('=')
    ? args[checkerIndex].split('=')[1] : args[checkerIndex + 1]);
  return {
    compilerThreadEnv,
    ...(!serial && (requested === undefined || (Number.isSafeInteger(requested) && requested > limit))
      ? { compilerThreadArgs: ['--checkers', String(limit)] } : {}),
  };
}
