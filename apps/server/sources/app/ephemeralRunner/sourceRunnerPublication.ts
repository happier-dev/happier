import { createReadStream } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import {
    RunnerArtifactArchiveMetadataV1Schema,
    RunnerArtifactIdentityV1Schema,
    runnerArtifactTargetPlatform,
    type RunnerArtifactTarget,
    type VerifiedRunnerArtifactV1,
} from '@happier-dev/protocol/ephemeralRunner/runnerArtifact';
import { RUNNER_PUBLICATION_ELIGIBLE_ARTIFACT_TARGETS } from '@happier-dev/protocol/ephemeralRunner/runnerPackageLayout';
import { resolveReleaseArtifactArchiveName } from '@happier-dev/release-runtime/assets';
import {
    resolveRunnerArtifactTrustRoots,
    resolveVerifiedReleaseArtifactDigest,
    type RunnerArtifactTrustRoots,
} from '@happier-dev/release-runtime/releaseArtifactVerification';

// Set only by the source runtime builder (apps/stack build_source_runtime.mjs).
// A release build leaves both undefined: the fixed release key alone, no route.
declare const __HAPPIER_SOURCE_RUNNER_PUBLIC_KEY__: unknown;
declare const __HAPPIER_SOURCE_RUNNER_PUBLICATION_DIR__: unknown;

const SOURCE_PUBLICATION_PATH = '/v1/ephemeral-runners/source-publication';
const CHECKSUMS_NAME = /^checksums-happier-runner-v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\.txt$/u;
const SERVED_NAME = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/u;

/** The Home's Runner trust roots, fixed when this server was built. */
export function readRunnerArtifactTrustRoots(): RunnerArtifactTrustRoots {
    return resolveRunnerArtifactTrustRoots(
        typeof __HAPPIER_SOURCE_RUNNER_PUBLIC_KEY__ === 'undefined' ? undefined : __HAPPIER_SOURCE_RUNNER_PUBLIC_KEY__);
}

/** The source producer owns the location; the compiled key is the only switch. */
function readSourcePublicationDir(trustRoots: RunnerArtifactTrustRoots): string | null {
    if (!trustRoots.sourcePublicKeyFile) return null;
    const dir = typeof __HAPPIER_SOURCE_RUNNER_PUBLICATION_DIR__ === 'undefined' ? undefined : __HAPPIER_SOURCE_RUNNER_PUBLICATION_DIR__;
    return typeof dir === 'string' && isAbsolute(dir) ? dir : null;
}

type VerifiedSourceArtifact = Readonly<{
    identity: VerifiedRunnerArtifactV1['identity'];
    archiveName: string;
    sizeBytes: number;
    entries: VerifiedRunnerArtifactV1['entries'];
}>;

type SourceVersionPublication = Readonly<{
    checksumsName: string;
    artifacts: readonly VerifiedSourceArtifact[];
    invalidTargets: ReadonlySet<RunnerArtifactTarget>;
}>;

async function readOptionalText(path: string): Promise<string | null> {
    try { return await readFile(path, 'utf8'); } catch { return null; }
}

/** Newest first; a dir the operator has not populated publishes nothing. */
async function listSourceVersions(dir: string): Promise<string[]> {
    let names: string[];
    try { names = await readdir(dir); } catch { return []; }
    const filenames = new Set(names);
    return names.flatMap((name) => filenames.has(`${name}.minisig2`) ? CHECKSUMS_NAME.exec(name)?.[1] ?? [] : [])
        .sort((left, right) => right.localeCompare(left, 'en', { numeric: true }));
}

/**
 * The signed checksums written by build-runner-binaries.mjs are the whole index:
 * the operator signs them offline, and only a key this build trusts admits them.
 */
