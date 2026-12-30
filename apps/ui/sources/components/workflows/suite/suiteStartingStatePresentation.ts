import type { BrowserRequestServiceV1 } from '@happier-dev/protocol/browser/requestRules/v1';
import type { WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';

import type { IconName } from '@/components/ui/icons/Icon';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import {
    readSuiteStartingState, setSuiteOutsideServices, setSuiteSignIn, trySetSuiteTestData,
    type SuiteMoment, type SuiteTestData, type SuiteTestDataWriteResult,
} from '@/sync/domains/workflows/workflowSuiteStartingState';
import { t } from '@/text';

import { WORKFLOW_BLOCK_KIND_GLYPH } from '../presentation/workflowBlockKindGlyph';

export const momentLabel = (moment: SuiteMoment): string => t(`workflowSuites.start.moment.${moment}`);

/** A value and the quiet words that go on with it: "db:reset  before each test". */
export type SuiteValue = Readonly<{ name: string; detail: string | null }>;

/** What the Data line says; null while the suite starts from the app's own data. */
export function describeTestData(data: SuiteTestData): SuiteValue | null {
    switch (data.kind) {
        case 'app': return null;
        case 'script': return { name: data.script, detail: t(data.when === 'each' ? 'workflowSuites.start.each' : 'workflowSuites.start.once') };
        case 'branch': return { name: t('workflowSuites.start.branch'), detail: [
            data.link.copy === 'data' ? t('workflowSuites.start.withCopy') : null,
            data.scripts.length > 0 ? t('workflowSuites.start.thenScript', { script: data.scripts.join(', ') }) : null,
        ].filter(Boolean).join(', ') || null };
    }
}

export function describeService(service: BrowserRequestServiceV1): string {
    const name = { name: service.name };
    switch (service.mode) {
        case 'passThrough': return t('workflowSuites.start.isLive', name);
        case 'answers': return t('workflowSuites.start.isFaked', name);
        case 'block': return t('workflowSuites.start.isBlocked', name);
    }
}

/** The one plain sentence of what a run does with a service. */
export function describeServiceRun(service: BrowserRequestServiceV1): string {
    if (service.mode === 'passThrough') return t('workflowSuites.start.liveLine');
    if (service.mode === 'block') return t('workflowSuites.start.blockedLine');
    if (service.recordingFile) return t('workflowSuites.start.savedIn', { file: service.recordingFile });
    return service.answers?.length ? t('workflowSuites.start.savedCount', { count: service.answers.length }) : t('workflowSuites.start.notSaved');
}

export function momentStepGlyph(block: WorkflowBlock): IconName {
    if (block.kind === 'workflow') return 'check-square';
    if (block.kind === 'action' && block.actionId === 'projects.script.run') return 'terminal';
    if (block.kind === 'action' && block.actionId === 'localServices.launcher.start') return 'hard-drives';
    return WORKFLOW_BLOCK_KIND_GLYPH[block.kind];
}

const PROBE_SERVICE: BrowserRequestServiceV1 = { id: 'probe', name: 'probe', origins: ['https://probe.invalid'], mode: 'block' };

const PROBE_BRANCH: SuiteTestData = { kind: 'branch', link: { environmentId: 'probe', targetLinkId: 'probe', copy: 'schema' }, scripts: [] };

/** Why the suite can't take a data choice, as a sentence that says what to do; null when it can. */
export const dataRefusal = (result: SuiteTestDataWriteResult): string | null =>
    result.kind === 'updated' ? null : t(`workflowSuites.start.dataUnavailable.${result.reason}`);

/** Why this suite can't have a database of its own for each run, whichever database it would be. */
export const branchRefusal = (draft: WorkflowEditorDraft) => trySetSuiteTestData(draft, PROBE_BRANCH);

/**
 * What this suite can take, asked of the owner of the draft: a choice it wouldn't write is never offered, so
 * nothing on the page can be pressed without effect.
 */
export function readSuiteOffers(draft: WorkflowEditorDraft) {
    const state = readSuiteStartingState(draft);
    return {
        moments: state.availableMoments,
        signIn: setSuiteSignIn(draft, 'probe') !== draft,
        services: setSuiteOutsideServices(draft, [PROBE_SERVICE]) !== draft,
    };
}
