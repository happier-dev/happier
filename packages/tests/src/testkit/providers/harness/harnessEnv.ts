import { join } from 'node:path';

import { AGENT_IDS } from '@happier-dev/agents';
import { resolveAgentCliOverrideEnvKey } from '@happier-dev/cli-common/agents/resolution';

export function applyHomeIsolationEnv(params: {
  cliHome: string;
  env: NodeJS.ProcessEnv;
  mode?: 'env' | 'host';
}): NodeJS.ProcessEnv {
  if (params.mode === 'host') {
    return {
      ...params.env,
      HAPPIER_SESSION_AUTOSTART_DAEMON: '0',
    };
  }
  return {
    ...params.env,
    HOME: params.cliHome,
    XDG_CONFIG_HOME: join(params.cliHome, '.config'),
    USERPROFILE: params.cliHome,
    // Provider e2e runs must not auto-start detached daemons. Detached daemons can get stuck
    // in non-interactive auth flows and outlive the test harness, leaking provider processes.
    HAPPIER_SESSION_AUTOSTART_DAEMON: '0',
  };
}

/** An empty home without any Agent program, so a service with invented sign-ins can't start an installed one. */
export function applyNoInstalledAgentsEnv(params: { home: string; env: NodeJS.ProcessEnv }): NodeJS.ProcessEnv {
  const env = applyHomeIsolationEnv({ cliHome: params.home, env: { ...params.env, XDG_DATA_HOME: join(params.home, '.local', 'share') } });
  for (const key of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GEMINI_HOME', 'PI_CODING_AGENT_DIR', 'QWEN_HOME']) delete env[key];
  // A named program replaces the search on this computer, also when it does not exist.
  for (const id of AGENT_IDS) env[resolveAgentCliOverrideEnvKey(id)] = join(params.home, 'not-installed', id);
  return env;
}

export function applyCliDevTsxTsconfigEnv(params: {
  repoRootDir: string;
  env: NodeJS.ProcessEnv;
}): NodeJS.ProcessEnv {
  // Provider harness runs start the CLI via `yarn workspace @happier-dev/cli dev ...` from the repo root.
  // When the dev entrypoint uses TSX, the loader must know which tsconfig defines `@/*` path aliases.
  // Without an explicit TSX_TSCONFIG_PATH, TSX can pick up the wrong config and fail to resolve imports
  // like `@/backends/...` (manifesting as ERR_MODULE_NOT_FOUND at runtime).
  if (typeof params.env.TSX_TSCONFIG_PATH === 'string' && params.env.TSX_TSCONFIG_PATH.trim().length > 0) {
    return params.env;
  }
  return {
    ...params.env,
    TSX_TSCONFIG_PATH: join(params.repoRootDir, 'apps', 'cli', 'tsconfig.json'),
  };
}
