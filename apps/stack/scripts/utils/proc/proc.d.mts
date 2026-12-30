export function runCaptureResult(
  cmd: string,
  args: readonly string[],
  options?: Readonly<{
    cwd?: string;
    env?: Readonly<Record<string, string | undefined>>;
    input?: string;
    timeoutMs?: number;
  }>,
): Promise<Readonly<{ ok: boolean; exitCode: number | null; signal: string | null; out: string; err: string }>>;
