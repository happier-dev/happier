// @happier-test-preparation source
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const repoRoot = fileURLToPath(new URL('../../../..', import.meta.url));
const uiPackageJson = join(repoRoot, 'apps/ui/package.json');
const uiRequire = createRequire(uiPackageJson);

function walkRuntimeSourceFiles(rootDir) {
    const files = [];
    const visit = (dir) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const full = join(dir, entry.name);
            if (entry.isDirectory()) {
                if (entry.name === 'node_modules' || entry.name === '__tests__' || entry.name === 'dist') continue;
                visit(full);
            } else if (
                /\.[cm]?[jt]sx?$/.test(entry.name)
                && !/\.(?:test|spec|testkit)\./.test(entry.name)
                && !entry.name.includes('.generated.')
            ) {
                files.push(full);
            }
        }
    };
    visit(rootDir);
    return files;
}

test('apps/ui/index.ts eliminates dev-only Tauri MCP webview driver scripts under Metro prod DCE', () => {
    const babel = uiRequire('@babel/core');
    const metroPlugins = uiRequire('metro-transform-plugins');
    const indexPath = join(repoRoot, 'apps/ui/index.ts');
    const source = readFileSync(indexPath, 'utf8');

    const { outputText: jsText } = ts.transpileModule(source, {
        fileName: indexPath,
        compilerOptions: {
            module: ts.ModuleKind.ESNext,
            target: ts.ScriptTarget.ESNext,
        },
    });

    const prod = babel.transformSync(jsText, {
        babelrc: false,
        configFile: false,
        filename: 'index.js',
        plugins: [
            [metroPlugins.inlinePlugin, { dev: false, platform: 'web' }],
            metroPlugins.constantFoldingPlugin,
        ],
    });
    assert.ok(prod?.code, 'Metro prod transform must emit code');
    assert.equal(
        prod.code.includes('installTauriMcpWebviewDriverScripts'),
        false,
        'prod bundle must dead-code-eliminate dev-only installTauriMcpWebviewDriverScripts',
    );

    const dev = babel.transformSync(jsText, {
        babelrc: false,
        configFile: false,
        filename: 'index.js',
        plugins: [
            [metroPlugins.inlinePlugin, { dev: true, platform: 'web' }],
            metroPlugins.constantFoldingPlugin,
        ],
    });
    assert.ok(dev?.code, 'Metro dev transform must emit code');
    assert.equal(
        dev.code.includes('installTauriMcpWebviewDriverScripts'),
        true,
        'dev bundle must retain installTauriMcpWebviewDriverScripts',
    );
});

test('apps/ui and its shared runtime packages contain zero non-type root @happier-dev/protocol imports', () => {
    const roots = [
        'apps/ui/sources',
        'packages/agents/src',
        'packages/cli-common/src',
        'packages/peer-transport/src',
    ];
    const offenders = [];

    for (const relRoot of roots) {
        for (const file of walkRuntimeSourceFiles(join(repoRoot, relRoot))) {
            const text = readFileSync(file, 'utf8');
            if (!text.includes('@happier-dev/protocol')) continue;
            const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
            for (const stmt of sf.statements) {
                if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier) && stmt.moduleSpecifier.text === '@happier-dev/protocol') {
                    const clause = stmt.importClause;
                    if (!clause || !clause.isTypeOnly) {
                        const { line } = sf.getLineAndCharacterOfPosition(stmt.getStart(sf));
                        offenders.push(`${relative(repoRoot, file)}:${line + 1}: ${stmt.getText(sf).replace(/\s+/g, ' ')}`);
                    }
                }
                if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier) && stmt.moduleSpecifier.text === '@happier-dev/protocol') {
                    if (!stmt.isTypeOnly) {
                        const { line } = sf.getLineAndCharacterOfPosition(stmt.getStart(sf));
                        offenders.push(`${relative(repoRoot, file)}:${line + 1}: ${stmt.getText(sf).replace(/\s+/g, ' ')}`);
                    }
                }
            }
        }
    }

    assert.deepEqual(
        offenders,
        [],
        `Non-type root @happier-dev/protocol imports pull the entire root barrel into Web entry:\n${offenders.join('\n')}`,
    );
});

test('apps/ui/sources/utils/system/sentry.ts loads @sentry/react-native only via dynamic import()', () => {
    const sentryPath = join(repoRoot, 'apps/ui/sources/utils/system/sentry.ts');
    const text = readFileSync(sentryPath, 'utf8');
    const sf = ts.createSourceFile(sentryPath, text, ts.ScriptTarget.Latest, true);

    const staticSentryImports = [];
    let dynamicSentryImports = 0;

    const visit = (node) => {
        if (
            ts.isImportDeclaration(node)
            && ts.isStringLiteral(node.moduleSpecifier)
            && node.moduleSpecifier.text === '@sentry/react-native'
            && !node.importClause?.isTypeOnly
        ) {
            staticSentryImports.push(node.getText(sf));
        }
        if (
            ts.isCallExpression(node)
            && node.expression.kind === ts.SyntaxKind.ImportKeyword
            && node.arguments.length === 1
            && ts.isStringLiteral(node.arguments[0])
            && node.arguments[0].text === '@sentry/react-native'
        ) {
            dynamicSentryImports += 1;
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);

    assert.deepEqual(
        staticSentryImports,
        [],
        'sentry.ts must not statically import @sentry/react-native into the initial entry bundle',
    );
    assert.ok(
        dynamicSentryImports >= 1,
        'sentry.ts must dynamically import @sentry/react-native on demand',
    );
});
