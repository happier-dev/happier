import { artifactMimeAllowsTextV1 } from '@happier-dev/protocol/artifacts/artifactWorkspaceFileV1';
import { compareArtifactStoredSizeV1, compareArtifactTitlesV1, type ArtifactListSortV1 } from '@happier-dev/protocol/artifacts/artifactListPageV1';
import { resolveFileViewerKind, type FileViewerClass } from '@/scm/utils/filePresentation';
import { deriveArtifactExcerptV1 } from '@happier-dev/protocol/artifacts/artifactExcerptV1';
import { artifactKindIsTextDocumentV1, getArtifactKindPolicyV1, getArtifactUseTargetV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { isArtifactHtmlHeaderV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { WIDGET_SURFACE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/widgets';
import { ASSET_PACK_ARTIFACT_KIND_V1, DESIGN_SYSTEM_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1, REVIEW_ARTIFACT_KIND_V1, readArtifactKindFromHintV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { readArtifactReturnedV1, readReturnedBodyVersionV1, readReturnedSessionIdV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';
import type { ArtifactWorkspaceSourceV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { WorkflowDefinitionArtifactBodyV1ReadSchema, WorkflowDefinitionArtifactHeaderV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { workflowDefinitionPreviewStepsV1 } from '@happier-dev/protocol/workflows';
import { buildWorkBoardPreviewLayoutV1, WorkBoardPreviewLayoutV1Schema, readWorkBoardArtifactV1 } from '@happier-dev/protocol/boards/workBoardArtifactV1';
import type { HappierArtifactPreview } from '@happier-dev/plugin-ui/presentation';
import type { HappierTreeNode } from '@happier-dev/plugin-ui/presentation';
import type { PromptFolderEntryV1, PromptFoldersV1 } from '@happier-dev/protocol/prompts/library/promptFoldersV1';
import { resolveArtifactOrganizationHeaderV1 } from '@happier-dev/protocol/artifacts/artifactOrganizationV1';
import { PromptDocBodyV1Schema } from '@happier-dev/protocol/prompts/library/promptDocV2';
import { MemoryDocBodyV1StoredSchema } from '@happier-dev/protocol/prompts/library/memoryDocV1';
import { PromptBundleBodyV1Schema } from '@happier-dev/protocol/prompts/library/promptBundleSchemas';
import { decodeBase64 } from '@/encryption/base64';
import { RoleArtifactV1Schema } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { readRoleInlineInstructionsV1, roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';

import { readBoardArtifactRoute } from '@/components/boards/boardsRoutes';
import { memoryDocumentHref } from '@/components/memory/memoryDocumentRoutes';
import { promptCollectionItemHref } from '@/components/settings/prompts/collection/promptCollectionRoutes';
import { profileRoute } from '@/components/settings/profiles/profileCollectionRoutes';
import { buildApprovalProfileSettingsRoute } from '@/components/settings/actions/approvalProfileSettingsRoute';
import { roleRoute } from '@/components/settings/roles/roleCollectionRoutes';
import { crewRoute } from '@/components/settings/crews/crewCollectionRoutes';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { createWorkflowDefinitionRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { createInboxItemRoute } from '@/components/inbox/inboxItemFocus';
import { resolveApprovalHomeServerId } from '@/components/approvals/approvalHomeServerId';
import { buildBotTemplateRecipientRoute } from '@/components/sessions/bots/templates/botTemplateRecipientDestination';
import { buildBotTemplateDraftAddress } from '@/components/sessions/bots/templates/botTemplateEditorDestination';
import { BOT_TEMPLATE_ARTIFACT_KIND_V1, resolveBotTemplateArtifactReleaseSourceV2 } from '@happier-dev/protocol/bots/templates/botTemplateAddressV1';
import { artifactViewRoute, reviewViewRoute } from './artifactViewRoute';
import { readArtifactTable } from './artifactTable';
import { isArtifactTableDocument, resolveArtifactCodeLanguage } from './artifactCodeLanguage';
export { artifactViewRoute } from './artifactViewRoute';

/**
 * The Artifacts browser's one reading of an Account Artifact: which kind it is, where it came from,
 * what its card previews and where opening it goes. Every Artifacts surface (browser, view, share)
 * asks this module; none of them reads `header.kind` itself.
 */

/** The browser's kinds. Documents are untyped and published text; the rest open in their own owner. */
export type ArtifactBrowserKind = 'document' | 'prompt' | 'memory' | 'board' | 'widget' | 'workflow' | 'role' | 'launchProfile' | 'pdf' | 'image' | 'file';

export const ARTIFACT_BROWSER_KINDS: readonly ArtifactBrowserKind[] = ['document', 'prompt', 'memory', 'board', 'widget', 'workflow', 'role', 'launchProfile', 'pdf', 'image', 'file'];

const USE_TARGET_TO_BROWSER_KIND = {
    open: 'document', prompt_doc: 'prompt', prompt_bundle: 'prompt', memory: 'memory', board: 'board', widget: 'widget',
    workflow: 'workflow', role: 'role', crew: 'document', launch_profile: 'launchProfile', approval: 'document', bot_template: 'document', approval_profile: null, review: null,
} as const satisfies Readonly<Record<ReturnType<typeof getArtifactUseTargetV1>['kind'], ArtifactBrowserKind | null>>;

/** The browser kind, or `null` for a row the browser does not list. Unresolved locked rows remain visible. */
export type ArtifactBrowserArtifact = Readonly<{
    id: string; title?: string | null; header?: Readonly<Record<string, unknown>> | null;
    rawHeader?: Readonly<Record<string, unknown>> | null; kindHint?: string | null; draft?: boolean;
    access?: DecryptedArtifact['access']; ownerAccountId?: string; createdAt?: number; updatedAt?: number;
    body?: DecryptedArtifact['body'];
    provenance?: DecryptedArtifact['provenance'];
    storedSizeBytes?: number;
}>;

/** Binary bodies and unopened binary MIME headers share the File viewer's existing presentation policy. */
function readArtifactFileViewer(artifact: Pick<ArtifactBrowserArtifact, 'header' | 'rawHeader' | 'title' | 'body'>): FileViewerClass | null {
    const header = artifact.rawHeader ?? artifact.header;
    if (isArtifactHtmlHeaderV1(header) || typeof artifact.body === 'string') return null;
    const reference = artifact.body !== null && typeof artifact.body === 'object' ? artifact.body : null;
    const mime = reference?.mime ?? (typeof header?.mime === 'string' ? header.mime : undefined);
    if (!reference && artifactMimeAllowsTextV1(mime)) return null;
    return resolveFileViewerKind({ path: artifact.title ?? '', mimeType: mime, isBinaryContent: true });
}

function readArtifactBinaryKind(artifact: Parameters<typeof readArtifactFileViewer>[0]): 'pdf' | 'image' | 'file' | null {
    const viewer = readArtifactFileViewer(artifact);
    if (!viewer) return null;
    return viewer.kind === 'pdf' ? 'pdf' : viewer.kind === 'image' || viewer.kind === 'svg' ? 'image' : 'file';
}

export function classifyArtifactBrowserKind(artifact: ArtifactBrowserArtifact): ArtifactBrowserKind | null {
    if (artifact.draft === true) return null;
    const header = artifact.rawHeader ?? artifact.header;
    // An admitted private hint can exclude an opaque row, but cannot give an
    // unopened header a domain meaning or turn unknown classification into fact.
    if (!header && !getArtifactKindPolicyV1(readArtifactKindFromHintV1(artifact.kindHint)).browserListed) return null;
    const target = getArtifactUseTargetV1({ artifactId: artifact.id,
        header: header ?? {}, body: null });
    return target.browserListed ? (target.kind === 'open' ? readArtifactBinaryKind(artifact) : null)
        ?? USE_TARGET_TO_BROWSER_KIND[target.kind] : null;
}

/** What the Artifact view names an artifact: its browser kind, or a more exact name the browser does not group by. */
export type ArtifactViewKind = ArtifactBrowserKind | 'page' | 'table' | 'office' | 'dashboard' | 'review' | 'design' | 'designSystem' | 'assetPack';

/** Kinds with a name of their own the browser does not group by, by header kind. */
const VIEW_ONLY_KINDS: ReadonlyMap<unknown, Exclude<ArtifactViewKind, ArtifactBrowserKind>> = new Map([
    [WIDGET_SURFACE_ARTIFACT_KIND_V1, 'dashboard'],
    [REVIEW_ARTIFACT_KIND_V1, 'review'],
    [DESIGN_WORK_ARTIFACT_KIND_V1, 'design'],
    [DESIGN_SYSTEM_ARTIFACT_KIND_V1, 'designSystem'],
    [ASSET_PACK_ARTIFACT_KIND_V1, 'assetPack'],
]);

export function classifyArtifactViewKind(artifact: ArtifactBrowserArtifact & Partial<Pick<DecryptedArtifact, 'provenance'>>): ArtifactViewKind {
    const header = artifact.rawHeader ?? artifact.header;
    const kind = VIEW_ONLY_KINDS.get(header?.kind) ?? classifyArtifactBrowserKind(artifact) ?? 'document';
    if (kind === 'file' && readArtifactFileViewer(artifact)?.labelKey === 'files.kind.office') return 'office';
    if (kind !== 'document') return kind;
    return isArtifactHtmlHeaderV1(header) ? 'page' : isArtifactTable(artifact) ? 'table' : kind;
}

/** Where opening an artifact goes: its kind's own page, else the Artifacts view. */
export function resolveArtifactOpenRoute(artifact: Pick<ArtifactBrowserArtifact, 'id' | 'header' | 'rawHeader'> & Pick<DecryptedArtifact, 'sourceServerId'>,
    addressedServerId?: string): string {
    const header = artifact.rawHeader ?? artifact.header ?? {};
    if (header.kind === BOT_TEMPLATE_ARTIFACT_KIND_V1 && header.state === 'draft') {
        const serverId = addressedServerId ?? artifact.sourceServerId;
        if (serverId) {
            const route = buildBotTemplateDraftAddress({ artifactId: artifact.id, serverId });
            return `${route.pathname}?${new URLSearchParams(route.params)}`;
        }
    }
    const target = getArtifactUseTargetV1({ artifactId: artifact.id, header, body: null });
    // These destination owners accept and open their own explicit Home. Other
    // kinds remain in the exact Artifact reader until their owner can use it.
    if (addressedServerId !== undefined && target.kind !== 'prompt_doc' && target.kind !== 'bot_template'
        && target.kind !== 'workflow' && target.kind !== 'crew' && target.kind !== 'approval' && target.kind !== 'review') {
        return artifactViewRoute(artifact.id, { serverId: addressedServerId });
    }
    const serverId = addressedServerId ?? artifact.sourceServerId;
    switch (target.kind) {
        case 'bot_template': {
            if (!serverId) return artifactViewRoute(artifact.id);
            const route = buildBotTemplateRecipientRoute(resolveBotTemplateArtifactReleaseSourceV2({
                serverId, artifactId: artifact.id, header,
            }), serverId);
            return `${route.pathname}?${new URLSearchParams(route.params)}`;
        }
        case 'approval': {
            const route = createInboxItemRoute({ kind: 'approval', id: artifact.id, serverId: resolveApprovalHomeServerId(header, serverId) });
            return `${route.pathname}?${new URLSearchParams(route.params)}`;
        }
        case 'prompt_doc': return promptCollectionItemHref('doc', artifact.id, { serverId });
        case 'prompt_bundle': return promptCollectionItemHref('bundle', artifact.id, { serverId });
        case 'memory': return memoryDocumentHref({ artifactId: artifact.id });
        // The Boards owner names its own route.
        case 'board': return readBoardArtifactRoute(artifact) ?? artifactViewRoute(artifact.id);
        case 'workflow': return createWorkflowDefinitionRoute(artifact.id, addressedServerId);
        case 'role': return roleRoute(artifact.id);
        case 'crew': return serverId ? `${crewRoute(artifact.id)}?${new URLSearchParams({ serverId })}` : crewRoute(artifact.id);
        // A Review opens under Reviews; its page reads the named Home as the Artifact view does.
        case 'review': return reviewViewRoute(artifact.id, addressedServerId === undefined ? undefined : { serverId: addressedServerId });
        case 'approval_profile': return buildApprovalProfileSettingsRoute(artifact.id);
        case 'launch_profile': {
            const profileId = artifact.header?.profileId;
            return typeof profileId === 'string' && profileId.length > 0 ? profileRoute(profileId) : artifactViewRoute(artifact.id);
        }
        default: return artifactViewRoute(artifact.id);
    }
}

/**
 * Whether this artifact is a text document: offered to the text editor and open to passage comments.
 * Its kind's policy decides; a structured kind (a dashboard layout) is changed only by its own owner.
 */
export function isArtifactTextDocument(artifact: Pick<ArtifactBrowserArtifact, 'header' | 'rawHeader' | 'title' | 'body'>): boolean {
    return readArtifactBinaryKind(artifact) === null && artifactKindIsTextDocumentV1((artifact.rawHeader ?? artifact.header)?.kind);
}

/** Whether this text document is a table of values (.csv, .tsv), and is read as one. */
export function isArtifactTable(artifact: Pick<ArtifactBrowserArtifact, 'header' | 'rawHeader' | 'title'> & Partial<Pick<DecryptedArtifact, 'provenance'>>): boolean {
    return isArtifactTableDocument({ mime: artifact.rawHeader?.mime ?? artifact.header?.mime, path: artifact.provenance?.source?.path, title: artifact.title });
}

/** Whether everyone who reads this document can comment on its passages: prose, not a page, a table or a code file. */
export function isArtifactProseDocument(artifact: Parameters<typeof isArtifactTextDocument>[0] & Parameters<typeof readArtifactCodeLanguage>[0]): boolean {
    return !isArtifactHtmlHeaderV1(artifact.rawHeader ?? artifact.header) && !readArtifactCodeLanguage(artifact) && !isArtifactTable(artifact) && isArtifactTextDocument(artifact);
}

/**
 * Where an edit link goes instead of the text editor: the kind's own destination, or its view when its
 * policy says it is not a text document. `null` when the text editor may open it.
 */
export function resolveArtifactEditRedirect(artifact: Pick<DecryptedArtifact, 'id' | 'header' | 'rawHeader' | 'sourceServerId'>): string | null {
    if (!opensInArtifactView(artifact)) return resolveArtifactOpenRoute(artifact);
    return isArtifactTextDocument(artifact) ? null : artifactViewRoute(artifact.id);
}

/**
 * Whether an open route is the Artifact reader for this artifact, on the named Home when one is given. A Review reads
 * in that reader too; only its page stands under Reviews.
 */
export function isArtifactReaderRoute(route: string, artifactId: string, serverId?: string): boolean {
    const anchor = serverId === undefined ? undefined : { serverId };
    return route === artifactViewRoute(artifactId, anchor) || route === reviewViewRoute(artifactId, anchor);
}

/** Whether the browser opens this artifact in its own view (beside the list, or as the page). */
export function opensInArtifactView(artifact: Pick<ArtifactBrowserArtifact, 'id' | 'header' | 'rawHeader'> & Pick<DecryptedArtifact, 'sourceServerId'>): boolean {
    return isArtifactReaderRoute(resolveArtifactOpenRoute(artifact), artifact.id);
}

/**
 * Whether Artifacts is where this artifact lives (owner 11-16): it opens in the Artifacts view. A kind whose open route
 * is its own page lives there instead, so a new kind with its own page leaves the default list by itself. Memory opens
 * as its own page but nothing lists memories, so Artifacts stays the place they are found.
 */
export function artifactLivesInArtifacts(artifact: Pick<ArtifactBrowserArtifact, 'id' | 'header' | 'rawHeader'> & Pick<DecryptedArtifact, 'sourceServerId'>): boolean {
    const header = artifact.rawHeader ?? artifact.header ?? {};
    return getArtifactUseTargetV1({ artifactId: artifact.id, header, body: null }).kind === 'memory'
        || opensInArtifactView(artifact);
}

/** Opened private source metadata, never public preview content or caller authority. */
export type ArtifactProvenance = Readonly<ArtifactWorkspaceSourceV1>;

function nonEmptyString(value: unknown): string | null {
    return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

export function readArtifactProvenance(artifact: Pick<DecryptedArtifact, 'provenance'>): ArtifactProvenance | null {
    return artifact.provenance?.source ?? null;
}

type ArtifactEdition = Pick<DecryptedArtifact, 'bodyVersion' | 'header' | 'rawHeader' | 'provenance'>;

/** The conversation exactly this version came from. */
export function readArtifactEditionSessionId(artifact: ArtifactEdition): string | undefined {
    const returned = readArtifactReturnedV1(artifact.provenance);
    if (returned && readReturnedBodyVersionV1(returned) === artifact.bodyVersion) return readReturnedSessionIdV1(returned);
    const source = readArtifactProvenance(artifact);
    return source && 'sessionId' in source ? source.sessionId : undefined;
}

/** The conversation whose Agent made it, also once somebody saved a version after it was given back. */
export function readArtifactMakerSessionId(artifact: ArtifactEdition): string | null {
    const returned = readArtifactReturnedV1(artifact.provenance);
    const savedBy = artifact.provenance?.savedBy;
    return readArtifactEditionSessionId(artifact) ?? (savedBy?.kind === 'agent' ? savedBy.sessionId : null) ?? (returned ? readReturnedSessionIdV1(returned) : null) ?? null;
}

/** What a card previews: the body when it is loaded, else the header's excerpt; never a request. */
export type ArtifactPreview = Exclude<HappierArtifactPreview, { kind: 'markdown' }> | Readonly<{ kind: 'markdown'; text: string }>;

/** The artifact's content language for a code document (from its source path or title), else `null`. */
export function readArtifactCodeLanguage(artifact: Pick<ArtifactBrowserArtifact, 'header' | 'title'> & Pick<DecryptedArtifact, 'provenance'>): string | null {
    return resolveArtifactCodeLanguage({ mime: artifact.header?.mime, path: readArtifactProvenance(artifact)?.path, title: artifact.title });
}

/**
 * One string field of a stored JSON envelope a header excerpt may have clipped. JSON escapes every quote inside a
 * string, so the key's exact bytes can only be a key; a clip inside an escape drops that partial escape.
 */
function readClippedEnvelopeStrings(stored: string, key: string): readonly string[] {
    const marker = `"${key}":"`;
    const values: string[] = [];
    for (let at = stored.indexOf(marker); at >= 0; at = stored.indexOf(marker, at + marker.length)) {
        const start = at + marker.length;
        let end = start;
        while (end < stored.length && stored[end] !== '"') {
            const width = stored[end] !== '\\' ? 1 : stored[end + 1] === 'u' ? 6 : 2;
            if (end + width > stored.length) break;
            end += width;
        }
        try {
            const value: unknown = JSON.parse(`"${stored.slice(start, end)}"`);
            if (typeof value === 'string' && value.length > 0) values.push(value);
        } catch {
            // A value this reader cannot read previews as nothing.
        }
    }
    return values;
}

function readFactLines(facts: readonly string[]): string | undefined {
    return facts.length > 0 ? facts.map((fact) => `- ${fact}`).join('\n') : undefined;
}

/** A skill's own text without its front matter; a skill that is only front matter so far previews its description. */
function readSkillMarkdown(text: string): string | undefined {
    const frontMatter = /^---\r?\n([\s\S]*?)(?:\r?\n---\r?\n?|$)/.exec(text);
    const rest = frontMatter ? text.slice(frontMatter[0].length).trim() : text.trim();
    return rest || (frontMatter ? /^description:\s*(.+)$/m.exec(frontMatter[1]!)?.[1]?.trim() : undefined);
}

function decodeSkillBase64(contentBase64: string): string {
    return new TextDecoder('utf-8', { fatal: false }).decode(decodeBase64(contentBase64, 'base64'));
}

/** Find the active index in a JSON prefix, skipping strings and fields nested in other values. */
function readClippedMemoryIndex(stored: string): string {
    let depth = 0;
    let start = -1;
    for (const token of stored.matchAll(/("index"\s*:\s*\[)|"(?:[^"\\]|\\[\s\S])*(?:"|\\?$)|[{}\[\]]/g)) {
        const value = token[0];
        if (token[1] || value === '[') {
            if (token[1] && depth === 1) start = token.index + value.length;
            depth++;
        } else if (value === ']' || value === '}') {
            depth--;
            if (start >= 0 && depth === 1) return stored.slice(start, token.index);
        } else if (value === '{') {
            depth++;
        }
    }
    return start < 0 ? '' : stored.slice(start);
}

/** The authored text inside a kind's stored envelope; a list read only has the excerpt, so a long one arrives clipped. */
function readClippedEnvelopeText(kind: string, stored: string): string | undefined {
    switch (kind) {
        case 'prompt_doc.v2': return readClippedEnvelopeStrings(stored, 'markdown')[0];
        case 'role.v1': {
            const retained = readClippedEnvelopeStrings(stored, 'instructions')[0];
            if (retained !== undefined) return retained;
            // Keep the search inside the instructions array, including a final clipped string.
            const entries = /"instructions":\[((?:[^"\]]|"(?:[^"\\]|\\.)*(?:"|\\?$))*)/s.exec(stored)?.[1];
            return entries === undefined ? undefined
                : readRoleInlineInstructionsV1(readClippedEnvelopeStrings(entries, 'text').flatMap(roleInstructionsFromTextV1));
        }
        case 'memory_doc.v1': return readFactLines(readClippedEnvelopeStrings(readClippedMemoryIndex(stored), 'text'));
        case 'prompt_bundle.v2': {
            const entry = stored.indexOf('"path":"SKILL.md"');
            const content = entry < 0 ? undefined : readClippedEnvelopeStrings(stored.slice(entry), 'contentBase64')[0];
            if (content === undefined) return undefined;
            // Whole base64 quads only, and no replacement mark for a character the clip cut in half.
            return readSkillMarkdown(decodeSkillBase64(content.slice(0, content.length - content.length % 4)).replace(/\uFFFD+$/, ''));
        }
        default: return readClippedEnvelopeStrings(stored, 'description')[0];
    }
}

function readEnvelopeText(kind: string, stored: string): string | undefined {
    let content: unknown;
    try {
        content = JSON.parse(stored);
    } catch {
        return readClippedEnvelopeText(kind, stored);
    }
    switch (kind) {
        case 'prompt_doc.v2': {
            const parsed = PromptDocBodyV1Schema.safeParse(content);
            return parsed.success ? parsed.data.markdown : undefined;
        }
        case 'role.v1': {
            const parsed = createStoredReadSchema(RoleArtifactV1Schema).safeParse(content);
            return parsed.success ? readRoleInlineInstructionsV1(parsed.data.instructions) : undefined;
        }
        case 'memory_doc.v1': {
            const parsed = MemoryDocBodyV1StoredSchema.safeParse(content);
            return parsed.success ? readFactLines(parsed.data.index.map((fact) => fact.text)) : undefined;
        }
        case 'prompt_bundle.v2': {
            const parsed = PromptBundleBodyV1Schema.safeParse(content);
            const entry = parsed.success
                ? parsed.data.entries.find((candidate) => candidate.path === 'SKILL.md' && candidate.contentKind === 'utf8')
                : undefined;
            return entry ? readSkillMarkdown(decodeSkillBase64(entry.contentBase64)) : undefined;
        }
        default: {
            // Configuration is not prose: all it says about itself is what it is for.
            const record = readRecord(content);
            return nonEmptyString(readRecord(kind === 'launch-profile.v1' ? record?.profile : content)?.description) ?? undefined;
        }
    }
}

function readRecord(value: unknown): Readonly<Record<string, unknown>> | null {
    return typeof value === 'object' && value !== null ? value as Readonly<Record<string, unknown>> : null;
}

/** The kinds whose stored body is an envelope around what the card should show. */
const ENVELOPE_KINDS: ReadonlySet<unknown> = new Set(['prompt_doc.v2', 'role.v1', 'memory_doc.v1', 'prompt_bundle.v2', 'launch-profile.v1', 'widget-definition.v1']);

/** What a stored body says to a reader: an envelope's own text, or the body as it is. */
export function readArtifactBodyText(artifact: Pick<DecryptedArtifact, 'header' | 'rawHeader'>, body: string): string {
    const kind = (artifact.rawHeader ?? artifact.header)?.kind;
    return (ENVELOPE_KINDS.has(kind) ? readEnvelopeText(String(kind), body) : undefined) ?? body;
}

/** JSON, not prose: a bracket opening an object or array, not one opening a sentence or a link. */
const STORED_JSON_TEXT = /^\s*(?:\{\s*"|\[\s*["{[])/;
const EMPTY_JSON_TEXT = /^\s*(?:\{\s*\}|\[\s*\])\s*$/;

/** The heading a text opens on when it says the title's own words (a Prompt's "# Happier guide"): its level, and where it ends. */
function readTitleHeading(text: string, title: string | null | undefined): Readonly<{ level: number; end: number }> | null {
    const wanted = title?.trim().replace(/\s+/g, ' ').toLocaleLowerCase();
    if (!wanted) return null;
    const match = /^\s*(#{1,6})[ \t]+([^\n]*)(?:\n|$)/.exec(text);
    if (!match || match[2]!.trim().replace(/\s+/g, ' ').toLocaleLowerCase() !== wanted) return null;
    return { level: match[1]!.length, end: match[0].length };
}

/** A card would show that title twice, in the band and under it. Its own title stays; the band starts with what follows. */
function withoutTitleHeading(text: string, title: string | null | undefined): string {
    const heading = readTitleHeading(text, title);
    return heading ? text.slice(heading.end).replace(/^\s*\n/, '') : text;
}

/**
 * Whether an opened document names itself: its text begins with its title as the page's first-level heading, so its page
 * needs no second one. `null` while neither the text nor the excerpt its row carries is there to tell.
 */
export function artifactTextNamesItself(artifact: DecryptedArtifact): boolean | null {
    if (!isArtifactProseDocument(artifact)) return false;
    const stored = artifact.body === undefined ? nonEmptyString(artifact.header?.excerpt) : typeof artifact.body === 'string' ? artifact.body : '';
    return stored === null ? null : readTitleHeading(readArtifactBodyText(artifact, stored), artifact.title)?.level === 1;
}

function markdownPreview(text: string, title: string | null | undefined): ArtifactPreview {
    const shown = withoutTitleHeading(text, title);
    return shown.trim() ? { kind: 'markdown', text: shown } : { kind: 'none' };
}

export function readArtifactPreview(artifact: Pick<DecryptedArtifact, 'id' | 'header' | 'rawHeader' | 'title' | 'body' | 'provenance'>): ArtifactPreview {
    const header = artifact.rawHeader ?? artifact.header;
    if (getArtifactUseTargetV1({ artifactId: artifact.id, header: header ?? {}, body: null }).kind === 'approval') return { kind: 'none' };
    if (ENVELOPE_KINDS.has(header?.kind)) {
        const stored = artifact.body === undefined ? header?.excerpt : artifact.body;
        if (typeof stored !== 'string') return { kind: 'none' };
        const clipped = deriveArtifactExcerptV1(readEnvelopeText(String(header?.kind), stored) ?? null);
        return clipped ? markdownPreview(clipped, artifact.title) : { kind: 'none' };
    }
    if (header?.kind === 'work-board.v1' && header.v === 1) {
        if (artifact.body !== undefined) {
            try {
                const board = readWorkBoardArtifactV1({ artifactId: artifact.id, header, body: artifact.body });
                return board ? { kind: 'board', layout: buildWorkBoardPreviewLayoutV1(board) } : { kind: 'none' };
            } catch { return { kind: 'none' }; }
        }
        const parsed = WorkBoardPreviewLayoutV1Schema.safeParse(header.previewLayout);
        return parsed.success ? { kind: 'board', layout: parsed.data } : { kind: 'none' };
    }
    if (header?.kind === 'workflow-definition.v1') {
        let labels: readonly string[] | undefined;
        if (typeof artifact.body === 'string') {
            try {
                const parsed = WorkflowDefinitionArtifactBodyV1ReadSchema.safeParse(JSON.parse(artifact.body));
                if (!parsed.success) return { kind: 'none' };
                labels = workflowDefinitionPreviewStepsV1(parsed.data.definition.blocks);
            } catch { return { kind: 'none' }; }
        } else {
            const parsed = WorkflowDefinitionArtifactHeaderV1Schema.shape.previewSteps.safeParse(header.previewSteps);
            if (parsed.success) labels = parsed.data;
        }
        return labels ? { kind: 'workflow', steps: labels.map((title) => ({ title })) } : { kind: 'none' };
    }
    if (isArtifactHtmlHeaderV1(artifact.rawHeader ?? artifact.header)) return { kind: 'html', name: artifact.title ?? '' };
    if (artifact.body !== null && typeof artifact.body === 'object') {
        const reference = artifact.body;
        return reference.mime.startsWith('image/') ? { kind: 'image', name: artifact.title ?? '' }
            : { kind: 'file', name: artifact.title ?? '', mime: reference.mime, sizeBytes: reference.sizeBytes };
    }
    const mime = nonEmptyString(artifact.header?.mime);
    if (mime?.startsWith('image/')) return { kind: 'image', name: artifact.title ?? '' };
    const text = typeof artifact.body === 'string' && artifact.body.length > 0
        ? artifact.body
        : nonEmptyString(artifact.header?.excerpt);
    if (!text) return { kind: 'none' };
    const clipped = deriveArtifactExcerptV1(text);
    if (clipped === undefined) return { kind: 'none' };
    const table = isArtifactTable(artifact) ? readArtifactTable(clipped, true) : null;
    if (table) return { kind: 'table', ...table };
    const language = readArtifactCodeLanguage(artifact);
    if (language) return { kind: 'code', text: clipped, language };
    if (EMPTY_JSON_TEXT.test(clipped)) return { kind: 'none' };
    if (!STORED_JSON_TEXT.test(clipped)) return markdownPreview(clipped, artifact.title);
    // A kind this client has no reader for keeps its record to itself; an ordinary document of JSON is code.
    return typeof header?.kind === 'string' ? { kind: 'none' } : { kind: 'code', text: clipped, language: 'JSON' };
}

export type ArtifactBrowserSort = ArtifactListSortV1;
/** `home` (the default) lists what lives in Artifacts; `all` the whole library; a kind only that kind. */
export type ArtifactBrowserKindFilter = ArtifactBrowserKind | 'all' | 'home';
export type ArtifactBrowserFilter = Readonly<{ query: string; kind: ArtifactBrowserKindFilter; sort: ArtifactBrowserSort }>;

export type ArtifactBrowserRow<T extends ArtifactBrowserArtifact = DecryptedArtifact> = Readonly<{
    key: string;
    kind: ArtifactBrowserKind;
    artifact: T;
    folderId: string | null;
    tags: readonly string[];
    organizationError?: 'invalid-stored-content';
}>;

export type ArtifactBrowserOrganization = Readonly<{
    folders?: PromptFoldersV1 | null;
    collapsedFolderIds?: ReadonlySet<string>;
}>;

/** Whether a classified artifact is listed under the chosen kind. The rows and the tree share this one rule. */
function artifactMatchesBrowserKind(filterKind: ArtifactBrowserFilter['kind'], kind: ArtifactBrowserRow['kind'],
    artifact: Parameters<typeof artifactLivesInArtifacts>[0]): boolean {
    return filterKind === 'home' ? artifactLivesInArtifacts(artifact) : filterKind === 'all' || kind === filterKind;
}

export type ClassifiedArtifactBrowserBaseline<T extends ArtifactBrowserArtifact = DecryptedArtifact> = Readonly<{
    allRows: readonly ArtifactBrowserRow<T>[];
    counts: ReadonlyMap<ArtifactBrowserKind, number>;
    total: number;
    eligibleKeys: readonly string[];
    eligibleArtifacts: readonly T[];
    byId: ReadonlyMap<string, T>;
}>;

/** Classify and resolve personal folder organization for a single artifact without building collection-wide Maps or sorting. */
const NO_FOLDERS: object = {};
// The store keeps an unchanged artifact's object, so one listed write re-projects only that artifact
// and every other row keeps its identity for the Collection cells.
const projectedRows = new WeakMap<object, WeakMap<ArtifactBrowserArtifact, ArtifactBrowserRow<ArtifactBrowserArtifact> | null>>();

export function projectArtifactBrowserRow<T extends ArtifactBrowserArtifact>(
    artifact: T,
    folders?: PromptFoldersV1 | null,
): ArtifactBrowserRow<T> | null {
    const scope = folders ?? NO_FOLDERS;
    let rows = projectedRows.get(scope);
    if (rows === undefined) projectedRows.set(scope, rows = new WeakMap());
    if (rows.has(artifact)) return rows.get(artifact) as ArtifactBrowserRow<T> | null;
    const row = projectUncachedArtifactBrowserRow(artifact, folders);
    rows.set(artifact, row);
    return row;
}

function projectUncachedArtifactBrowserRow<T extends ArtifactBrowserArtifact>(
    artifact: T,
    folders?: PromptFoldersV1 | null,
): ArtifactBrowserRow<T> | null {
    const kind = classifyArtifactBrowserKind(artifact);
    if (kind === null) return null;
    let placement: ReturnType<typeof resolveArtifactOrganizationHeaderV1> = {};
    let organizationError: ArtifactBrowserRow<T>['organizationError'];
    if (folders) {
        try {
            placement = resolveArtifactOrganizationHeaderV1({
                artifactId: artifact.id,
                organization: folders,
                header: artifact.rawHeader ?? artifact.header ?? {},
                owned: artifact.access === 'owner',
            });
        } catch { organizationError = 'invalid-stored-content'; }
    }
    return {
        key: artifact.id,
        kind,
        artifact,
        folderId: placement.folderId ?? null,
        tags: placement.tags ?? [],
        ...(organizationError ? { organizationError } : {}),
    };
}

/** Single-pass baseline: classifies every listed artifact and resolves its organization once for rows, counts, selection, and tree views. */
export function classifyAndOrganizeArtifacts<T extends ArtifactBrowserArtifact>(
    artifacts: readonly T[],
    folders?: PromptFoldersV1 | null,
): ClassifiedArtifactBrowserBaseline<T> {
    const allRows: ArtifactBrowserRow<T>[] = [];
    const counts = new Map<ArtifactBrowserKind, number>();
    const eligibleKeys: string[] = [];
    const eligibleArtifacts: T[] = [];
    const byId = new Map<string, T>();
    for (const artifact of artifacts) {
        byId.set(artifact.id, artifact);
        const row = projectArtifactBrowserRow(artifact, folders);
        if (row === null) continue;
        allRows.push(row);
        counts.set(row.kind, (counts.get(row.kind) ?? 0) + 1);
        eligibleKeys.push(row.key);
        eligibleArtifacts.push(row.artifact);
    }
    return { allRows, counts, total: allRows.length, eligibleKeys, eligibleArtifacts, byId };
}

/** Filter and sort already-classified rows without re-classifying or re-parsing folder organization headers. */
export function filterAndSortArtifactBrowserRows<T extends ArtifactBrowserArtifact>(
    allRows: readonly ArtifactBrowserRow<T>[],
    filter: ArtifactBrowserFilter,
    folders?: PromptFoldersV1 | null,
): readonly ArtifactBrowserRow<T>[] {
    const needle = filter.query.trim().toLocaleLowerCase();
    const folderNames = needle
        ? new Map((folders?.folders ?? []).map(folder => [folder.id, folder.name]))
        : null;
    const rows: ArtifactBrowserRow<T>[] = [];
    for (const row of allRows) {
        // A search under Home spans every kind; any other chosen kind still narrows it.
        if (!(filter.kind === 'home' && needle) && !artifactMatchesBrowserKind(filter.kind, row.kind, row.artifact)) continue;
        if (needle && ![row.artifact.title ?? '', folderNames?.get(row.folderId ?? '') ?? '', ...row.tags].join('\n').toLocaleLowerCase().includes(needle)) continue;
        rows.push(row);
    }
    const byTitle = (a: ArtifactBrowserRow<T>, b: ArtifactBrowserRow<T>) =>
        compareArtifactTitlesV1(a.artifact.title, b.artifact.title);
    rows.sort(filter.sort === 'title_asc' ? byTitle
        : filter.sort === 'size_desc' ? (a, b) => compareArtifactStoredSizeV1(
            a.artifact.storedSizeBytes, b.artifact.storedSizeBytes, a.artifact.title, b.artifact.title)
        : filter.sort === 'created_desc' ? (a, b) => (b.artifact.createdAt ?? 0) - (a.artifact.createdAt ?? 0) || byTitle(a, b)
            : (a, b) => (b.artifact.updatedAt ?? 0) - (a.artifact.updatedAt ?? 0) || byTitle(a, b));
    return rows;
}

/** Listed kinds in the chosen order, searched through title and private organization; a search spans every kind but a chosen one. */
export function projectArtifactBrowserRows<T extends ArtifactBrowserArtifact>(
    artifacts: readonly T[],
    filter: ArtifactBrowserFilter,
    organization: ArtifactBrowserOrganization = {},
): readonly ArtifactBrowserRow<T>[] {
    return filterAndSortArtifactBrowserRows(
        classifyAndOrganizeArtifacts(artifacts, organization.folders).allRows,
        filter,
        organization.folders,
    );
}

export type ArtifactBrowserTreeNode<T extends ArtifactBrowserArtifact = DecryptedArtifact> = HappierTreeNode & Readonly<{
    title: string;
}> & (Readonly<{ kind: 'branch'; folder: PromptFolderEntryV1 }> | Readonly<{ kind: 'leaf'; row: ArtifactBrowserRow<T> }>);

/** Visible rows for the shared Tree from an already-classified baseline. */
export function projectArtifactBrowserTreeFromClassifiedRows<T extends ArtifactBrowserArtifact>(
    classifiedRows: readonly ArtifactBrowserRow<T>[],
    filter: ArtifactBrowserFilter,
    organization: ArtifactBrowserOrganization = {},
): readonly ArtifactBrowserTreeNode<T>[] {
    const searching = filter.query.trim().length > 0;
    const allRows = !searching && filter.kind !== 'all'
        ? filterAndSortArtifactBrowserRows(classifiedRows, { ...filter, kind: 'all' }, organization.folders)
        : filterAndSortArtifactBrowserRows(classifiedRows, filter, organization.folders);
    const rows = !searching && filter.kind !== 'all'
        ? allRows.filter(row => artifactMatchesBrowserKind(filter.kind, row.kind, row.artifact))
        : allRows;
    const folders = new Map((organization.folders?.folders ?? []).map(folder => [folder.id, folder]));
    const parentById = new Map<string, string | null>();
    for (const folder of folders.values()) {
        const seen = new Set<string>([folder.id]);
        let parent = folder.parentId ?? null;
        while (parent && folders.has(parent) && !seen.has(parent)) {
            seen.add(parent); parent = folders.get(parent)?.parentId ?? null;
        }
        // Retained malformed topology remains visible; display never repairs persisted data.
        parentById.set(folder.id, parent && (seen.has(parent) || !folders.has(parent)) ? null : folder.parentId ?? null);
    }
    const included = new Set<string>();
    const include = (folderId: string | null) => {
        let id = folderId;
        while (id && folders.has(id) && !included.has(id)) { included.add(id); id = parentById.get(id) ?? null; }
    };
    if (!searching && filter.kind === 'all') for (const id of folders.keys()) included.add(id);
    else if (!searching) {
        // A kind narrows what is listed, not where it can be filed: a folder holding nothing stays a place to file into
        // (a folder just made under a kind would otherwise vanish); one holding only other kinds is left out.
        const occupied = new Set<string>();
        for (const row of allRows) {
            let id = row.folderId;
            while (id && folders.has(id) && !occupied.has(id)) { occupied.add(id); id = parentById.get(id) ?? null; }
        }
        for (const id of folders.keys()) if (!occupied.has(id)) include(id);
    }
    for (const row of rows) include(row.folderId);
    const children = new Map<string | null, PromptFolderEntryV1[]>();
    for (const folder of folders.values()) {
        if (!included.has(folder.id)) continue;
        const parent = parentById.get(folder.id) ?? null;
        const siblings = children.get(parent) ?? []; siblings.push(folder); children.set(parent, siblings);
    }
    for (const siblings of children.values()) siblings.sort((a, b) => compareArtifactTitlesV1(a.name, b.name));
    const leaves = new Map<string | null, ArtifactBrowserRow<T>[]>();
    for (const row of rows) {
        const parent = row.folderId && folders.has(row.folderId) ? row.folderId : null;
        const siblings = leaves.get(parent) ?? []; siblings.push(row); leaves.set(parent, siblings);
    }
    const nodes: ArtifactBrowserTreeNode<T>[] = [];
    const append = (parentId: string | null, depth: number) => {
        const parentKey = parentId === null ? null : `folder:${parentId}`;
        for (const folder of children.get(parentId) ?? []) {
            const expanded = searching || !organization.collapsedFolderIds?.has(folder.id);
            nodes.push({ key: `folder:${folder.id}`, parentKey, depth, kind: 'branch', expanded, title: folder.name, folder });
            if (expanded) append(folder.id, depth + 1);
        }
        for (const row of leaves.get(parentId) ?? []) nodes.push({ key: `artifact:${row.key}`, parentKey,
            depth, kind: 'leaf', expanded: false, title: row.artifact.title ?? '', row });
    };
    append(null, 0);
    return nodes;
}

/** Visible rows for the shared Tree. Filtering keeps the ancestors of matching leaves. */
export function projectArtifactBrowserTree<T extends ArtifactBrowserArtifact>(artifacts: readonly T[], filter: ArtifactBrowserFilter,
    organization: ArtifactBrowserOrganization = {}): readonly ArtifactBrowserTreeNode<T>[] {
    return projectArtifactBrowserTreeFromClassifiedRows(
        classifyAndOrganizeArtifacts(artifacts, organization.folders).allRows,
        filter,
        organization,
    );
}

/** How many listed artifacts were saved at or after `sinceMs`: the same rows the total counts, never more. */
export function countArtifactBrowserSavedSince(artifacts: readonly ArtifactBrowserArtifact[], sinceMs: number): number {
    let count = 0;
    for (const artifact of artifacts) {
        if ((artifact.createdAt ?? 0) >= sinceMs && classifyArtifactBrowserKind(artifact) !== null) count += 1;
    }
    return count;
}

/** How many listed artifacts each kind holds (for the kind filter); kinds with none are omitted. */
export function countArtifactBrowserKinds(artifacts: readonly DecryptedArtifact[]): ReadonlyMap<ArtifactBrowserKind, number> {
    const counts = new Map<ArtifactBrowserKind, number>();
    for (const artifact of artifacts) {
        const kind = classifyArtifactBrowserKind(artifact);
        if (kind !== null) counts.set(kind, (counts.get(kind) ?? 0) + 1);
    }
    return counts;
}
