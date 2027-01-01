import type { IconName } from '@/components/ui/icons/Icon';
import { t } from '@/text';

import type { ArtifactBrowserKind, ArtifactBrowserKindFilter, ArtifactViewKind } from './artifactBrowserModel';

/** Each kind's mark: the same glyph its own destination uses (Boards, Workflows, Prompts, Roles, Launch profiles, a Review's summary). */
export const ARTIFACT_KIND_ICONS: Readonly<Record<ArtifactViewKind, IconName>> = {
    document: 'file-text',
    page: 'browsers',
    table: 'table',
    pdf: 'file-text',
    image: 'image',
    file: 'file',
    office: 'file-text',
    prompt: 'books',
    memory: 'bookmark',
    board: 'squares-four',
    widget: 'squares-four',
    workflow: 'tree-structure',
    role: 'users',
    launchProfile: 'person',
    dashboard: 'squares-four',
    review: 'list-checks',
    design: 'pencil-simple',
    designSystem: 'pencil-simple',
    assetPack: 'image',
};

/** A kind's name for one artifact ("Board"). */
export function artifactKindLabel(kind: ArtifactViewKind): string {
    switch (kind) {
        case 'document': return t('artifacts.browser.kindOne.document');
        case 'page': return t('sessionWork.cameBack.kind.page');
        case 'table': return t('sessionWork.cameBack.kind.table');
        case 'pdf': return t('files.kind.pdf');
        case 'image': return t('files.kind.image');
        case 'file': return t('files.kind.binary');
        case 'office': return t('files.kind.office');
        case 'prompt': return t('artifacts.browser.kindOne.prompt');
        case 'memory': return t('artifacts.browser.kindOne.memory');
        case 'board': return t('artifacts.browser.kindOne.board');
        case 'widget': return t('artifacts.browser.kindOne.widget');
        case 'workflow': return t('artifacts.browser.kindOne.workflow');
        case 'role': return t('artifacts.browser.kindOne.role');
        case 'launchProfile': return t('artifacts.browser.kindOne.launchProfile');
        case 'dashboard': return t('artifacts.browser.kindOne.dashboard');
        case 'review': return t('detailsSurface.review.title');
        case 'design': return t('artifacts.browser.kindOne.design');
        case 'designSystem': return t('artifacts.browser.kindOne.designSystem');
        case 'assetPack': return t('capabilities.store.kindWord.asset');
    }
}

/** Why the page is empty after a press, in the words of what was pressed ("Couldn't open this page"). */
export function artifactOpenFailedTitle(kind: ArtifactViewKind | null): string {
    switch (kind) {
        case 'page': return t('sessionWork.cameBack.couldNotOpen.page');
        case 'image': return t('sessionWork.cameBack.couldNotOpen.picture');
        case 'document':
        case 'office':
        case 'pdf': return t('sessionWork.cameBack.couldNotOpen.document');
        case 'file': return t('sessionWork.cameBack.couldNotOpen.file');
        default: return t('sessionWork.cameBack.couldNotOpen.other');
    }
}

/**
 * What one artifact is, as its card, row and header say it: a code document names its language
 * ("TypeScript") with the code mark; every other artifact says its kind.
 */
export function artifactKindFact(kind: ArtifactViewKind, language: string | null): Readonly<{ label: string; icon: IconName }> {
    return language !== null && kind === 'document'
        ? { label: language, icon: 'code' }
        : { label: artifactKindLabel(kind), icon: ARTIFACT_KIND_ICONS[kind] };
}

/** A kind's filter name ("Boards"), or the default's ("Documents & files"). */
export function artifactKindFilterLabel(kind: ArtifactBrowserKindFilter): string {
    switch (kind) {
        case 'home': return t('artifacts.browser.kinds.home');
        case 'all': return t('artifacts.browser.kinds.all');
        case 'document': return t('artifacts.browser.kinds.document');
        case 'pdf': return t('files.kind.pdf');
        case 'image': return t('files.kind.image');
        case 'file': return t('files.kind.binary');
        case 'prompt': return t('artifacts.browser.kinds.prompt');
        case 'memory': return t('artifacts.browser.kinds.memory');
        case 'board': return t('artifacts.browser.kinds.board');
        case 'widget': return t('artifacts.browser.kinds.widget');
        case 'workflow': return t('artifacts.browser.kinds.workflow');
        case 'role': return t('artifacts.browser.kinds.role');
        case 'launchProfile': return t('artifacts.browser.kinds.launchProfile');
    }
}

/** The open action a recipient sees for a kind that lives in its own destination. */
export function artifactKindOpenLabel(kind: ArtifactBrowserKind): string {
    switch (kind) {
        case 'document':
        case 'pdf':
        case 'image':
        case 'file': return t('artifacts.browser.open.document');
        case 'prompt': return t('artifacts.browser.open.prompt');
        case 'memory': return t('artifacts.browser.open.memory');
        case 'board': return t('artifacts.browser.open.board');
        case 'widget': return t('artifacts.browser.open.widget');
        case 'workflow': return t('artifacts.browser.open.workflow');
        case 'role': return t('artifacts.browser.open.role');
        case 'launchProfile': return t('artifacts.browser.open.launchProfile');
    }
}
