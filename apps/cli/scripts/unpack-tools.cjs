#!/usr/bin/env node

/**
 * Unpacks platform-specific binaries from compressed archives.
 * This script extracts the necessary tools for the current platform.
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const os = require('os');
const crypto = require('crypto');

const TOOL_ARCHIVE_MANIFEST = [
    { tool: 'difftastic', platformDir: 'arm64-darwin', archiveName: 'difftastic-arm64-darwin.tar.gz', archiveType: 'tar.gz', binaryName: 'difft', version: '0', licenseName: 'difftastic-LICENSE' },
    { tool: 'difftastic', platformDir: 'x64-darwin', archiveName: 'difftastic-x64-darwin.tar.gz', archiveType: 'tar.gz', binaryName: 'difft', version: '0', licenseName: 'difftastic-LICENSE' },
    { tool: 'difftastic', platformDir: 'arm64-linux', archiveName: 'difftastic-arm64-linux.tar.gz', archiveType: 'tar.gz', binaryName: 'difft', version: '0', licenseName: 'difftastic-LICENSE' },
    { tool: 'difftastic', platformDir: 'x64-linux', archiveName: 'difftastic-x64-linux.tar.gz', archiveType: 'tar.gz', binaryName: 'difft', version: '0', licenseName: 'difftastic-LICENSE' },
    { tool: 'difftastic', platformDir: 'x64-win32', archiveName: 'difftastic-x64-win32.tar.gz', archiveType: 'tar.gz', binaryName: 'difft.exe', version: '0', licenseName: 'difftastic-LICENSE' },
    { tool: 'ripgrep', platformDir: 'arm64-darwin', archiveName: 'ripgrep-arm64-darwin.tar.gz', archiveType: 'tar.gz', binaryName: 'rg', version: '0', licenseName: 'ripgrep-LICENSE' },
    { tool: 'ripgrep', platformDir: 'x64-darwin', archiveName: 'ripgrep-x64-darwin.tar.gz', archiveType: 'tar.gz', binaryName: 'rg', version: '0', licenseName: 'ripgrep-LICENSE' },
    { tool: 'ripgrep', platformDir: 'arm64-linux', archiveName: 'ripgrep-arm64-linux.tar.gz', archiveType: 'tar.gz', binaryName: 'rg', version: '0', licenseName: 'ripgrep-LICENSE' },
    { tool: 'ripgrep', platformDir: 'x64-linux', archiveName: 'ripgrep-x64-linux.tar.gz', archiveType: 'tar.gz', binaryName: 'rg', version: '0', licenseName: 'ripgrep-LICENSE' },
    { tool: 'ripgrep', platformDir: 'x64-win32', archiveName: 'ripgrep-x64-win32.tar.gz', archiveType: 'tar.gz', binaryName: 'rg.exe', version: '0', licenseName: 'ripgrep-LICENSE' },
    { tool: 'zellij', platformDir: 'arm64-darwin', archiveName: 'zellij-no-web-aarch64-apple-darwin.tar.gz', archiveType: 'tar.gz', binaryName: 'zellij', version: '0.44.3', licenseName: 'zellij-LICENSE' },
    { tool: 'zellij', platformDir: 'x64-darwin', archiveName: 'zellij-no-web-x86_64-apple-darwin.tar.gz', archiveType: 'tar.gz', binaryName: 'zellij', version: '0.44.3', licenseName: 'zellij-LICENSE' },
    { tool: 'zellij', platformDir: 'arm64-linux', archiveName: 'zellij-no-web-aarch64-unknown-linux-musl.tar.gz', archiveType: 'tar.gz', binaryName: 'zellij', version: '0.44.3', licenseName: 'zellij-LICENSE' },
    { tool: 'zellij', platformDir: 'x64-linux', archiveName: 'zellij-no-web-x86_64-unknown-linux-musl.tar.gz', archiveType: 'tar.gz', binaryName: 'zellij', version: '0.44.3', licenseName: 'zellij-LICENSE' },
    { tool: 'zellij', platformDir: 'x64-win32', archiveName: 'zellij-no-web-x86_64-pc-windows-msvc.zip', archiveType: 'zip', binaryName: 'zellij.exe', version: '0.44.3', licenseName: 'zellij-LICENSE' },
];

const VERSION_MARKER_NAME = '.happier-tools-manifest.json';
const TOOL_CHECKSUM_MANIFEST_NAME = 'checksums.sha256';
const RUNTIME_ASSET_CHECKSUM_MANIFEST_NAME = 'checksums.runtime-assets.sha256';
const ARCHIVE_CHECKSUM_MANIFEST_NAMES = Object.freeze([
    TOOL_CHECKSUM_MANIFEST_NAME,
    RUNTIME_ASSET_CHECKSUM_MANIFEST_NAME,
]);

const CLI_RUNTIME_ASSET_MANAGED_PROVIDER_REFS = Object.freeze({
    'cliproxyapi-managed': Object.freeze({
        pluginId: 'happier.provider.cliproxyapi',
        providerId: 'cliproxyapi',
    }),
});

// These generated archives have a separate checksum inventory from the checked-in tools.
const PACKAGED_RUNTIME_ASSETS = {
    'cliproxyapi-managed': {
        executable: 'happier-cliproxyapi-managed',
        licenseNames: ['CLIProxyAPI-LICENSE', 'CLIProxyAPI-THIRD-PARTY-NOTICES'],
        managedProviderRef: CLI_RUNTIME_ASSET_MANAGED_PROVIDER_REFS['cliproxyapi-managed'],
    },
    'process-custody': {
        executable: 'happier-process-custody',
        licenseNames: [],
    },
};

const CLI_RUNTIME_ASSET_ARCHIVE_MANIFEST = [...new Set(TOOL_ARCHIVE_MANIFEST.map((entry) => entry.platformDir))]
    .flatMap((platformDir) => Object.entries(PACKAGED_RUNTIME_ASSETS).map(([asset, spec]) => {
        const binaryName = platformDir.endsWith('-win32') ? `${spec.executable}.exe` : spec.executable;
        return Object.freeze({
            asset,
            platformDir,
            archiveName: `${spec.executable}-${platformDir}.tar.gz`,
            archiveType: 'tar.gz',
            binaryName,
            version: '1',
            licenseNames: Object.freeze(spec.licenseNames),
            ...(spec.managedProviderRef ? {
                managedProviderRef: spec.managedProviderRef,
                runtimeAssetRelativePath: `tools/unpacked/${binaryName}`,
            } : {}),
        });
    }));

function isCliRuntimeAssetArchiveName(name) {
    return Object.values(PACKAGED_RUNTIME_ASSETS).some((spec) => name.startsWith(`${spec.executable}-`));
}

/**
 * Get the platform-specific directory name.
 */
