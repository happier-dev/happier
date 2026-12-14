import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const stageTool = new URL('../../../../ui/tools/voice/webVadAssets.cjs', import.meta.url);
export const compiledWebVadFixture = 'export class MicVAD {}\n';
export const webVadModelFixture = 'silero model fixture\n';

/** Use the real UI staging tool with small stand-ins for the vendor packages and compiler process. */
export function prepareWebVadDependencyFixture(uiDir) {
  const tool = join(uiDir, 'tools', 'voice', 'webVadAssets.cjs');
  const modules = join(uiDir, 'node_modules');
  const vad = join(modules, '@ricky0123', 'vad-web');
  const ort = join(modules, 'onnxruntime-web');
  const compiler = join(modules, 'esbuild');
  for (const dir of [dirname(tool), join(vad, 'dist'), join(ort, 'dist'), compiler]) {
    mkdirSync(dir, { recursive: true });
  }
  copyFileSync(stageTool, tool);
  writeFileSync(join(vad, 'package.json'), JSON.stringify({ version: '0.0.31', main: './dist/index.js' }));
  writeFileSync(join(vad, 'dist', 'index.js'), 'module.exports = {};');
  writeFileSync(join(vad, 'dist', 'real-time-vad.js'), 'module.exports = {};');
  writeFileSync(join(vad, 'dist', 'silero_vad_v5.onnx'), webVadModelFixture);
  writeFileSync(join(vad, 'dist', 'vad.worklet.bundle.min.js'), '/* worklet fixture */');
  const ortModule = 'ort-wasm-simd-threaded.mjs';
  const ortWasm = 'ort-wasm-simd-threaded.wasm';
  writeFileSync(join(ort, 'package.json'), JSON.stringify({ version: '1.24.3', exports: {
    [`./${ortModule}`]: `./dist/${ortModule}`,
    [`./${ortWasm}`]: `./dist/${ortWasm}`,
  } }));
  writeFileSync(join(ort, 'dist', ortModule), 'export {};');
  writeFileSync(join(ort, 'dist', ortWasm), Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]));
  writeFileSync(join(compiler, 'package.json'), JSON.stringify({ version: '0.28.2', main: './index.js' }));
  writeFileSync(join(compiler, 'index.js'), `exports.build = async () => ({
    outputFiles: [{ contents: Buffer.from(${JSON.stringify(compiledWebVadFixture)}) }],
    metafile: { inputs: { 'node_modules/onnxruntime-web/dist/ort.wasm.min.mjs': {} } },
  });`);
  return createRequire(tool)(tool).resolveWebVadAssetDirectory();
}
