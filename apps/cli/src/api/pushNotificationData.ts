import { isHappierCloudServerUrl } from '@happier-dev/cli-common/happierCloud';

function normalizeServerUrl(raw: string): string | null {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return null;
  return trimmed.replace(/\/+$/, '');
}

export function withServerUrlInPushData(params: Readonly<{
  baseUrl: string;
  data?: Record<string, unknown> | undefined;
}>): Record<string, unknown> {
  const normalizedBase = normalizeServerUrl(params.baseUrl);
  const input = params.data ?? {};
  const { server: _ignoredServer, serverUrl: _ignoredServerUrl, ...rest } = input as Record<string, unknown>;
  if (!normalizedBase || !isHappierCloudServerUrl(normalizedBase)) {
    return { ...rest };
  }

  return { ...rest, serverUrl: normalizedBase };
}