function getPlatformDir() {
    const platform = os.platform();
    const arch = os.arch();

    if (platform === 'darwin') {
        if (arch === 'arm64') return 'arm64-darwin';
        if (arch === 'x64') return 'x64-darwin';
    } else if (platform === 'linux') {
        if (arch === 'arm64') return 'arm64-linux';
        if (arch === 'x64') return 'x64-linux';
    } else if (platform === 'win32') {
        if (arch === 'x64') return 'x64-win32';
    }

    throw new Error(`Unsupported platform: ${arch}-${platform}`);
}

/**
 * Get the root tools directory.
 */
function getToolsDir() {
    const scriptDir = __dirname;
    return path.resolve(scriptDir, '..', 'tools');
}

function getToolArchiveManifest() {
    return TOOL_ARCHIVE_MANIFEST.map((entry) => ({ ...entry }));
}

function getManifestForPlatform(platformDir, tools) {
    const entries = TOOL_ARCHIVE_MANIFEST.filter((entry) => entry.platformDir === platformDir);
    if (!tools) return entries;
    for (const tool of tools) {
        if (!entries.some((entry) => entry.tool === tool)) throw new Error(`Unsupported tool ${tool} for platform: ${platformDir}`);
    }
    return entries.filter((entry) => tools.includes(entry.tool));
}

