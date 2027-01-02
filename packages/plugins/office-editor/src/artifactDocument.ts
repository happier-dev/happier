import { createHash, randomUUID } from 'node:crypto';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated, type ActionApprovalRequestCreatedResult } from '@happier-dev/plugin-sdk/actions';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import { readArtifactBodyEditionFactsV1, type ArtifactBodyEditionFactsV1 } from '@happier-dev/plugin-sdk/protocol';
import { hasResourceAccessLevelV1 } from '@happier-dev/plugin-sdk/resources';

import type { DocumentHead, SaveResult } from './admittedDocument.js';
import { OFFICE_EDITOR_FORMATS } from './connection.js';
import { bindConnectedDraftWriter } from './connectedDrafts.js';
import type { OfficeEditorSource } from './documentSource.js';
import type { ConnectedOfficeRecovery } from './recoveryContract.js';

type ArtifactSource = Extract<OfficeEditorSource, { kind: 'artifact' }>;
export const artifactSourceUnavailable = 'office_editor_artifact_source_unavailable';

const extensions = new Map([
    ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx'],
    ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx'],
    ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'pptx'],
]);

export function requireRequesterOwnedMachine(context: PluginInvocationContext): string {
    const machine = context.chosenMachine;
    if (!machine?.requesterOwned || !machine.serverIdentityId) throw new PluginError({ code: artifactSourceUnavailable });
    return machine.serverIdentityId;
}

function completed<T>(result: T | ActionApprovalRequestCreatedResult): T {
    if (isPluginActionApprovalRequestCreated(result)) throw new PluginError({ code: 'approval_required' });
    return result;
}

function bodyVersion(revision: string): number {
    const version = Number(revision);
    if (!Number.isSafeInteger(version) || version < 1 || String(version) !== revision) {
        throw new PluginError({ code: 'artifact_revision_unavailable' });
    }
    return version;
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

async function readEditableArtifact(
    context: PluginInvocationContext, artifactId: string, version?: number,
    opened?: (id: string, bytes: Uint8Array, edition?: ArtifactBodyEditionFactsV1) => void,
) {
    const expectedHomeServerId = requireRequesterOwnedMachine(context);
    const { artifact } = completed(await context.services.actions.execute('artifact.get',
        { artifactId, ...(version === undefined ? {} : { revision: { bodyVersion: version } }) },
        { signal: context.signal, refuseOnApprovalRequired: true, artifactBinaryTransfer: { expectedHomeServerId, opened } }));
    if (!artifact || !hasResourceAccessLevelV1(artifact.access ?? null, 'edit')) throw new PluginError({ code: 'access_denied' });
    if (!artifact.body || typeof artifact.body === 'string') throw new PluginError({ code: artifactSourceUnavailable });
    return { artifact, binary: artifact.body };
}

export async function assertArtifactRecoveryHead(context: PluginInvocationContext, source: ArtifactSource, observed: DocumentHead) {
    const { artifact, binary } = await readEditableArtifact(context, source.artifactId);
    if (String(artifact.revision.bodyVersion) !== observed.revision || binary.sha256 !== observed.sha256) {
        throw new PluginError({ code: 'hash_mismatch' });
    }
}

export async function admitArtifactOfficeDocument(
    context: PluginInvocationContext, source: ArtifactSource, expected: DocumentHead, review?: ConnectedOfficeRecovery['review'],
) {
    const expectedHomeServerId = requireRequesterOwnedMachine(context);
    if (source.revision !== expected.revision) throw new PluginError({ code: 'version_mismatch' });
    const version = bodyVersion(source.revision);
    const { artifact, binary } = await readEditableArtifact(context, source.artifactId, version);
    if (binary.sha256 !== expected.sha256) throw new PluginError({ code: 'hash_mismatch' });
    let bytes: Uint8Array | undefined;
    let edition: ArtifactBodyEditionFactsV1 | undefined;
    await readEditableArtifact(context, source.artifactId, version, (id, value, facts) => {
        if (id === source.artifactId) { bytes = value; edition = facts; }
    });
    if (!bytes || sha256(bytes) !== expected.sha256) throw new PluginError({ code: 'hash_mismatch' });

    const headerTitle = artifact.header.title;
    const title = (typeof headerTitle === 'string' ? headerTitle.split(/[\\/]/u).at(-1) : undefined) || 'Office document';
    const dot = title.lastIndexOf('.');
    const titleExtension = dot > 0 ? title.slice(dot + 1).toLowerCase() : undefined;
    const titleFormat = OFFICE_EDITOR_FORMATS.find(format => format === titleExtension);
    const mime = binary.mime.split(';', 1)[0]?.trim().toLowerCase() ?? '';
    const format = titleFormat ?? extensions.get(mime);
    if (!format || /macroenabled/iu.test(binary.mime)) throw new PluginError({ code: 'office_editor_format_unsupported' });
    const fileName = titleFormat ? title : `${title}.${format}`;

    const saveDraft = await bindConnectedDraftWriter(context, source, expected, review);
    let base = artifact.revision;
    return {
        fileName,
        opened: { bytes, head: expected },
        async write(next: Uint8Array, previous: DocumentHead): Promise<SaveResult> {
            const digest = sha256(next);
            const unchanged = digest === previous.sha256;
            if (unchanged) {
                try {
                    const { artifact: current, binary: content } = await readEditableArtifact(context, source.artifactId);
                    if (current.revision.bodyVersion === base.bodyVersion && current.revision.headerVersion === base.headerVersion
                        && content.sha256 === digest && !context.signal.aborted) return { ok: true, head: previous };
                } catch (error) {
                    return saveDraft(next, async () => ({ ok: false, reason: isPluginError(error) ? error.code : 'office_editor_write_unconfirmed' }));
                }
            }
            return saveDraft(next, async () => {
                if (unchanged) return { ok: false, reason: 'version_mismatch' };
                try {
                    context.signal.throwIfAborted();
                    const uploadHandle = randomUUID();
                    const expectedRevision = base;
                    let pending = true;
                    const saved = completed(await context.services.actions.execute('artifact.update', {
                        artifactId: source.artifactId, uploadHandle, expectedRevision, header: artifact.header,
                    }, {
                        signal: context.signal, refuseOnApprovalRequired: true,
                        artifactBinaryTransfer: { expectedHomeServerId, consume(input) {
                            if (!pending || context.signal.aborted || input.artifactId !== source.artifactId || input.uploadHandle !== uploadHandle
                                || input.expectedRevision?.bodyVersion !== expectedRevision.bodyVersion
                                || input.expectedRevision.headerVersion !== expectedRevision.headerVersion) return undefined;
                            pending = false;
                            return { bytes: next, mime: binary.mime, ...readArtifactBodyEditionFactsV1(edition) };
                        } },
                    }));
                    base = saved.revision;
                    return { ok: true, head: { revision: String(base.bodyVersion), sha256: digest } };
                } catch (error) {
                    return { ok: false, reason: isPluginError(error) ? error.code : 'office_editor_write_unconfirmed' };
                }
            });
        },
    };
}
