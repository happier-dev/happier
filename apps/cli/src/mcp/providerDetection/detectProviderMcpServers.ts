import type { DaemonMcpServersDetectWarningV1, DetectedMcpServerV1, McpDetectedProviderV1 } from '@happier-dev/protocol';

import { detectClaudeMcpServers } from '@/backends/claude/mcp/detectClaudeMcpServers';
import { detectCodexMcpServers } from '@/backends/codex/mcp/detectCodexMcpServers';
import { detectOpenCodeMcpServers } from '@/backends/opencode/mcp/detectOpenCodeMcpServers';

export type DetectProviderMcpServersResult = Readonly<{
  servers: ReadonlyArray<DetectedMcpServerV1>;
  warnings: ReadonlyArray<DaemonMcpServersDetectWarningV1>;
}>;

export async function detectProviderMcpServers(params: Readonly<{
  directory: string | null;
  providers: unknown;
  env?: NodeJS.ProcessEnv;
}>): Promise<DetectProviderMcpServersResult> {
  const env = params.env ?? process.env;
  // The unfiltered CLI command supplies an empty array. A nonempty selection
  // only includes the named detectors, even when none match.
  const providers = Array.isArray(params.providers) && params.providers.length > 0
    ? new Set<unknown>(params.providers)
    : null;
  const directory = typeof params.directory === 'string' && params.directory.trim() ? params.directory : null;

  const servers: DetectedMcpServerV1[] = [];
  const warnings: DaemonMcpServersDetectWarningV1[] = [];

  const include = (provider: McpDetectedProviderV1): boolean => (!providers || providers.has(provider));

  if (include('claude')) {
    const out = await detectClaudeMcpServers({ directory, env });
    servers.push(...out.servers);
    warnings.push(...out.warnings);
  }

  if (include('codex')) {
    const out = await detectCodexMcpServers({ env });
    servers.push(...out.servers);
    warnings.push(...out.warnings);
  }

  if (include('opencode')) {
    const out = await detectOpenCodeMcpServers({ directory, env });
    servers.push(...out.servers);
    warnings.push(...out.warnings);
  }

  return { servers, warnings };
}