function getNpmCliRuntimeAssetArchiveManifest() {
    return getCliRuntimeAssetArchiveManifest().filter((entry) => entry.asset === 'process-custody');
}

function getCliRuntimeAssetArchiveManifest() {
    return CLI_RUNTIME_ASSET_ARCHIVE_MANIFEST.map((entry) => ({ ...entry }));
}

/**
 * The archive inventory has two producers and one reader. `checksums.sha256`
 * records the committed third-party developer tools; `checksums.runtime-assets.sha256`
 * records first-party runtime assets the publication pipeline builds, so those
 * generated bytes never have to be committed or leave the release worktree
 * dirty. Duplicate names across the two files are an incoherent publication.
 */
function readArchiveChecksums(archivesDir) {
    const merged = new Map();
    for (const manifestName of ARCHIVE_CHECKSUM_MANIFEST_NAMES) {
        const manifestPath = path.join(archivesDir, manifestName);
        if (!fs.existsSync(manifestPath)) continue;
        for (const [archiveName, checksum] of readChecksumManifest(manifestPath)) {
            if (merged.has(archiveName)) {
                throw new Error(`Duplicate checksum entry across archive inventories: ${archiveName}`);
            }
            merged.set(archiveName, checksum);
        }
    }
    return merged;
}

/**
 * A Session in a Linux container needs the Linux helper of that container's architecture, whatever
 * this computer runs. The Linux archives already hold these static programs; the daemon reads them from `targets/`.
 */
function resolveSessionTargetHelpers(archivesDir, checksums) {
    return CLI_RUNTIME_ASSET_ARCHIVE_MANIFEST
        .filter((entry) => entry.asset === 'process-custody' && entry.platformDir.endsWith('-linux')
            && (checksums.has(entry.archiveName) || fs.existsSync(path.join(archivesDir, entry.archiveName))))
        .map((entry) => {
            const target = `linux-${entry.platformDir.split('-')[0]}`;
            return {
                ...entry,
                asset: `${entry.asset}.${target}`,
                archiveBinaryName: entry.binaryName,
                binaryName: `targets/${entry.binaryName}.${target}`,
            };
        });
}

/**
 * Runtime-asset leaves this distribution actually shipped for `platformDir`.
 * Staging is decided by the canonical archive inventory, never by guessing at
 * file presence, so a staged-but-corrupt archive still fails closed downstream.
 */
function resolveUnpackEntries(archivesDir, platformDir, tools, checksums) {
    const platformTools = getManifestForPlatform(platformDir, tools);
    const runtimeAssets = tools ? [] : CLI_RUNTIME_ASSET_ARCHIVE_MANIFEST.filter((entry) => (
        entry.platformDir === platformDir
        && (checksums.has(entry.archiveName) || fs.existsSync(path.join(archivesDir, entry.archiveName)))
    ));
    const bundledTools = !tools
        && !fs.existsSync(path.join(archivesDir, TOOL_CHECKSUM_MANIFEST_NAME))
        && fs.existsSync(path.join(archivesDir, RUNTIME_ASSET_CHECKSUM_MANIFEST_NAME))
        ? platformTools.filter((entry) => fs.existsSync(path.join(archivesDir, entry.archiveName)))
        : platformTools;
    return [...bundledTools, ...runtimeAssets, ...(tools ? [] : resolveSessionTargetHelpers(archivesDir, checksums))];
}

function manifestEntryKey(entry) {
    return entry.tool ?? entry.asset;
}

function readVersionMarker(unpackedPath) {
    const markerPath = path.join(unpackedPath, VERSION_MARKER_NAME);
    if (!fs.existsSync(markerPath)) return null;
    try {
        return JSON.parse(fs.readFileSync(markerPath, 'utf8'));
    } catch {
        return null;
    }
}

function expectedFilesForEntry(entry) {
    return [
        entry.binaryName,
        ...(entry.licenseName ? [entry.licenseName] : []),
        ...(entry.licenseNames || []),
    ];
}

/**
 * Check if tools are already unpacked for the requested platform.
 */
