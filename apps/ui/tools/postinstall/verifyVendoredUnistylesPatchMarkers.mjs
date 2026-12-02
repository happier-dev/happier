import fs from 'node:fs';
import path from 'node:path';

/**
 * Integrity gate for the vendored `react-native-unistyles` web style-release patch.
 *
 * WHY THIS EXISTS
 * The hunks this gate certifies are a performance fix, so losing them fails SILENTLY: every
 * behaviour test still passes and warm Session switches simply get slower again. A retained canvas
 * hides through react-freeze (Suspense), React detaches every ref in the hidden subtree, and upstream
 * Unistyles answered each detach with a Promise chain and, per style whose counter emptied, a
 * `document.querySelector` that always found the still-mounted hidden element. `pnpm patch-commit`
 * regenerates the patch from whatever is in the edit directory, so a regeneration from a partially
 * restored tree drops these hunks with exit 0.
 *
 * WHAT IT PROVES
 * Pure `fs` reads of the INSTALLED package (no `patch(1)`, which Windows does not reliably have):
 * each documented hunk is present in every file a consumer can resolve. Metro web resolves the
 * packaged ESM build (`lib/module`, see the Unistyles rule in `apps/ui/metro.config.js`), CommonJS
 * consumers and the Node harness take `lib/commonjs`, and `src/` is the `react-native`/`source`
 * entry. The vendored patch keeps all three consistent, so all three must carry the fix.
 *
 * LOUD ON UPSTREAM DRIFT
 * A file the gate cannot read fails rather than skips, so an upstream move or rename of the web
 * registry stops the install and a human re-derives the fix (or deletes it, see `removeWhen`).
 */

const REGISTRY_FILES = Object.freeze([
    'src/web/registry.ts',
    'lib/commonjs/web/registry.js',
    'lib/module/web/registry.js',
]);

const SHADOW_REGISTRY_FILES = Object.freeze([
    'src/web/shadowRegistry.ts',
    'lib/commonjs/web/shadowRegistry.js',
    'lib/module/web/shadowRegistry.js',
]);

/** Every installed file a marker is required of. */
export const UNISTYLES_PATCHED_FILES = Object.freeze([...REGISTRY_FILES, ...SHADOW_REGISTRY_FILES]);

const RELEASE_EVIDENCE = 'apps/ui/tools/postinstall/reactNativeUnistylesWebLifecycle.test.mjs (web retained '
    + 'subtree hides and reveals without per-element registry promises or DOM queries: 4000 promise '
    + 'callbacks and 2000 document.querySelector calls for 2000 hidden nodes before, 0 and 0 after); '
    + 'ADEMark-5 cut-74 warm Session switch CPU profile (ShadowRegistry.remove 196 and Registry.remove '
    + '36 self samples); .project/tmp/P03-COLD-OPEN-2/unistyles/handoff/README.md';

const RELEASE_REMOVE_WHEN = 'an upstream react-native-unistyles release (none as of 3.5.3) batches web style '
    + 'releases into one check per commit and skips elements that are still in the document; '
    + 'drafted upstream in .project/tmp/P03-COLD-OPEN-2/unistyles/handoff/upstream-issue.md';

/**
 * One entry per behaviour hunk, with the provenance that lets a future reader decide whether it is
 * still needed. `removeWhen` is the condition under which the hunk should be DELETED rather than
 * carried forward. `files` scopes each entry to the installed files that own that hunk.
 */
export const UNISTYLES_PATCH_MARKERS = Object.freeze([
    {
        id: 'web-release-one-microtask-batch',
        marker: 'queueMicrotask(this.releaseUnusedStyles)',
        minOccurrences: 1,
        files: REGISTRY_FILES,
        defect: 'Registry.remove allocated a Promise and a .then closure for every ref cleanup, and '
            + 'ShadowRegistry.remove chained another on top. Hiding a retained canvas detaches every '
            + 'styled ref, so a large Session paid two promise callbacks per styled element on each '
            + 'warm switch. Releases are now recorded and checked in one microtask per commit.',
        evidence: RELEASE_EVIDENCE,
        removeWhen: RELEASE_REMOVE_WHEN,
    },
    {
        id: 'web-release-skips-mounted-elements',
        marker: 'ref.isConnected && ref.classList.contains(hash)',
        minOccurrences: 1,
        files: REGISTRY_FILES,
        defect: 'When a style counter emptied, the release ran document.querySelector for its class. '
            + 'Suspense hides nodes in place, so for a hidden canvas the query always found the hidden '
            + 'element and removed nothing: one full-document query per distinct style on every hide. '
            + 'An element still in the document with the class now proves the rule is in use without '
            + 'a query; only elements that left the document (or changed class) are looked up.',
        evidence: RELEASE_EVIDENCE,
        removeWhen: RELEASE_REMOVE_WHEN,
    },
    {
        id: 'web-release-disposes-style-listeners',
        marker: 'shadowRegistry.removeStyleListeners(hash)',
        minOccurrences: 1,
        files: REGISTRY_FILES,
        defect: 'Without the promise chain, the registry is the one place that knows a style rule '
            + 'was removed, so it must dispose the dependency listeners ShadowRegistry.addStyles '
            + 'registered for that hash. Losing this call leaks one theme/runtime listener per '
            + 'removed style, and each later theme change recomputes styles nobody renders.',
        evidence: RELEASE_EVIDENCE,
        removeWhen: RELEASE_REMOVE_WHEN,
    },
    {
        id: 'web-remove-without-promise',
        marker: 'removeStyleListeners = ',
        minOccurrences: 1,
        files: SHADOW_REGISTRY_FILES,
        defect: 'ShadowRegistry.remove awaited registry.remove(...).then(...) to dispose listeners. '
            + 'The patched registry returns nothing and calls removeStyleListeners instead, so an '
            + 'unpatched shadow registry against a patched registry would throw on every unmount, '
            + 'and a patched one against an unpatched registry would never dispose listeners.',
        evidence: RELEASE_EVIDENCE,
        removeWhen: RELEASE_REMOVE_WHEN,
    },
]);

