import { build } from 'esbuild';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';

const artifacts = fileURLToPath(new URL('../src/artifacts/', import.meta.url));
const target = join(artifacts, 'artifactHtmlGuest.generated.json');

async function bundleGuestFunction(name) {
    const result = await build({
        absWorkingDir: artifacts,
        stdin: {
            contents: `export { ${name} } from './artifactHtmlFrameAdmissionV1.ts';`,
            resolveDir: artifacts,
            loader: 'js',
        },
        bundle: true,
        write: false,
        minify: true,
        legalComments: 'none',
        platform: 'browser',
        format: 'iife',
        target: ['es2022'],
        globalName: 'artifactGuest',
    });
    const bundle = result.outputFiles[0].text;
    return `(() => { ${bundle}return artifactGuest.${name}; })()`;
}

const admission = await bundleGuestFunction('installArtifactHtmlFrameAdmissionV1');
const resources = await bundleGuestFunction('installArtifactHtmlGuestResourcesV1');
const content = `${JSON.stringify({ admission, resources }, null, 2)}\n`;
const current = await readFile(target, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
});
if (current !== content) {
    if (process.argv.includes('--check')) {
        throw new Error(`${relative(dirname(artifacts), target)} is stale. Run node scripts/generate-artifact-html-guest.mjs from packages/protocol.`);
    }
    const staged = `${target}.${randomUUID()}.tmp`;
    await writeFile(staged, content);
    await rename(staged, target);
}
