import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
    UNISTYLES_PATCHED_FILES,
    UNISTYLES_PATCH_MARKERS,
    formatVendoredUnistylesPatchFailure,
    verifyVendoredUnistylesPatchMarkers,
} from './verifyVendoredUnistylesPatchMarkers.mjs';

const UI_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * Locate the package the way the runtime does. The only test that touches REAL bytes skips when it
 * cannot find the package, so a stale hard-coded path would turn this gate permanently green.
 */
function resolveInstalledPackageDir() {
    try {
        return path.dirname(createRequire(import.meta.url).resolve('react-native-unistyles/package.json'));
    } catch {
        return path.join(UI_DIR, 'node_modules', 'react-native-unistyles');
    }
}

const INSTALLED_PACKAGE_DIR = resolveInstalledPackageDir();

/**
 * A stand-in package whose files contain every marker scoped to them, repeated to its own
 * `minOccurrences`, so the tests below measure the gate rather than the generator.
 */
function createFakePackage(options) {
    const omit = new Set(options?.omitMarkerIds ?? []);
    const onlyFiles = options?.onlyFiles ?? UNISTYLES_PATCHED_FILES;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unistyles-patch-markers-'));
    for (const file of onlyFiles) {
        const body = UNISTYLES_PATCH_MARKERS
            .filter((entry) => !omit.has(entry.id))
            .filter((entry) => entry.files.includes(file))
            .flatMap((entry) => Array.from({ length: entry.minOccurrences }, () => `// ${entry.marker}`))
            .join('\n');
        const filePath = path.join(dir, ...file.split('/'));
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.writeFileSync(filePath, `${body}\n`, 'utf8');
    }
    return dir;
}

test('reports ok when every documented marker is present in every file that owns it', () => {
    const result = verifyVendoredUnistylesPatchMarkers({ packageDir: createFakePackage() });
    assert.equal(result.status, 'ok');
    assert.deepEqual(result.missing, []);
    assert.deepEqual(result.missingFiles, []);
});

test('DISCRIMINATES: a dropped hunk fails in every build that owns it, and names the defect', () => {
    const result = verifyVendoredUnistylesPatchMarkers({
        packageDir: createFakePackage({ omitMarkerIds: ['web-release-skips-mounted-elements'] }),
    });
    assert.equal(result.status, 'missing');
    assert.deepEqual(
        result.missing.map((item) => item.file).sort(),
        ['lib/commonjs/web/registry.js', 'lib/module/web/registry.js', 'src/web/registry.ts'],
    );
    const message = formatVendoredUnistylesPatchFailure(result);
    assert.match(message, /web-release-skips-mounted-elements/);
    // A cold reader gets the consequence, the deletion condition and the recovery command.
    assert.match(message, /querySelector/);
    assert.match(message, /remove when: an upstream react-native-unistyles release/);
    assert.match(message, /pnpm patch react-native-unistyles@3\.5\.3/);
});

test('DISCRIMINATES: each documented marker is independently load-bearing', () => {
    for (const entry of UNISTYLES_PATCH_MARKERS) {
        const result = verifyVendoredUnistylesPatchMarkers({ packageDir: createFakePackage({ omitMarkerIds: [entry.id] }) });
        assert.equal(result.status, 'missing', `omitting ${entry.id} must fail the gate`);
        assert.ok(result.missing.every((item) => item.id === entry.id), `omitting ${entry.id} must not implicate another marker`);
        assert.deepEqual(result.missing.map((item) => item.file).sort(), [...entry.files].sort());
    }
});

test('DISCRIMINATES: the unpatched 3.5.3 web registry fails the gate', () => {
    // Upstream's release path, verbatim in shape: a Promise per call and a query per emptied style.
    const dir = createFakePackage();
    const upstreamRemove = [
        'remove = (ref, hash) => {',
        '    const stylesCounter = this.stylesCounter.get(hash) ?? new Set()',
        '    stylesCounter.delete(ref)',
        '    if (stylesCounter.size === 0) {',
        '        this.stylesCounter.delete(hash)',
        '        return Promise.resolve().then(() => {',
        '            if (document.querySelector(`.${hash}`)) return false',
        '            this.css.remove(hash)',
        '            this.stylesCache.delete(hash)',
        '            return true',
        '        })',
        '    }',
        '    return Promise.resolve(false)',
        '}',
    ].join('\n');
    for (const file of ['src/web/registry.ts', 'lib/commonjs/web/registry.js', 'lib/module/web/registry.js']) {
        fs.writeFileSync(path.join(dir, ...file.split('/')), upstreamRemove);
    }
    const result = verifyVendoredUnistylesPatchMarkers({ packageDir: dir });
    assert.equal(result.status, 'missing');
    assert.deepEqual(
        [...new Set(result.missing.map((item) => item.id))].sort(),
        ['web-release-disposes-style-listeners', 'web-release-one-microtask-batch', 'web-release-skips-mounted-elements'],
    );
});

