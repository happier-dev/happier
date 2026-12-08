import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, relative } from 'node:path';
import ts from 'typescript';

const owner = 'apps/ui/sources/components/plugins/reactNative/commonJsLoaderBackend.ts';
// P03 owner ruling, 2026-12-07 16:26 UTC: these existing build-time constants are exceptions.
const workerExceptions = new Set([
    // Packaged PDF.js worker in the native PDF WebView, which has its own document policy.
    'apps/ui/sources/components/ui/media/pdf/pdfWebViewEntry.ts',
    // Packaged AudioWorklet processor source; it never consumes installed Artifact bytes.
    'apps/ui/sources/voice/runtime/input/WebPcmCapture.web.ts',
]);
const scriptMime = /^(?:text|application)\/(?:x-)?(?:java|ecma)script(?:\s*;|$)/iu;

/** A script Blob and its object URL must have the single installed-byte owner. */
export function findUiScriptBlobOwnershipViolations(files) {
    const violations = [];
    for (const [path, source] of files) {
        if (path === owner || workerExceptions.has(path) || /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(path)) continue;
        if (!source.includes('createObjectURL') || !source.includes('Blob')) continue;
        const tree = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
        let createsObjectUrl = false;
        let createsScriptBlob = false;
        const visit = node => {
            if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
                && node.expression.name.text === 'createObjectURL') createsObjectUrl = true;
            if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'Blob') {
                const options = node.arguments?.[1];
                if (options && ts.isObjectLiteralExpression(options)) {
                    for (const property of options.properties) {
                        if (ts.isPropertyAssignment(property) && property.name.getText(tree).replace(/['"]/gu, '') === 'type'
                            && ts.isStringLiteralLike(property.initializer) && scriptMime.test(property.initializer.text)) createsScriptBlob = true;
                    }
                }
            }
            ts.forEachChild(node, visit);
        };
        visit(tree);
        if (createsObjectUrl && createsScriptBlob) violations.push(path);
    }
    return violations;
}

async function readSources(root, directory) {
    const files = [];
    for (const entry of await readdir(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) files.push(...await readSources(root, path));
        else if (/\.[cm]?[jt]sx?$/u.test(path)) files.push([relative(root, path).replaceAll('\\', '/'), await readFile(path, 'utf8')]);
    }
    return files;
}

export async function checkUiScriptBlobOwnership(root = fileURLToPath(new URL('../', import.meta.url))) {
    const violations = findUiScriptBlobOwnershipViolations(await readSources(root, join(root, 'apps/ui/sources')));
    if (violations.length) throw new Error(`Script Blob URLs belong to ${owner}: ${violations.join(', ')}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await checkUiScriptBlobOwnership();
