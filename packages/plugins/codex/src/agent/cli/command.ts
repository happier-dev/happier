export type CodexCliRuntimeMode = 'terminal' | 'remote';
export type CodexHostStartingMode = 'local' | 'remote';

export type CodexCliSessionExtraOptions = Readonly<{
  startingMode?: CodexHostStartingMode;
  directory?: string;
}>;

export type CodexCliSessionParsedArgs = Readonly<{
  startingMode?: string;
  directory?: string;
}>;

export type CodexCliSessionExtraOptionsResult =
  | Readonly<{ ok: true; options: CodexCliSessionExtraOptions }>
  | Readonly<{ ok: false; errorMessage: string }>;

export const codexCliSessionCommandConfig = {
  sessionRuntimeId: 'codex',
  accountSettingsAgentId: 'codex',
  directoryFlags: ['-C', '--cd'],
  forwardModelFlag: true,
  versionFlags: ['-V', '--version'],
} as const;

export function codexRuntimeModeToHostStartingMode(
  runtimeMode: CodexCliRuntimeMode,
): CodexHostStartingMode {
  return runtimeMode === 'terminal' ? 'local' : 'remote';
}

function resolveCodexRuntimeMode(raw: string | undefined): CodexCliRuntimeMode | undefined {
  if (raw === 'terminal' || raw === 'remote') {
    return raw;
  }
  return undefined;
}

export function resolveCodexCliSessionExtraOptions(
  parsed: CodexCliSessionParsedArgs,
): CodexCliSessionExtraOptionsResult {
  const startingRuntimeModeRaw = parsed.startingMode;
  const startingRuntimeMode = resolveCodexRuntimeMode(startingRuntimeModeRaw);
  if (startingRuntimeModeRaw && !startingRuntimeMode) {
    return {
      ok: false,
      errorMessage: `Invalid --happy-starting-mode: ${startingRuntimeModeRaw}. Use "terminal" or "remote".`,
    };
  }

  return {
    ok: true,
    options: {
      ...(startingRuntimeMode
        ? { startingMode: codexRuntimeModeToHostStartingMode(startingRuntimeMode) }
        : {}),
      ...(parsed.directory ? { directory: parsed.directory } : {}),
    },
  };
}


function isCodexConfigFlag(flag: string): boolean {
  return flag === '-c' || flag === '--config';
}

export const codexCliNativeOptions = {
  countValues(args: readonly string[], index: number): number {
    const next = args[index + 1];
    return isCodexConfigFlag(args[index]!) && next !== undefined && next !== '--' ? 1 : 0;
  },
  refusal(flag: string): string | undefined {
    if (isCodexConfigFlag(flag) || (flag.startsWith('-c') && !flag.startsWith('--'))) return undefined;
    return `Nothing was started. Happier can't pass ${flag} to Codex. Use -c key=value for a Codex configuration override.`;
  },
};

/** App Server accepts Codex's global TOML overrides. The vendor parses their values. */
export function readCodexAppServerCliConfigOverrides(args: readonly string[]): readonly string[] {
  const overrides: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (isCodexConfigFlag(arg)) {
      const value = args[++index];
      if (value === undefined) throw new Error(`Codex ${arg} requires a configuration override`);
      overrides.push(value);
    } else if (arg.startsWith('--config=')) {
      overrides.push(arg.slice('--config='.length));
    } else if (arg.startsWith('-c') && arg.length > 2) {
      overrides.push(arg.slice(arg.startsWith('-c=') ? 3 : 2));
    }
  }
  return overrides;
}
