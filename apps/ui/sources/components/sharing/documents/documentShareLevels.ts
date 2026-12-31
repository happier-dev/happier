import type { ArtifactAccessLevelV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { APPROVAL_PROFILE_ARTIFACT_KIND_V1, DESIGN_SYSTEM_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { artifactKindIsTextDocumentV1, artifactKindRequiresTextBodyV1, getArtifactKindPolicyV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { WIDGET_DEFINITION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/widgets/widgetDefinitionArtifactV1';
import { WIDGET_SURFACE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/widgets/widgetSurfaceArtifactV1';
import { classifyArtifactBrowserKind } from '@/components/artifacts/artifactBrowserModel';
import { t } from '@/text';
import type { ShareLevelPresentation } from '../shareSheetTypes';
import type { DocumentShareKind } from './documentShareAdapter';

/** Kinds whose reader has no true sentence yet, while Edit and Admin write and share through the ordinary Artifact owner. */
const EDIT_AND_ADMIN_HELP_ONLY_KINDS: ReadonlySet<string> = new Set([
    WIDGET_SURFACE_ARTIFACT_KIND_V1,
    APPROVAL_PROFILE_ARTIFACT_KIND_V1,
    DESIGN_SYSTEM_ARTIFACT_KIND_V1,
]);

function documentUseHelp(artifactId: string, kind: DocumentShareKind, readersComment?: boolean): string | undefined {
    switch (kind) {
        case REVIEW_ARTIFACT_KIND_V1: return t('shareSheet.documents.help.reviewView');
        case DESIGN_WORK_ARTIFACT_KIND_V1: return t('shareSheet.documents.help.viewAndComment');
        case 'workflow-definition.v1': return t('shareSheet.documents.help.workflowUse');
        case 'role.v1': return t('shareSheet.documents.help.roleUse');
        case 'launch-profile.v1': return t('shareSheet.documents.help.profileUse');
        case 'bot_template.v1': return t('shareSheet.documents.help.documentUse');
    }
    switch (classifyArtifactBrowserKind({ id: artifactId, header: kind === null ? null : { title: null, kind } })) {
        case 'prompt': return t('shareSheet.documents.help.promptUse');
        case 'board': return t('shareSheet.documents.help.boardUse');
        case 'memory': return t('shareSheet.documents.help.documentUse');
    }
    // Only an ordinary document reads as one: a kind with its own owner never borrows the document's sentence.
    return artifactKindIsTextDocumentV1(kind) && !artifactKindRequiresTextBodyV1(kind)
        ? t(readersComment ? 'shareSheet.documents.help.viewAndComment' : 'shareSheet.documents.help.documentUse') : undefined;
}

/** What a level allows on this kind, or nothing where the kind has no sentence of its own. */
function documentLevelHelp(artifactId: string, kind: DocumentShareKind, access: ArtifactAccessLevelV1, readersComment?: boolean): string | undefined {
    const use = documentUseHelp(artifactId, kind, readersComment);
    if (access === 'view') return use;
    // What each role allows on a Review (FINALISE B9): Edit decides findings, Admin manages sharing.
    if (kind === REVIEW_ARTIFACT_KIND_V1) return access === 'edit' ? t('shareSheet.documents.help.reviewEdit') : t('shareSheet.documents.help.reviewAdmin');
    // Only its owner drafts and releases a Bot template, so Edit and Admin add nothing there.
    if (kind === 'bot_template.v1' || (use === undefined && !(kind !== null && EDIT_AND_ADMIN_HELP_ONLY_KINDS.has(kind)))) return undefined;
    return access === 'edit' ? t('shareSheet.documents.help.editForEveryone') : t('shareSheet.documents.help.adminOwnerShares');
}

/** One level's name and, where it has one, its meaning. */
export function documentLevel(artifactId: string, kind: DocumentShareKind, access: ArtifactAccessLevelV1, readersComment?: boolean): ShareLevelPresentation {
    const help = documentLevelHelp(artifactId, kind, access, readersComment);
    return { label: documentShareAccessLabel(artifactId, kind, access), ...(help ? { help } : {}) };
}

/** Document and saved widget definition grants give read access. */
function documentViewLabel(artifactId: string, kind: DocumentShareKind): string {
    if (kind === 'bot_template.v1') return t('botTemplates.canCopy');
    if (kind === 'widget-area-layout.v1' || kind === WIDGET_DEFINITION_ARTIFACT_KIND_V1) return t('shareSheet.levels.canView');
    // A Review's View role reads it and joins its conversation (FINALISE B9).
    if (kind === REVIEW_ARTIFACT_KIND_V1) return t('shareSheet.documents.levels.canComment');
    const browserKind = classifyArtifactBrowserKind({ id: artifactId, header: kind === null ? null : { title: null, kind } });
    return browserKind === 'document' || browserKind === 'memory' || browserKind === 'board'
        ? t('shareSheet.levels.canView')
        : t('shareSheet.documents.levels.canUse');
}

/** Deployment Link guests can only read; the Environment owner decides writes. Kinds never shared by name have no level to change. */
export function documentShareOffersOnlyView(kind: DocumentShareKind | undefined): boolean {
    return kind === DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 || !getArtifactKindPolicyV1(kind).peopleSharingAllowed;
}

/** One recipient-level vocabulary for the sheet and compact document summaries. */
export function documentShareAccessLabel(artifactId: string, kind: DocumentShareKind, access: ArtifactAccessLevelV1): string {
    return access === 'view' || documentShareOffersOnlyView(kind) ? documentViewLabel(artifactId, kind)
        : access === 'edit' ? t('shareSheet.documents.levels.canEdit') : t('shareSheet.documents.levels.admin');
}
