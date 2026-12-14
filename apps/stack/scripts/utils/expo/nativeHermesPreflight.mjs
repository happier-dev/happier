import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire, SourceMap } from 'node:module';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { writeJsonAtomic } from '../fs/json.mjs';
import { withJsonOwnerFileLock } from '../proc/jsonOwnerFileLock.mjs';
import { runCapture } from '../proc/proc.mjs';

const hermescForHost = {
  darwin: 'osx-bin/hermesc',
  linux: 'linux64-bin/hermesc',
  win32: 'win64-bin/hermesc.exe',
};

function resolveHermesc(projectDir) {
  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const reactNativeRequire = createRequire(projectRequire.resolve('react-native/package.json'));
  return join(dirname(reactNativeRequire.resolve('hermes-compiler/package.json')),
    'hermesc', hermescForHost[process.platform]);
}

async function digestFile(path, signal) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path, { signal })) hash.update(chunk);
  return hash.digest('hex');
}

async function requestMetro(url, signal, headers) {
  const response = await fetch(url, { signal, headers, redirect: 'error' });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Metro returned HTTP ${response.status} for ${url.pathname}`);
  }
  return response;
}

async function readBundleUrl(origin, platform, signal) {
  const request = new URL('/', origin);
  request.searchParams.set('platform', platform);
  const manifest = await requestMetro(request, signal, {
    accept: 'application/expo+json, application/json',
    'expo-platform': platform,
  });
  const url = new URL((await manifest.json()).launchAsset?.url, origin);
  if (!/^https?:$/.test(url.protocol) || !url.pathname.endsWith('.bundle')
    || url.searchParams.get('platform') !== platform) {
    throw new Error(`Metro did not advertise a ${platform} JavaScript bundle`);
  }
  // Expo can advertise the LAN or tailnet address. Read that exact route
  // through this owner's local listener and never follow a manifest host.
  return new URL(url.pathname + url.search, origin);
}

async function compileBundle({ compiler, input, workDir, bundle, platform, signal }) {
  try {
    await runCapture(compiler, ['-w', '-emit-binary', '-out', join(workDir, 'native.hbc'), input], { signal });
  } catch (error) {
    signal?.throwIfAborted();
    const position = String(error.err || error.message).match(/^.*:(\d+):(\d+):\s*error:\s*([^\r\n]+)/mu);
    if (!position) throw error;
    const [, generatedLine, generatedColumn, detail] = position;
    const line = Number(generatedLine);
    const column = Number(generatedColumn);
    const mapUrl = new URL(bundle);
    mapUrl.pathname = mapUrl.pathname.replace(/\.bundle$/, '.map');
    let modulePath = null;
    try {
      const map = new SourceMap(await (await requestMetro(mapUrl, signal)).json());
      modulePath = map.findEntry(line - 1, column - 1).originalSource ?? null;
    } catch (sourceMapError) {
      signal?.throwIfAborted();
      const refusal = new Error(`Hermes rejected the ${platform} bundle at ${line}:${column}: ${detail}. Metro source map: ${sourceMapError.message}`);
      throw Object.assign(refusal, { code: 'EHERMESBUNDLE', retryable: false, platform, line, column, modulePath });
    }
    const module = modulePath || bundle.pathname;
    const refusal = new Error(`Hermes rejected the ${platform} bundle at ${line}:${column} (${module}): ${detail}`);
    throw Object.assign(refusal, { code: 'EHERMESBUNDLE', retryable: false, platform, line, column, modulePath });
  }
}

/** Check the actual JavaScript downloaded by native clients before publishing readiness. */
export async function preflightNativeHermes({ port, projectDir, stateDir, signal }) {
  const compiler = resolveHermesc(projectDir);
  const compilerIdentity = await digestFile(compiler, signal);
  const cacheDir = join(stateDir, 'native-hermes');
  await mkdir(cacheDir, { recursive: true });
  const origin = `http://127.0.0.1:${port}`;
  const workDir = await mkdtemp(join(cacheDir, 'check-'));
  try {
    for (const platform of ['ios', 'android']) {
      const bundle = await readBundleUrl(origin, platform, signal);
      const response = await requestMetro(bundle, signal);
      const input = join(workDir, 'native.js');
      await pipeline(response.body, createWriteStream(input), { signal });
      const digest = await digestFile(input, signal);
      const record = join(cacheDir, `${compilerIdentity}-${digest}.json`);
      const readCheck = () => readFile(record, 'utf8').catch(error => {
          if (error.code !== 'ENOENT') throw error;
          return null;
      });
      if (await readCheck() !== null) continue;
      await withJsonOwnerFileLock(async () => {
        if (await readCheck() !== null) return;
        await compileBundle({ compiler, input, workDir, bundle, platform, signal });
        await writeJsonAtomic(record, { compilerIdentity, digest });
      }, { lockPath: record + '.lock', signal, errorLabel: 'native Hermes bundle check' });
    }
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}
