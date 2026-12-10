import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const serverSources = resolve(here, '../..');

const SERVER_BARREL_CUT_FILES = [
  'app/deployments/deploymentChildAuthorization.ts',
  'app/auth/deploymentChildHttpPurpose.ts',
  'app/api/routes/mcp/registerRemoteMcpRoutes.ts',
] as const;

const RUNTIME_PROTOCOL_ROOT_IMPORT_RE = /^\s*import\s+(?!type\s)[^;]*from\s+['"]@happier-dev\/protocol['"]/m;

describe('Server orchestration/MCP W78 root-barrel cut cost contracts', () => {
  it('has zero runtime imports of root @happier-dev/protocol barrel across server orchestration and MCP routes', () => {
    const offenders = SERVER_BARREL_CUT_FILES.filter((rel) =>
      RUNTIME_PROTOCOL_ROOT_IMPORT_RE.test(readFileSync(resolve(serverSources, rel), 'utf8')),
    );
    expect(offenders).toEqual([]);
  });
});