/**
 * @param {Readonly<{ packageDir: string }>} params
 * @returns {{ status: 'ok' | 'missing' | 'skipped', reason?: string, missing: Array<{ file: string, id: string, marker: string, found: number, expected: number }>, missingFiles: string[] }}
 */
export function verifyVendoredUnistylesPatchMarkers(params) {
    const packageDir = params.packageDir;
    if (!fs.existsSync(packageDir)) {
        // Not installed (fresh clone, pruned install, or a workspace that does not depend on it).
        // Absence of the package is not a patch-integrity failure.
        return { status: 'skipped', reason: `package not installed at ${packageDir}`, missing: [], missingFiles: [] };
    }

    const missing = [];
    const missingFiles = [];

    for (const file of UNISTYLES_PATCHED_FILES) {
        const filePath = path.join(packageDir, ...file.split('/'));
        if (!fs.existsSync(filePath)) {
            // The package IS installed, so every file the fix lives in must be readable. Answering
            // `ok` for the surviving subset would certify a fix the gate never looked at.
            missingFiles.push(file);
            continue;
        }
        // Windows patch additions can carry CRLF into otherwise LF files. Match the same source
        // lines without relaxing marker text or occurrence counts.
        const contents = fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n');
        for (const entry of UNISTYLES_PATCH_MARKERS) {
            // Scoping is declared per entry, never inferred, so "not found" cannot be silently
            // reinterpreted as "not applicable".
            if (!entry.files.includes(file)) continue;
            const found = countOccurrences(contents, entry.marker);
            if (found < entry.minOccurrences) {
                missing.push({ file, id: entry.id, marker: entry.marker, found, expected: entry.minOccurrences });
            }
        }
    }

    return missing.length > 0 || missingFiles.length > 0
        ? { status: 'missing', missing, missingFiles }
        : { status: 'ok', missing: [], missingFiles: [] };
}

/** @param {ReturnType<typeof verifyVendoredUnistylesPatchMarkers>} result */
export function formatVendoredUnistylesPatchFailure(result) {
    const lines = ['Vendored react-native-unistyles patch is missing web style-release hunks:'];
    for (const file of result.missingFiles ?? []) {
        lines.push(`  - ${file}: file absent, so its hunks could not be certified (did upstream move the web registry?)`);
    }
    for (const item of result.missing) {
        const entry = UNISTYLES_PATCH_MARKERS.find((candidate) => candidate.id === item.id);
        lines.push(`  - ${item.file}: ${item.id} (found ${item.found}, expected >= ${item.expected})`);
        if (entry) lines.push(`      ${entry.defect}`);
        if (entry) lines.push(`      evidence: ${entry.evidence}`);
        if (entry) lines.push(`      remove when: ${entry.removeWhen}`);
    }
    lines.push('');
    lines.push('This usually means the patch was regenerated against a partially-restored edit directory.');
    lines.push('Do NOT hand-edit the .patch file. Restore the hunks in a pnpm patch edit directory, then commit:');
    lines.push('  pnpm patch react-native-unistyles@3.5.3 --edit-dir <dir>; pnpm patch-commit <dir>');
    return lines.join('\n');
}

/** @param {string} haystack @param {string} needle */
function countOccurrences(haystack, needle) {
    let count = 0;
    let index = haystack.indexOf(needle);
    while (index !== -1) {
        count += 1;
        index = haystack.indexOf(needle, index + needle.length);
    }
    return count;
}