async function readSourceVersion(dir: string, version: string, trustRoots: RunnerArtifactTrustRoots): Promise<SourceVersionPublication> {
    const checksumsName = `checksums-happier-runner-v${version}.txt`;
    const [checksumsText, checksumsSignatureFile] = await Promise.all([
        readOptionalText(join(dir, checksumsName)), readOptionalText(join(dir, `${checksumsName}.minisig2`))]);
    const invalidTargets = new Set<RunnerArtifactTarget>();
    // Unsigned output is a build waiting for the operator, not a publication.
    if (checksumsText === null || checksumsSignatureFile === null) return { checksumsName, artifacts: [], invalidTargets };
    const artifacts: VerifiedSourceArtifact[] = [];
    for (const target of RUNNER_PUBLICATION_ELIGIBLE_ARTIFACT_TARGETS) {
        const archiveName = resolveReleaseArtifactArchiveName({ product: 'happier-runner', version, ...runnerArtifactTargetPlatform(target) });
        const verified = resolveVerifiedReleaseArtifactDigest({ artifactName: archiveName, checksumsText, checksumsSignatureFile,
            minisignPublicKeyFile: trustRoots.minisignPublicKeyFiles });
        if (!verified.ok && verified.reason === 'checksum_entry_missing') continue;
        if (!verified.ok || !verified.archiveMetadata) {
            invalidTargets.add(target);
            continue;
        }
        const archive = await stat(join(dir, archiveName)).catch(() => null);
        const metadata = RunnerArtifactArchiveMetadataV1Schema.safeParse(verified.archiveMetadata);
        const identity = RunnerArtifactIdentityV1Schema.safeParse({ product: 'happier-runner', version, target, sha256: verified.sha256 });
        if (!archive?.isFile() || !metadata.success || archive.size !== metadata.data.sizeBytes || !identity.success) {
            invalidTargets.add(target);
            continue;
        }
        artifacts.push({ identity: identity.data, archiveName, sizeBytes: metadata.data.sizeBytes, entries: metadata.data.entries });
    }
    return { checksumsName, artifacts, invalidTargets };
}

/**
 * Null unless this build compiled in a source key: the caller then reads the
 * release publication. URLs point at this Home, whose route below serves the
 * same verified files; the creating app verifies them again with its own keys.
 */
export async function readSourceRunnerPublication(input: Readonly<{
    version?: string;
    channel: string;
    baseUrl: string;
}>): Promise<Readonly<{ artifacts: readonly VerifiedRunnerArtifactV1[]; invalidTargets: ReadonlySet<RunnerArtifactTarget> }> | null> {
    const trustRoots = readRunnerArtifactTrustRoots();
    const dir = readSourcePublicationDir(trustRoots);
    if (!dir) return null;
    const versions = await listSourceVersions(dir);
    const version = input.version === undefined ? versions[0] : versions.find((candidate) => candidate === input.version);
    if (version === undefined) return { artifacts: [], invalidTargets: new Set() };
    const publication = await readSourceVersion(dir, version, trustRoots);
    const base = `${input.baseUrl}${SOURCE_PUBLICATION_PATH}`;
    return {
        invalidTargets: publication.invalidTargets,
        artifacts: publication.artifacts.map((artifact) => ({
            identity: artifact.identity, channel: input.channel, url: `${base}/${artifact.archiveName}`,
            checksumsUrl: `${base}/${publication.checksumsName}`,
            checksumsSignatureUrl: `${base}/${publication.checksumsName}.minisig2`,
            sizeBytes: artifact.sizeBytes, entries: artifact.entries,
        })),
    };
}

/** Public transport for exactly the files a verified source publication advertises. */
export function registerSourceRunnerPublicationRoutes(app: FastifyInstance): void {
    const trustRoots = readRunnerArtifactTrustRoots();
    const dir = readSourcePublicationDir(trustRoots);
    if (!dir) return;
    app.get<{ Params: { name: string } }>(`${SOURCE_PUBLICATION_PATH}/:name`, async (request, reply) => {
        const name = request.params.name;
        if (SERVED_NAME.test(name)) {
            for (const version of await listSourceVersions(dir)) {
                const publication = await readSourceVersion(dir, version, trustRoots);
                if (publication.artifacts.length === 0) continue;
                if (name === publication.checksumsName || name === `${publication.checksumsName}.minisig2`) {
                    return reply.type('text/plain; charset=utf-8').send(createReadStream(join(dir, name)));
                }
                if (publication.artifacts.some((artifact) => artifact.archiveName === name)) {
                    return reply.type('application/octet-stream').send(createReadStream(join(dir, name)));
                }
            }
        }
        return reply.code(404).send();
    });
}