test('skips rather than fails when the package is absent', () => {
    const result = verifyVendoredUnistylesPatchMarkers({
        packageDir: path.join(os.tmpdir(), 'unistyles-patch-markers-does-not-exist'),
    });
    assert.equal(result.status, 'skipped');
    assert.deepEqual(result.missing, []);
});

test('DISCRIMINATES: an installed package missing a patched file fails loudly rather than skipping it', () => {
    // An upstream move of the web registry must stop the install so a human re-derives the fix.
    const result = verifyVendoredUnistylesPatchMarkers({
        packageDir: createFakePackage({ onlyFiles: ['src/web/registry.ts', 'src/web/shadowRegistry.ts'] }),
    });
    assert.equal(result.status, 'missing');
    assert.deepEqual(result.missingFiles, UNISTYLES_PATCHED_FILES.filter((file) => !file.startsWith('src/')));
    assert.deepEqual(result.missing, []);
    assert.match(formatVendoredUnistylesPatchFailure(result), /lib\/module\/web\/registry\.js: file absent/);
});

test('no marker is a substring of another, so one hunk cannot mask another', () => {
    for (const outer of UNISTYLES_PATCH_MARKERS) {
        for (const inner of UNISTYLES_PATCH_MARKERS) {
            if (outer.id === inner.id) continue;
            assert.ok(!outer.marker.includes(inner.marker), `marker for ${outer.id} contains the marker for ${inner.id}`);
        }
    }
});

test('every documented marker carries the provenance a future reader needs', () => {
    for (const entry of UNISTYLES_PATCH_MARKERS) {
        assert.ok(entry.defect.length > 80, `${entry.id} needs a real defect description`);
        assert.ok(entry.evidence.includes('.project/'), `${entry.id} needs an evidence pointer`);
        assert.ok(entry.removeWhen.length > 20, `${entry.id} needs a deletion condition`);
        assert.ok(entry.files.length > 0 && entry.files.every((file) => UNISTYLES_PATCHED_FILES.includes(file)));
    }
});

test('the INSTALLED package still carries every hunk', (t) => {
    const result = verifyVendoredUnistylesPatchMarkers({ packageDir: INSTALLED_PACKAGE_DIR });
    if (result.status === 'skipped') {
        t.skip(result.reason);
        return;
    }
    assert.equal(result.status, 'ok', formatVendoredUnistylesPatchFailure(result));
});

test('installed files accept Windows line endings without accepting a missing hunk', (t) => {
    const installed = verifyVendoredUnistylesPatchMarkers({ packageDir: INSTALLED_PACKAGE_DIR });
    if (installed.status === 'skipped') {
        t.skip(installed.reason);
        return;
    }
    assert.equal(installed.status, 'ok', formatVendoredUnistylesPatchFailure(installed));

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unistyles-patch-line-endings-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const files = UNISTYLES_PATCHED_FILES.map((file) => ({
        file,
        contents: fs.readFileSync(path.join(INSTALLED_PACKAGE_DIR, ...file.split('/')), 'utf8').replace(/\r\n/g, '\n'),
    }));
    const write = (transform) => {
        for (const { file, contents } of files) {
            const filePath = path.join(dir, ...file.split('/'));
            fs.mkdirSync(path.dirname(filePath), { recursive: true });
            fs.writeFileSync(filePath, transform(contents, file));
        }
    };

    write((contents) => contents.replace(/\n/g, '\r\n'));
    const crlf = verifyVendoredUnistylesPatchMarkers({ packageDir: dir });
    assert.equal(crlf.status, 'ok', formatVendoredUnistylesPatchFailure(crlf));

    // Removing the real connected-element check from installed code must fail in all three builds.
    const check = 'ref.isConnected && ref.classList.contains(hash)';
    write((contents) => contents.replaceAll(check, 'false').replace(/\n/g, '\r\n'));
    const dropped = verifyVendoredUnistylesPatchMarkers({ packageDir: dir });
    assert.equal(dropped.status, 'missing');
    assert.deepEqual(
        dropped.missing.map((item) => ({ file: item.file, id: item.id, found: item.found })),
        ['src/web/registry.ts', 'lib/commonjs/web/registry.js', 'lib/module/web/registry.js']
            .map((file) => ({ file, id: 'web-release-skips-mounted-elements', found: 0 })),
    );
});
