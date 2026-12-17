export type Json = Record<string, unknown> | unknown[] | string | number | boolean | null;

export async function fetchJson<T = any>(
  url: string,
  init?: RequestInit & { timeoutMs?: number | null },
): Promise<{ status: number; headers: Headers; data: T }> {
  const { timeoutMs = 15_000, ...request } = init ?? {};
  let signal = request.signal;
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (timeoutMs !== null) {
    const deadline = new AbortController();
    timer = setTimeout(() => deadline.abort(), timeoutMs);
    signal = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
  }
  try {
    signal?.throwIfAborted();
    const res = await fetch(url, { ...request, signal });
    const text = await res.text();
    const data = text ? (JSON.parse(text) as T) : (null as any);
    return { status: res.status, headers: res.headers, data };
  } finally {
    clearTimeout(timer);
  }
}

export async function waitForOkHealth(baseUrl: string, opts?: { timeoutMs?: number; intervalMs?: number }): Promise<void> {
  const timeoutMs = opts?.timeoutMs ?? 60_000;
  const intervalMs = opts?.intervalMs ?? 250;
  const startedAt = Date.now();
  let lastStatus: number | null = null;
  let lastBodyStatus: string | null = null;
  let lastError: string | null = null;

  while (Date.now() - startedAt < timeoutMs) {
    try {
      const res = await fetchJson<{ status?: string }>(`${baseUrl}/health`, { timeoutMs: 2_000 });
      lastStatus = res.status;
      lastBodyStatus = typeof res.data?.status === 'string' ? res.data.status : null;
      if (res.status === 200 && res.data?.status === 'ok') return;
      lastError = null;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(
    [
      `Timed out waiting for /health at ${baseUrl}`,
      `lastStatus=${lastStatus ?? 'none'}`,
      `lastBodyStatus=${lastBodyStatus ?? 'none'}`,
      `lastError=${lastError ?? 'none'}`,
    ].join(' | '),
  );
}