function areToolsUnpacked(toolsDir, platformDir = getPlatformDir(), tools) {
    const unpackedPath = path.join(toolsDir, 'unpacked');
    if (!fs.existsSync(unpackedPath)) return false;
    const archivesDir = path.join(toolsDir, 'archives');
    const entries = resolveUnpackEntries(archivesDir, platformDir, tools, readArchiveChecksums(archivesDir));
    return hasUnpackedEntries(unpackedPath, platformDir, entries);
}

function hasUnpackedEntries(unpackedPath, platformDir, entries) {
    const expectedFiles = entries.flatMap(expectedFilesForEntry);
    const filesExist = expectedFiles.every((file) => fs.existsSync(path.join(unpackedPath, file)));
    if (!filesExist) return false;

    const marker = readVersionMarker(unpackedPath);
    if (!marker || marker.platformDir !== platformDir) return false;
    return entries.every((entry) => marker.tools?.[manifestEntryKey(entry)]?.version === entry.version);
}

/**
 * Read the archive checksum manifest.
 */
function parseChecksumManifestContents(contents) {
    const entries = new Map();

    contents.split(/\r?\n/).forEach((line, index) => {
        const trimmed = line.trim();

        if (!trimmed || trimmed.startsWith('#')) {
            return;
        }

        const match = trimmed.match(/^([a-fA-F0-9]{64})\s+\*?(.+)$/);

        if (!match) {
            throw new Error(`Invalid checksum manifest line ${index + 1}: ${line}`);
        }

        const archiveName = path.basename(match[2].trim());

        if (entries.has(archiveName)) {
            throw new Error(`Duplicate checksum entry: ${archiveName}`);
        }

        entries.set(archiveName, match[1].toLowerCase());
    });

    return entries;
}

function readChecksumManifest(manifestPath) {
    if (!fs.existsSync(manifestPath)) {
        throw new Error(`Checksum manifest not found: ${manifestPath}`);
    }

    return parseChecksumManifestContents(fs.readFileSync(manifestPath, 'utf8'));
}

function sha256File(filePath) {
    const hash = crypto.createHash('sha256');
    hash.update(fs.readFileSync(filePath));
    return hash.digest('hex');
}

function verifyArchiveChecksumValue(archivePath, expectedChecksum) {
    if (!expectedChecksum) {
        throw new Error(`Missing checksum for archive: ${path.basename(archivePath)}`);
    }

    const actualChecksum = sha256File(archivePath);
    if (actualChecksum !== expectedChecksum) {
        throw new Error(`Archive checksum mismatch for ${path.basename(archivePath)}: expected ${expectedChecksum}, got ${actualChecksum}`);
    }
}

/**
 * Verify a compressed archive against the checksum manifest.
 */
function verifyArchiveChecksum(archivePath, manifestPath) {
    const archiveName = path.basename(archivePath);
    const checksums = manifestPath
        ? readChecksumManifest(manifestPath)
        : readArchiveChecksums(path.dirname(archivePath));
    verifyArchiveChecksumValue(archivePath, checksums.get(archiveName));
}

/**
 * Unpack a tar.gz archive to a destination directory.
 */
async function unpackArchive(archivePath, destDir) {
    fs.mkdirSync(destDir, { recursive: true });
    await require('tar').extract({
        file: archivePath,
        cwd: destDir,
        preserveOwner: false,
    });

    if (os.platform() !== 'win32') {
        for (const file of fs.readdirSync(destDir)) {
            const filePath = path.join(destDir, file);
            const stats = fs.statSync(filePath);
            if (stats.isFile() && !file.endsWith('.node')) {
                fs.chmodSync(filePath, 0o755);
            }
        }
    }
}

function findEndOfCentralDirectory(buffer) {
    for (let index = buffer.length - 22; index >= 0; index -= 1) {
        if (buffer.readUInt32LE(index) === 0x06054b50) return index;
    }
    return -1;
}

