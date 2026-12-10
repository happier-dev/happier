import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('../../../../../', import.meta.url)));

describe('CLI actions & MCP W74 zero-allocation structural equality contract', () => {
    const targets = [
        'apps/cli/src/mcp/createHappierMcpServer.ts',
        'apps/cli/src/session/actions/settingsCatalogServices.ts',
        'apps/cli/src/session/actions/externalSessions/materializeStartAction.ts',
        'apps/cli/src/session/actions/externalSessions/operationProgressPublisher.ts',
    ] as const;

    it.each(targets)('%s contains zero JSON.stringify equality comparisons', (rel) => {
        const src = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
        expect(src).not.toMatch(/JSON\.stringify\([^)]+\)\s*[!=]==\s*JSON\.stringify\(/s);
        expect(src).not.toMatch(/[!=]==\s*JSON\.stringify\(/);
    });
});
