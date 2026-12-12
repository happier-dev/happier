import * as React from 'react';
import type { CustomModalInjectedProps } from '@/modal/types';
import { t } from '@/text';
import { classifyArtifactBrowserKind } from '@/components/artifacts/artifactBrowserModel';
import { artifactKindLabel } from '@/components/artifacts/artifactKindPresentation';
import { useWorkBoard } from '@/components/boards/model/useWorkBoards';
import { describeBoardItemCount } from '@/components/boards/model/boardCards';
import { useBoardLiveSummary } from '@/components/boards/model/useBoardContent';
import type { WorkBoardV1 } from '@happier-dev/protocol/boards/workBoardV1';
import { presentShareSheet, type ShareSheetAnchor } from '../presentShareSheet';
import { useDeviceType } from '@/utils/platform/responsive';
import { DocumentShareSheet, type DocumentShareSheetProps } from './DocumentShareSheet';
import type { DesignRepoShareIntent } from './designPreviewShareSubject';
import { DocumentSignedInLinkSection } from './DocumentSignedInLinkSection';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useProjectSourceName } from '@/components/projects/sources/useProjectSources';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';

type DocumentShareModalProps = CustomModalInjectedProps & Omit<DocumentShareSheetProps, 'onRequestClose' | 'presentation'>;

function DocumentShareModal(props: DocumentShareModalProps): React.ReactElement {
    const { onClose, setChrome, ...sheet } = props;
    // The card's head carries Copy link and the level meanings, beside the title (lab two-tab sheet). A phone sheet's
    // head would stack them on a row of their own under the title, so there they stay in the sheet (footer and list).
    const phone = useDeviceType() === 'phone';
    const publishHeaderActions = React.useCallback((actions: React.ReactNode) => setChrome?.({ kind: 'card', actions }), [setChrome]);
    return <DocumentShareSheet {...sheet} presentation="full" onRequestClose={onClose}
        {...(setChrome && !phone ? { publishHeaderActions } : {})} />;
}

/** The Project a Source-scoped item belongs to, read through the Source name owner; nothing until it is known. */
function ShareIdentityProject(props: Readonly<{ serverId: string; projectSourceId: string; lead: string; trail: string }>) {
    const { binding } = useServerCredentialAccountScopeBinding(props.serverId);
    const project = useProjectSourceName(binding, props.projectSourceId);
    return <>{[props.lead, project, props.trail].filter(Boolean).join(' · ')}</>;
}

function LoadedBoardShareIdentity(props: Readonly<{ board: WorkBoardV1; kindLabel: string }>): React.ReactElement {
    const summary = useBoardLiveSummary(props.board);
    if (summary.itemCount === null) return <>{props.kindLabel}</>;
    return <>{props.kindLabel} · {describeBoardItemCount(summary.itemCount, summary.undetermined)}</>;
}

/** The open sheet mounts the existing Board membership/count owner, not a saved preview count. */
function BoardShareIdentity(props: Readonly<{ artifactId: string; kindLabel: string }>): React.ReactElement {
    const board = useWorkBoard(props.artifactId);
    return board ? <LoadedBoardShareIdentity board={board} kindLabel={props.kindLabel} /> : <>{props.kindLabel}</>;
}

/**
 * The one share action for documents: a host's existing share slot (a workflow, role or launch
 * profile) calls this with the document and its name; the sheet does the rest.
 */
export function showDocumentShareSheet(params: Omit<DocumentShareSheetProps, 'onRequestClose' | 'presentation'> & Readonly<{
    name: string;
    /** The item's owner can name a kind outside the Artifacts browser vocabulary. */
    kindLabel?: string;
    /** Context only, for example "6 steps". */
    subtitle?: string;
    /** The Project Source the item lives in; its name joins the identity once the Source owner answers. */
    projectSourceId?: string;
    /** The Share control (or ⋯) it came from; the sheet hangs from it on wide layouts. */
    anchor?: ShareSheetAnchor;
}>): void {
    const { name, kindLabel: ownerKindLabel, subtitle, anchor, projectSourceId, ...sheet } = params;
    const kind = classifyArtifactBrowserKind({ id: sheet.artifactId, header: { kind: sheet.kind } }) ?? 'document';
    const kindLabel = ownerKindLabel ?? artifactKindLabel(kind);
    // Kind · Project · version: the facts the item has, each left out when it is not known.
    const trail = [sheet.revision ? t('artifacts.browser.facts.version', { n: sheet.revision.bodyVersion }) : undefined, subtitle?.trim()]
        .filter(Boolean).join(' · ');
    const serverId = sheet.scope?.serverId;
    const identity = kind === 'board' ? <BoardShareIdentity artifactId={sheet.artifactId} kindLabel={kindLabel} />
        : projectSourceId && serverId ? <ShareIdentityProject serverId={serverId} projectSourceId={projectSourceId} lead={kindLabel} trail={trail} />
        : [kindLabel, trail].filter(Boolean).join(' · ');
    presentShareSheet({ component: DocumentShareModal, props: sheet, testID: 'document-share-modal',
        title: t('shareSheet.documents.shareTitle', { name }), subtitle: identity, ...(anchor ? { anchor } : {}) });
}

function RepoDocumentShareModal(props: CustomModalInjectedProps & Readonly<{ scope: ServerAccountScope; repo: DesignRepoShareIntent }>) {
    return <DocumentShareSheet scope={props.scope} repo={props.repo} />;
}

export function showDesignRepoShareSheet(scope: ServerAccountScope, repo: DesignRepoShareIntent): void {
    presentShareSheet({ component: RepoDocumentShareModal, props: { scope, repo }, testID: 'document-share-modal',
        title: t('shareSheet.documents.shareTitle', { name: repo.name }) });
}

type IssuedDocumentLink = Readonly<{ shareUrl: string; scope: ServerAccountScope; audience: 'anonymous' | 'signed_in' }>;

function IssuedDocumentLinkModal(props: CustomModalInjectedProps & IssuedDocumentLink) {
    return <DocumentSignedInLinkSection value disabled onChange={() => {}} shareUrl={props.shareUrl}
        scope={props.scope} audience={props.audience} idPrefix="" />;
}

/** Agent replies retain only the release receipt; the answering App receives the capability privately. */
export function showIssuedDocumentLink(params: IssuedDocumentLink): void {
    presentShareSheet({ component: IssuedDocumentLinkModal, props: params,
        title: t(params.audience === 'signed_in' ? 'botTemplates.signedInLink' : 'session.sharing.publicLink'),
        testID: 'document-issued-link', fit: 'content' });
}
