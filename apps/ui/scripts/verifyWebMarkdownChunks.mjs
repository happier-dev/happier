import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { prepareExpoMetro } from './prepareExpoMetro.mjs';

const uiRoot = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(path.join(uiRoot, 'package.json'));
const runFile = promisify(execFile);

const fixture = mkdtempSync(path.join(tmpdir(), 'happier-markdown-chunks-'));
let server;
try {
    await runFile(process.execPath, [path.join(uiRoot, 'scripts/ensureWorkspacePackagesBuilt.mjs')]);
    writeFileSync(path.join(fixture, 'index.js'), `import { MarkdownEditor } from ${JSON.stringify(path.join(uiRoot, 'sources/components/ui/markdown/editor/MarkdownEditor.web.tsx'))};
import { useRichEligibility } from ${JSON.stringify(path.join(uiRoot, 'sources/components/ui/markdown/editor/core/eligibility/richEligibility.web.ts'))};
globalThis.markdownConsumers = [MarkdownEditor, useRichEligibility];`);
    const { config, start, webExportOptions } = await prepareExpoMetro(uiRoot, { isExporting: true });
    const bundle = webExportOptions(path.join(fixture, 'index.js'));
    config.watchFolders = [...config.watchFolders, fixture];
    config.maxWorkers = 2;
    config.cacheStores = [new (require('metro-cache').FileStore)({ root: path.join(fixture, 'transforms') })];
    config.fileMapCacheDirectory = path.join(fixture, 'filemap');
    mkdirSync(config.fileMapCacheDirectory, { recursive: true });
    config.reporter = { update() {} };
    const originalSerializer = config.serializer.customSerializer;
    let artifacts;
    config.serializer.customSerializer = async (entry, prepend, graph, options) => {
        const result = await originalSerializer(entry, prepend, graph, {
            ...options,
            serializerOptions: bundle.serializerOptions,
        });
        artifacts = (typeof result === 'string' ? JSON.parse(result) : result).artifacts;
        return { code: '', map: '{}' };
    };
    const Server = require('metro/private/Server').default;
    server = await start();
    await server.build({ ...Server.DEFAULT_BUNDLE_OPTIONS, ...bundle });
    assert.ok(Array.isArray(artifacts), 'inspect the actual production serializer artifacts');
    const javascript = artifacts.filter((artifact) => artifact.type === 'js');
    const required = javascript.filter((artifact) => artifact.metadata.isAsync !== true);
    const engines = (artifact) => artifact.metadata.modulePaths.filter((file) =>
        /\/node_modules\/(?:@tiptap|prosemirror-[^/]+)\//.test(file.replaceAll('\\', '/')));
    assert.ok(required.length > 0, 'the real entry chunk must be serialized');
    assert.ok(javascript.some((artifact) => artifact.metadata.isAsync === true && engines(artifact).length > 0),
        'the demanded engine must remain present in an async chunk');
    const eager = required.flatMap((artifact) => engines(artifact));
    console.log(JSON.stringify({ entry: 'markdown surface and HTML eligibility',
        requiredChunks: required.map((artifact) => ({ file: artifact.filename, bytes: Buffer.byteLength(artifact.source) })),
        eagerEngineModules: eager.length }));
    assert.deepEqual(eager, [], 'two demand consumers must not hoist their shared engine into required startup chunks');
} finally {
    if (server) await server.end();
    rmSync(fixture, { recursive: true, force: true });
}
