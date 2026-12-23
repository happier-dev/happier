import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { findUiInstalledPackageDirs } from './installedPackageDirs.mjs';

// Expo serves these files directly. The editor keeps its editable fallback
// when Monaco is unavailable, including in installs that omit web assets.
export function vendorMonaco({ expoAppDir, refresh = false }) {
  const output = join(expoAppDir, 'public', 'monaco', 'vs');
  if (!refresh && existsSync(join(output, 'loader.js'))) return;

  try {
    const [monacoPackage] = findUiInstalledPackageDirs('monaco-editor', { uiPackageDir: expoAppDir });
    if (!monacoPackage) return;
    const source = join(monacoPackage, 'min', 'vs');
    if (!existsSync(source)) return;
    mkdirSync(dirname(output), { recursive: true });
    cpSync(source, output, { recursive: true, force: true });
  } catch {
    // Monaco remains optional, as in normal UI postinstall.
  }
}
