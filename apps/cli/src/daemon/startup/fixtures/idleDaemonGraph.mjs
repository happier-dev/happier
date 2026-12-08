import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// Observe actual module loading in a fresh process. No daemon, plugin, schema,
// or archive implementation is replaced by the harness.
const archiveModules = new Set();
const htmlParserModules = new Set();
let machineSecurityLoaded = false;
let railpackArchiveLoaded = false;
const deferredDaemonModules = new Set([
    '/daemon/startup/startDaemonSessionControlRuntime.ts',
    '/daemon/startup/startDaemonMachineRegistrationRuntime.ts',
    '/session/actions/createCliActionDeps.ts',
    '/channels-protocol/src/index.ts',
    '/daemon/inference/createLocalInferenceService.ts',
    '/daemon/inference/worker/workerEntry.ts',
    '/daemon/inference/tasks/backgroundRemovalRuntime.ts',
    '/daemon/inference/tasks/backgroundRemoval.ts',
]);
const loadedDaemonModules = new Set();
const loadedInferenceDependencies = new Set();
registerHooks({
    load(url, context, nextLoad) {
        for (const suffix of deferredDaemonModules) {
            if (url.endsWith(suffix)) loadedDaemonModules.add(suffix);
        }
        for (const dependency of ['@huggingface/transformers', 'onnxruntime-node', 'sharp']) {
            if (url.includes(`/node_modules/${dependency}/`)) loadedInferenceDependencies.add(dependency);
        }
        if (url.includes('/node_modules/@zip.js/zip.js/')) archiveModules.add(url);
        if (url.includes('/node_modules/parse5/')) htmlParserModules.add(url);
        if (url.endsWith('/machines/security/projectMachineSecurity.ts')) machineSecurityLoaded = true;
        if (url.endsWith('/packagedRuntime/installables/sourceAdapters/railpack.ts')) railpackArchiveLoaded = true;
        return nextLoad(url, context);
    },
});

await import('../../startDaemon.ts');
const idleArchiveModules = archiveModules.size;
const idleHtmlParserModules = htmlParserModules.size;
const idleMachineSecurity = machineSecurityLoaded;
const idleRailpackArchive = railpackArchiveLoaded;
const idleDaemonModules = [...loadedDaemonModules];
const idleInferenceDependencies = [...loadedInferenceDependencies];

// Demand the real canonical archive owner to prove both the observer and the
// deferred producer/consumer remain reachable after daemon startup imports.
const { exportSkillBundlesAsZipV1, readSkillZipFilesV1 } = await import(
    '../../../../../../packages/protocol/src/prompts/library/skills/skillZipV1.ts'
);
const { decodeBase64 } = await import('../../../../../../packages/protocol/src/crypto/base64.ts');
const archive = await exportSkillBundlesAsZipV1([{
    name: 'idle-graph',
    files: [{ path: 'SKILL.md', contentBase64: 'eA==', contentKind: 'utf8' }],
}]);
const files = await readSkillZipFilesV1(decodeBase64(archive.bytes));
assert.equal(files[0]?.contentBase64, 'eA==');
assert(archiveModules.size > 0, 'Archive demand did not reach the observed ZIP implementation');
const { buildArtifactHtmlDocumentV1 } = await import('../../../../../../packages/protocol/src/artifacts/artifactHtmlDocumentV1.ts');
assert.match(buildArtifactHtmlDocumentV1({
    v: 1,
    entrypoint: 'index.html',
    files: { 'index.html': { mime: 'text/html', contentBase64: 'PGgxPkhlbGxvPC9oMT4=' } },
}), /Hello/);
assert(htmlParserModules.size > 0, 'HTML demand did not reach the observed parser');
const { projectMachineSecurity } = await import('../../../machines/security/projectMachineSecurity.ts');
const security = projectMachineSecurity({
    machineId: 'idle-graph', canManage: false, updates: { status: 'unavailable' },
});
assert.equal(security.grade.kind, 'incomplete');
assert(machineSecurityLoaded, 'Security demand did not reach the daemon projection');
const { createRailpackArchiveEffects } = await import('../../../machines/setup/railpackArchiveEffects.ts');
const { RAILPACK_RECIPE_REF_V1 } = await import(
    '../../../../../../packages/protocol/src/machines/setup/machineRecipeReferenceV1.ts'
);
const railpack = await createRailpackArchiveEffects({ platform: 'darwin' }).observe({
    id: 'install-railpack', kind: 'railpackArchive', version: RAILPACK_RECIPE_REF_V1.revision,
});
assert.equal(railpack.status, 'unsupported');
assert(railpackArchiveLoaded, 'Railpack Setup demand did not reach the archive adapter');
const idleGraphs = [
    ...(idleArchiveModules > 0 ? ['zip-archive'] : []),
    ...(idleHtmlParserModules > 0 ? ['html-parser'] : []),
    ...(idleMachineSecurity ? ['machine-security'] : []),
    ...(idleRailpackArchive ? ['railpack-archive'] : []),
];
process.stdout.write(`${JSON.stringify({
    idleGraphs, idleDaemonModules, idleInferenceDependencies,
    demandedArchiveModules: archiveModules.size,
    demandedHtmlParserModules: htmlParserModules.size,
})}\n`);
assert.deepEqual(idleGraphs, [], 'Idle daemon composition loaded optional demand code');
assert.deepEqual(idleDaemonModules, [], 'Importing the daemon loaded post-admission or on-demand runtimes');
assert.deepEqual(idleInferenceDependencies, [], 'Importing the daemon loaded native inference dependencies');
process.exit(0);
