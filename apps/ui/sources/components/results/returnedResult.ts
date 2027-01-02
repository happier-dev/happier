import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import type { WorkerDeliverableReferenceV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { ARTIFACT_HTML_BUNDLE_MIME_V1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { readReturnedItemArtifactV1, RETURNED_ITEM_ARTIFACT_KIND_V1, type ReturnedItemReferenceV1 } from '@happier-dev/protocol/artifacts/returnedItemArtifactV1';

import type { IconName } from '@/components/ui/icons/Icon';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { t } from '@/text';

/** Something that came back and can be looked at. A check of the whole report is a line of its own (`ResultCheckLine`). */
export type ReturnedResultReference = Exclude<WorkerDeliverableReferenceV1, Readonly<{ kind: 'check_outcome' }>>;

/** A finished round of a Review, which stands beside what was returned. Its own list says what it is and how it came out. */
export type ReturnedReviewReference = Readonly<{ kind: 'review'; icon: IconName; title: string; fact: string | null }>;

export type ReturnedResultPresentation = Readonly<{
    icon: IconName;
    title: string;
    /** What it is, or where it is. */
    fact: string | null;
    /** The words of its one press ("Open the page"); null when there is nothing to open. */
    open: string | null;
    /** Why it wasn't kept and what helps. It takes the place of the fact. */
    problem: string | null;
    /** The kept entry behind it, and the version that came back when the report names one. */
    kept?: Readonly<{ artifactId: string; bodyVersion?: number }>;
}>;

type ResultKind = 'page' | 'picture' | 'document' | 'table' | 'file';

const KIND_ICONS: Readonly<Record<ResultKind, IconName>> = {
    page: 'browsers', picture: 'image', document: 'file-text', table: 'table', file: 'file',
};

function readResultKind(mime: string | undefined, path: string | undefined): ResultKind {
    const type = mime?.split(';', 1)[0].trim().toLowerCase();
    const extension = /\.([a-z0-9]+)$/iu.exec(path ?? '')?.[1].toLowerCase() ?? '';
    if (type === 'text/html' || type === ARTIFACT_HTML_BUNDLE_MIME_V1 || (!type && /^html?$/u.test(extension))) return 'page';
    if (type?.startsWith('image/') || (!type && /^(png|jpe?g|gif|webp|svg)$/u.test(extension))) return 'picture';
    if (/^(csv|tsv|xlsx?|ods)$/u.test(extension)) return 'table';
    if (type === 'application/pdf' || type === 'text/markdown' || /^(md|markdown|pdf|txt|docx?|odt|rtf)$/u.test(extension)) return 'document';
    // An older entry names neither: it was written as a document.
    return type || extension ? 'file' : 'document';
}

/** `sale/index.html` is the page "sale"; any other path is its file name. */
function readPathTitle(path: string | undefined): string | null {
    const parts = path?.split(/[\\/]/u).filter(Boolean) ?? [];
    const name = parts.at(-1);
    return (name === 'index.html' ? parts.at(-2) : undefined) ?? name ?? null;
}

/** The owner's refusal code in the person's words. An unknown code says only that the file wasn't kept. */
function describeNotKept(code: string): string {
    switch (code) {
        case 'artifact_source_forbidden': return t('sessionWork.cameBack.notKept.outside');
        case 'ENOENT': return t('sessionWork.cameBack.notKept.missing');
        case 'artifact_source_unavailable':
        case 'artifact_source_transfer_failed': return t('sessionWork.cameBack.notKept.unreachable');
        case 'permission_denied':
        case 'requester_account_context_unavailable': return t('sessionWork.cameBack.notKept.somebodyElse');
        case 'filesystem_identity_custody_unavailable': return t('sessionWork.cameBack.notKept.requesterCheckout');
        case 'artifact_encryption_material_unavailable':
        case 'account_encryption_mode_unavailable': return t('sessionWork.cameBack.notKept.locked');
        case 'download_too_large': return t('sessionWork.cameBack.notKept.tooLarge');
        default: return t('sessionWork.cameBack.notKept.other');
    }
}

/** The document itself is kept. Only its return couldn’t be recorded on it. */
function describeNotListed(code: string): string {
    return t(code === 'artifact_owner_mismatch' ? 'sessionWork.cameBack.notKept.notYours' : 'sessionWork.cameBack.notKept.notListed');
}

function readAddress(url: string): Readonly<{ host: string; pullRequest: Readonly<{ title: string; repository: string }> | null }> {
    try {
        const { host, pathname } = new URL(url);
        const match = /^\/(?:(.+?)(?:\/-)?\/)?(?:pull|pulls|pull-requests|merge_requests)\/(\d+)(?:\/|$)/u.exec(pathname);
        return { host, pullRequest: match ? { title: `${t('sessionWork.cameBack.kind.pullRequest')} #${match[2]}`, repository: match[1] ?? host } : null };
    } catch {
        return { host: url, pullRequest: null };
    }
}

/** Where an item of another source is: its host, its repository, or the plugin that has it. */
export function describeReturnedItemSource(reference: ReturnedItemReferenceV1, sourceName?: string): string {
    if (reference.kind === 'pull_request') {
        const { host, pullRequest } = readAddress(reference.url);
        return pullRequest?.repository ?? host;
    }
    const { address } = reference;
    return sourceName ?? (address.kind === 'url' ? readAddress(address.url).host : address.open.destination.pluginId);
}

/**
 * A Workflow step's file without a kept entry. Its report can't say where the file is: the Run decides that after the
 * answer. `settling`: not decided, or not known here. `not_kept`: the Run is done with the step and kept no entry.
 */
export type UnkeptStepFile = 'settling' | 'not_kept';

/** What one returned thing says in the small What came back. Everything comes from the report itself: no read. */
export function presentReturnedResult(reference: ReturnedResultReference | ReturnedReviewReference, stepFile?: UnkeptStepFile, sourceName?: string): ReturnedResultPresentation {
    switch (reference.kind) {
        case 'artifact':
        case 'screenshot': {
            const kind = reference.kind === 'screenshot' && !reference.mime ? 'picture' : readResultKind(reference.mime, reference.sourcePath);
            const label = t(`sessionWork.cameBack.kind.${kind}`);
            const title = reference.title ?? readPathTitle(reference.sourcePath);
            const refusal = reference.kind === 'artifact' && reference.bodyVersion !== undefined ? reference.notKept : undefined;
            return { icon: KIND_ICONS[kind], title: title ?? label, fact: title ? label : null, open: t(`sessionWork.cameBack.open.${kind}`),
                problem: refusal ? describeNotListed(refusal.code) : null,
                kept: { artifactId: reference.artifactId, bodyVersion: reference.bodyVersion } };
        }
        case 'workspace_file': {
            const kind = readResultKind(undefined, reference.path);
            // Neither a missing file nor one outside the worker's folder can be read there now. Why a step's file was not
            // kept isn't known here, mostly it was missing: it leads nowhere rather than to a page that fails.
            const unreadable = stepFile === 'not_kept' || reference.notKept?.code === 'ENOENT' || reference.notKept?.code === 'artifact_source_forbidden';
            return { icon: KIND_ICONS[kind], title: reference.title ?? readPathTitle(reference.path) ?? reference.path,
                fact: stepFile ? null : t('sessionWork.cameBack.onWorkersComputer'), open: unreadable ? null : t(`sessionWork.cameBack.open.${kind}`),
                problem: stepFile === 'not_kept' ? t('sessionWork.cameBack.notKept.step')
                    : reference.notKept ? describeNotKept(reference.notKept.code) : null };
        }
        case 'review':
            return { icon: reference.icon, title: reference.title, fact: reference.fact, open: t('reviewWalkthrough.detail.openReview'), problem: null };
        case 'pull_request': {
            const { pullRequest } = readAddress(reference.url);
            return { icon: 'git-pull-request', title: pullRequest?.title ?? t('sessionWork.cameBack.kind.pullRequest'),
                fact: describeReturnedItemSource(reference), open: t('sessionWork.cameBack.open.link'),
                problem: reference.notKept ? t('sessionWork.cameBack.notKept.notListed') : null };
        }
        case 'source_item':
            return { icon: 'link', title: reference.title, fact: joinHappierFacts(describeReturnedItemSource(reference, sourceName), t('sessionInstructions.currentVersion')),
                open: t('sessionWork.cameBack.open.link'), problem: reference.notKept ? t('sessionWork.cameBack.notKept.notListed') : null };
        case 'preview_url':
            return { icon: 'browsers', title: readAddress(reference.url).host, fact: t('sessionWork.cameBack.kind.preview'),
                open: t('sessionWork.cameBack.open.link'), problem: null };
    }
}

/** The item of another source a kept entry stands for; null for anything that is kept here itself. */
export function readReturnedItem(artifact: DecryptedArtifact): ReturnedItemReferenceV1 | null {
    const header = artifact.rawHeader ?? artifact.header;
    return header?.kind === RETURNED_ITEM_ARTIFACT_KIND_V1 ? readReturnedItemArtifactV1(header) : null;
}

/** A kept result named as the worker's report names it, so every place gives it the same words and mark. */
export function readReturnedArtifactReference(artifact: DecryptedArtifact, bodyVersion?: number): ReturnedResultReference {
    const item = readReturnedItem(artifact);
    if (item) return item;
    const mime = artifact.header?.mime;
    return {
        kind: 'artifact', artifactId: artifact.id,
        ...(bodyVersion === undefined ? {} : { bodyVersion }),
        ...(artifact.title ? { title: artifact.title } : {}),
        ...(typeof mime === 'string' ? { mime } : {}),
        ...(artifact.provenance?.source?.path ? { sourcePath: artifact.provenance.source.path } : {}),
    };
}
