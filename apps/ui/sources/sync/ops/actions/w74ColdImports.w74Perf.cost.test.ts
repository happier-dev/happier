import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const ts = require('typescript') as typeof import('typescript');

const REPO_ROOT = path.resolve(__dirname, '../../../../../..');

function walkStaticGraph(entryRel: string): Readonly<{
    modules: number;
    hasActionSpecs: boolean;
    hasProtocolBarrel: boolean;
}> {
    const entry = path.join(REPO_ROOT, entryRel);
    const visited = new Set<string>([entry]);
    const queue = [entry];
    let hasActionSpecs = false;
    let hasProtocolBarrel = false;
    const resolveCache = new Map<string, string | null>();

    const resolveSpec = (fromFile: string, spec: string): string | null => {
        const key = `${fromFile}\0${spec}`;
        if (resolveCache.has(key)) return resolveCache.get(key) ?? null;
        let base: string | null = null;
        if (spec.startsWith('@/')) {
            const appDir = fromFile.includes('/apps/ui/') ? 'apps/ui/sources'
                : fromFile.includes('/apps/cli/') ? 'apps/cli/src'
                : fromFile.includes('/apps/server/') ? 'apps/server/sources'
                : null;
            if (appDir) base = path.join(REPO_ROOT, appDir, spec.slice(2));
        } else if (spec.startsWith('@happier-dev/protocol')) {
            const sub = spec.slice('@happier-dev/protocol'.length);
            base = (!sub || sub === '/')
                ? path.join(REPO_ROOT, 'packages/protocol/src/index')
                : path.join(REPO_ROOT, 'packages/protocol/src', sub.slice(1));
        } else if (spec.startsWith('@happier-dev/')) {
            const parts = spec.slice('@happier-dev/'.length).split('/');
            base = parts.length > 1
                ? path.join(REPO_ROOT, 'packages', parts[0]!, 'src', parts.slice(1).join('/'))
                : path.join(REPO_ROOT, 'packages', parts[0]!, 'src/index');
        } else if (spec.startsWith('.')) {
            base = path.resolve(path.dirname(fromFile), spec.replace(/\.js$/, ''));
        }
        if (!base) {
            resolveCache.set(key, null);
            return null;
        }
        for (const ext of ['', '.ts', '.tsx', '.mts', '.js', '.mjs', '/index.ts', '/index.tsx', '/index.js']) {
            const cand = base + ext;
            if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
                resolveCache.set(key, cand);
                return cand;
            }
        }
        resolveCache.set(key, null);
        return null;
    };

    while (queue.length > 0) {
        const current = queue.pop()!;
        if (current.endsWith('packages/protocol/src/actions/actionSpecs.ts')) hasActionSpecs = true;
        if (current.endsWith('packages/protocol/src/index.ts')) hasProtocolBarrel = true;
        const txt = fs.readFileSync(current, 'utf8');
        const sf = ts.createSourceFile(
            current,
            txt,
            ts.ScriptTarget.Latest,
            false,
            current.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
        );
        for (const stmt of sf.statements) {
            let spec: string | null = null;
            if (ts.isImportDeclaration(stmt)) {
                if (stmt.importClause?.isTypeOnly) continue;
                if (
                    stmt.importClause
                    && !stmt.importClause.name
                    && stmt.importClause.namedBindings
                    && ts.isNamedImports(stmt.importClause.namedBindings)
                    && !stmt.importClause.namedBindings.elements.some((el) => !el.isTypeOnly)
                ) {
                    continue;
                }
                if (ts.isStringLiteral(stmt.moduleSpecifier)) spec = stmt.moduleSpecifier.text;
            } else if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier) {
                if (stmt.isTypeOnly) continue;
                if (
                    stmt.exportClause
                    && ts.isNamedExports(stmt.exportClause)
                    && !stmt.exportClause.elements.some((el) => !el.isTypeOnly)
                ) {
                    continue;
                }
                if (ts.isStringLiteral(stmt.moduleSpecifier)) spec = stmt.moduleSpecifier.text;
            }
            if (!spec) continue;
            const target = resolveSpec(current, spec);
            if (target && !visited.has(target)) {
                visited.add(target);
                queue.push(target);
            }
        }
    }

    return { modules: visited.size, hasActionSpecs, hasProtocolBarrel };
}

describe('W74 action & auth cold-import graph contracts', () => {
    const entries = [
        'apps/ui/sources/sync/ops/actions/apiTokenActionTransport.ts',
        'apps/server/sources/app/auth/externalActionDeploymentPendingCancelPurpose.ts',
        'apps/server/sources/app/auth/externalActionDeploymentDomainPurpose.ts',
        'apps/server/sources/app/auth/externalActionConnectedAccountInventoryPurpose.ts',
    ] as const;

    it.each(entries)('%s avoids monolithic actionSpecs and @happier-dev/protocol root barrel', (entry) => {
        const result = walkStaticGraph(entry);
        expect(result.hasActionSpecs).toBe(false);
        expect(result.hasProtocolBarrel).toBe(false);
    });
});