function unpackZipArchive(archivePath, destDir) {
    if (!fs.existsSync(destDir)) {
        fs.mkdirSync(destDir, { recursive: true });
    }

    const buffer = fs.readFileSync(archivePath);
    const eocd = findEndOfCentralDirectory(buffer);
    if (eocd < 0) throw new Error(`Invalid zip archive: ${archivePath}`);

    const entryCount = buffer.readUInt16LE(eocd + 10);
    let centralOffset = buffer.readUInt32LE(eocd + 16);

    for (let entryIndex = 0; entryIndex < entryCount; entryIndex += 1) {
        if (buffer.readUInt32LE(centralOffset) !== 0x02014b50) {
            throw new Error(`Invalid zip central directory: ${archivePath}`);
        }
        const method = buffer.readUInt16LE(centralOffset + 10);
        const compressedSize = buffer.readUInt32LE(centralOffset + 20);
        const uncompressedSize = buffer.readUInt32LE(centralOffset + 24);
        const fileNameLength = buffer.readUInt16LE(centralOffset + 28);
        const extraLength = buffer.readUInt16LE(centralOffset + 30);
        const commentLength = buffer.readUInt16LE(centralOffset + 32);
        const localHeaderOffset = buffer.readUInt32LE(centralOffset + 42);
        const fileName = buffer.toString('utf8', centralOffset + 46, centralOffset + 46 + fileNameLength);
        centralOffset += 46 + fileNameLength + extraLength + commentLength;

        if (!fileName || fileName.endsWith('/')) continue;
        if (fileName.includes('..') || path.isAbsolute(fileName)) {
            throw new Error(`Unsafe zip entry path: ${fileName}`);
        }

        if (buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
            throw new Error(`Invalid zip local header: ${archivePath}`);
        }
        const localNameLength = buffer.readUInt16LE(localHeaderOffset + 26);
        const localExtraLength = buffer.readUInt16LE(localHeaderOffset + 28);
        const dataOffset = localHeaderOffset + 30 + localNameLength + localExtraLength;
        const compressed = buffer.subarray(dataOffset, dataOffset + compressedSize);
        let data;
        if (method === 0) {
            data = compressed;
        } else if (method === 8) {
            data = zlib.inflateRawSync(compressed);
        } else {
            throw new Error(`Unsupported zip compression method ${method} for ${fileName}`);
        }
        if (data.length !== uncompressedSize) {
            throw new Error(`Invalid zip entry size for ${fileName}`);
        }
        const outputPath = path.join(destDir, path.basename(fileName));
        fs.writeFileSync(outputPath, data);
    }
}

async function unpackManifestEntry(entry, archivesDir, unpackedPath, checksums) {
    const archivePath = path.join(archivesDir, entry.archiveName);
    if (!fs.existsSync(archivePath)) {
        throw new Error(`Archive not found: ${archivePath}`);
    }
    verifyArchiveChecksumValue(archivePath, checksums.get(entry.archiveName));

    const binaryPath = path.join(unpackedPath, entry.binaryName);
    if (entry.archiveType === 'zip') {
        unpackZipArchive(archivePath, unpackedPath);
    } else {
        await unpackArchive(archivePath, path.dirname(binaryPath));
    }
    if (entry.archiveBinaryName) {
        fs.renameSync(path.join(path.dirname(binaryPath), entry.archiveBinaryName), binaryPath);
    }

    if (!fs.existsSync(binaryPath)) {
        throw new Error(`Expected binary not found after extraction: ${binaryPath}`);
    }
    if (os.platform() !== 'win32') {
        fs.chmodSync(binaryPath, 0o755);
    }

    if (entry.licenseName) {
        const source = path.join(archivesDir, entry.licenseName);
        if (!fs.existsSync(source)) {
            throw new Error(`License not found: ${source}`);
        }
        fs.copyFileSync(source, path.join(unpackedPath, entry.licenseName));
    }

    for (const licenseName of entry.licenseNames || []) {
        const licensePath = path.join(unpackedPath, licenseName);
        if (!fs.existsSync(licensePath)) {
            throw new Error(`Expected license not found after extraction: ${licensePath}`);
        }
    }
}

