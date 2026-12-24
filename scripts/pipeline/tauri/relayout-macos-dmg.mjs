// @ts-check

// Apply the installer layout to Tauri's headless DMG before notarization.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { runCodesignWithRetry } from '../release/notarize-standalone-binary.mjs';

/**
 * @param {string} dir
 * @returns {string[]}
 */
function walkFiles(dir) {
  /** @type {string[]} */
  const out = [];
  if (!fs.existsSync(dir)) return out;
  /** @type {string[]} */
  const stack = [dir];
  while (stack.length > 0) {
    const current = /** @type {string} */ (stack.pop());
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        // An .app bundle never contains the DMG; skip its (large) tree.
        if (!entry.name.endsWith('.app')) stack.push(full);
      } else {
        out.push(full);
      }
    }
  }
  return out;
}

/**
 * The DMG Tauri wrote: `<target>/…/release/bundle/dmg/*.dmg`.
 *
 * @param {string[]} files
 * @returns {string | null}
 */
export function pickBundledDmg(files) {
  const candidates = files
    .filter((p) => {
      const norm = p.replaceAll(path.sep, '/');
      return norm.includes('/release/bundle/') && norm.toLowerCase().endsWith('.dmg') && !norm.includes('/rw.');
    })
    .sort((a, b) => a.localeCompare(b));
  return candidates[0] ?? null;
}

/**
 * @param {{ dryRun: boolean }} opts
 * @param {string} cmd
 * @param {string[]} args
 * @param {{ stdio?: any; env?: NodeJS.ProcessEnv }} [extra]
 * @returns {string}
 */
function run(opts, cmd, args, extra = {}) {
  if (opts.dryRun) {
    console.log(`[dry-run] ${cmd} ${args.join(' ')}`);
    return '';
  }
  return String(
    execFileSync(cmd, args, {
      stdio: extra.stdio ?? ['ignore', 'pipe', 'inherit'],
      env: extra.env ?? process.env,
      timeout: 10 * 60_000,
    }) ?? '',
  );
}

function main() {
  const { values } = parseArgs({
    options: {
      'ui-dir': { type: 'string', default: 'apps/ui' },
      'tauri-target': { type: 'string', default: '' },
      'dry-run': { type: 'boolean', default: false },
    },
    allowPositionals: false,
  });
  const opts = { dryRun: values['dry-run'] === true };

  if (process.platform !== 'darwin') throw new Error('relayout-macos-dmg must run on macOS.');

  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  const uiDir = path.resolve(repoRoot, String(values['ui-dir']));
  const tauriDir = path.join(uiDir, 'src-tauri');
  const config = JSON.parse(fs.readFileSync(path.join(tauriDir, 'tauri.conf.json'), 'utf8'));
  const dmgConfig = config?.bundle?.macOS?.dmg;
  if (!dmgConfig?.windowSize || !dmgConfig?.appPosition || !dmgConfig?.applicationFolderPosition) {
    throw new Error('tauri.conf.json bundle.macOS.dmg must define windowSize, appPosition and applicationFolderPosition.');
  }

  const targetDir = path.join(tauriDir, 'target', String(values['tauri-target']));
  const dmgPath = opts.dryRun
    ? path.join(targetDir, 'release', 'bundle', 'dmg', 'DRY_RUN.dmg')
    : pickBundledDmg(walkFiles(targetDir));
  if (!dmgPath) {
    console.log('No bundled DMG found; nothing to re-lay-out.');
    return;
  }
  console.log(`Re-laying-out ${dmgPath}`);

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'happier-dmg-relayout-'));
  const rwPath = path.join(work, 'rw.dmg');
  const outPath = path.join(work, 'out.dmg');
  const mountPoint = path.join(work, 'volume');
  const dependencies = path.join(work, 'python');
  const requirements = fileURLToPath(new URL('./dmg-layout-requirements.txt', import.meta.url));
  const writer = fileURLToPath(new URL('./write-dmg-layout.py', import.meta.url));
  let mounted = false;
  try {
    run(opts, 'python3', [
      '-I', '-m', 'pip', '--isolated', '--disable-pip-version-check', 'install',
      '--index-url', 'https://pypi.org/simple', '--require-hashes', '--only-binary=:all:', '--no-deps',
      '--target', dependencies, '-r', requirements,
    ]);
    if (!opts.dryRun) fs.mkdirSync(mountPoint);
    run(opts, 'hdiutil', [
      'convert', dmgPath, '-format', 'UDRW', '-o', rwPath,
    ]);
    run(opts, 'hdiutil', [
      'attach', rwPath, '-readwrite', '-noverify', '-noautoopen', '-nobrowse', '-mountpoint', mountPoint,
    ]);
    mounted = true;
    let layoutFailed = false;
    try {
      run(opts, 'python3', ['-I', writer, mountPoint, JSON.stringify(dmgConfig), dependencies]);
      if (!opts.dryRun) fs.rmSync(path.join(mountPoint, '.fseventsd'), { recursive: true, force: true });
    } catch (error) {
      layoutFailed = true;
      throw error;
    } finally {
      try {
        try {
          run(opts, 'hdiutil', ['detach', mountPoint]);
        } catch {
          run(opts, 'hdiutil', ['detach', mountPoint, '-force']);
        }
        mounted = false;
      } catch (error) {
        if (!layoutFailed) throw error;
        console.warn('DMG detach failed:', error);
      }
    }

    run(opts, 'hdiutil', ['convert', rwPath, '-format', 'UDZO', '-imagekey', 'zlib-level=9', '-o', outPath]);
    if (!opts.dryRun) fs.copyFileSync(outPath, dmgPath);
  } finally {
    if (!mounted) {
      try {
        fs.rmSync(work, { recursive: true, force: true });
      } catch (error) {
        console.warn('DMG temporary directory cleanup failed:', error);
      }
    }
  }

  const identity = String(process.env.APPLE_SIGNING_IDENTITY ?? '').trim();
  if (identity && identity !== '-') {
    const signCommand = ['--force', '--sign', identity, '--timestamp', dmgPath];
    if (opts.dryRun) {
      run(opts, 'codesign', signCommand);
    } else {
      runCodesignWithRetry(['codesign', signCommand], {
        attempts: 2,
        retryDelayMs: 0,
        missingTimestampOnly: true,
      });
    }
    run(opts, 'codesign', ['--verify', '--strict', '--verbose=2', dmgPath], { stdio: ['ignore', 'inherit', 'inherit'] });
  } else {
    console.log('No APPLE_SIGNING_IDENTITY: DMG left unsigned (Tauri did not sign it either).');
  }

  console.log(`DMG layout saved: ${dmgPath}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
