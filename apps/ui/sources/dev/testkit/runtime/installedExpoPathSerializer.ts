import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { transform } from 'esbuild';

/** Evaluate a published SDK module while replacing only the supplied external ports. */
export async function evaluateInstalledExpoModule(path: string, overrides: Readonly<Record<string, unknown>>) {
    const module: { exports: Record<string, unknown> } = { exports: {} };
    const sdkRequire = createRequire(path);
    const { code } = await transform(await readFile(path, 'utf8'), { loader: 'js', format: 'cjs' });
    new Function('exports', 'require', 'module', '__filename', '__dirname', code)(module.exports,
        (id: string) => Object.hasOwn(overrides, id) ? overrides[id] : sdkRequire(id), module, path, dirname(path));
    return module.exports;
}

/** Loads the installed SDK's real serializer without its unrelated native entrypoint. */
export async function loadInstalledExpoPathSerializer() {
    const require = createRequire(import.meta.url);
    // SDK58's serializer and validator are pure modules and require no native entrypoint.
    return evaluateInstalledExpoModule(require.resolve('expo-router/build/fork/getPathFromState'), {});
}