/** Managed Provider launches read the staged executable's build-manifest integrity record. */
function recordCliRuntimeAsset(toolsDir, entries) {
    for (const { runtimeAssetRelativePath } of entries) {
        if (!runtimeAssetRelativePath) continue;
        const runtimeRoot = path.dirname(toolsDir);
        const cliDistBuildManifest = require('@happier-dev/cli-common/cliDistBuildManifest');
        cliDistBuildManifest.writeCliRuntimeAssetBuildManifest({
            runtimeRoot,
            entrypoint: path.join(runtimeRoot, 'package-dist', 'index.mjs'),
            relativePath: runtimeAssetRelativePath,
        });
    }
}

function writeVersionMarker(unpackedPath, platformDir, entries) {
    const tools = {};
    for (const entry of entries) {
        tools[manifestEntryKey(entry)] = {
            version: entry.version,
            archiveName: entry.archiveName,
        };
    }
    fs.writeFileSync(path.join(unpackedPath, VERSION_MARKER_NAME), `${JSON.stringify({ platformDir, tools }, null, 2)}\n`);
}

/**
 * Main unpacking function.
 */
async function unpackTools(options = {}) {
    try {
        const platformDir = options.platformDir || getPlatformDir();
        const toolsDir = options.toolsDir || getToolsDir();
        const archivesDir = path.join(toolsDir, 'archives');
        const unpackedPath = path.join(toolsDir, 'unpacked');

        const checksums = readArchiveChecksums(archivesDir);
        const entries = resolveUnpackEntries(archivesDir, platformDir, options.tools, checksums);
        if (entries.length > 0 && hasUnpackedEntries(unpackedPath, platformDir, entries)) {
            // The extracted bytes are the asset; the build manifest is the record
            // the launch resolver reads. Re-record so an already-extracted tree
            // can never present the wrapper without its integrity entry.
            recordCliRuntimeAsset(toolsDir, entries);
            console.error(`Tools already unpacked for ${platformDir}`);
            return { success: true, alreadyUnpacked: true };
        }

        // Source-only packs carry neither archive inventory nor archive bytes.
        if (!options.tools && checksums.size === 0) {
            const names = fs.existsSync(archivesDir) ? fs.readdirSync(archivesDir) : [];
            if (!names.some((name) => ARCHIVE_CHECKSUM_MANIFEST_NAMES.includes(name) || /\.(?:tar\.gz|zip)$/.test(name))) {
                return { success: true, alreadyUnpacked: false };
            }
        }
        if (entries.length === 0) {
            throw new Error(`Unsupported platform: ${platformDir}`);
        }

        console.error(`Unpacking tools for ${platformDir}...`);

        if (!fs.existsSync(unpackedPath)) {
            fs.mkdirSync(unpackedPath, { recursive: true });
        }

        for (const entry of entries) {
            await unpackManifestEntry(entry, archivesDir, unpackedPath, checksums);
        }
        recordCliRuntimeAsset(toolsDir, entries);
        writeVersionMarker(unpackedPath, platformDir, entries);

        console.error(`Tools unpacked successfully to ${unpackedPath}`);
        return { success: true, alreadyUnpacked: false };
    } catch (error) {
        console.error('Failed to unpack tools:', error.message);
        throw error;
    }
}

module.exports = {
    unpackTools,
    getPlatformDir,
    getToolsDir,
    areToolsUnpacked,
    getToolArchiveManifest,
    getCliRuntimeAssetArchiveManifest,
    getNpmCliRuntimeAssetArchiveManifest,
    isCliRuntimeAssetArchiveName,
    unpackArchive,
    parseChecksumManifestContents,
    readChecksumManifest,
    readArchiveChecksums,
    RUNTIME_ASSET_CHECKSUM_MANIFEST_NAME,
    verifyArchiveChecksum,
};

if (require.main === module) {
    // Mitigation for nodejs/node#54918: process.exit() right after this JS-heavy
    // unpack can deadlock Node 24 in NodePlatform::Shutdown while V8 background
    // compile jobs wait for a main-thread GC. It wedged the CI install after the
    // success line. Exit by draining the event loop until upstream fixes it.
    unpackTools().catch((error) => {
        console.error('Error:', error);
        process.exitCode = 1;
    });
}
