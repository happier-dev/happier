import { findWorkflowBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';

import { workflowBlockCardName } from '@/sync/domains/workflows/workflowBlockLabel';
import type { WorkflowSuiteBrowserSizesWriteResult, WorkflowSuiteTestAddResult, WorkflowSuiteTestUndoResult } from '@/sync/domains/workflows/workflowSuiteDraft';
import { readSuiteTestRows } from '@/sync/domains/workflows/workflowSuiteTestGroups';
import { t } from '@/text';

import { nameWorkflowTests } from '../run/workflowTestChoice';

/** Why one test can't be put into the suite, added or brought back by Undo. The test's name stands above the sentence. */
export function describeSuiteTestRefusal(reason: Extract<WorkflowSuiteTestAddResult | WorkflowSuiteTestUndoResult, { kind: 'unavailable' }>['reason']): string {
    switch (reason) {
        case 'test_has_no_browser_size': return t('workflowSuites.sizes.addNoSize');
        case 'test_has_browser_size_binding': return t('workflowSuites.sizes.addOwnSize');
        case 'unreadable': return t('workflowSuites.sizes.unreadable');
        case 'unsupported_suite_layout': return t('workflowSuites.page.addInSteps');
    }
}

/** Why the sizes stay as they are, in one sentence that names what stands in the way. */
export function describeSizesRefusal(result: Extract<WorkflowSuiteBrowserSizesWriteResult, { kind: 'unavailable' }>, calledNames: Readonly<Record<string, string>>): string {
    const { draft } = result;
    const { rows } = readSuiteTestRows(draft);
    const testNamed = (ref: string) => {
        const leaf = rows.find((row) => row.leaf.workflowRef === ref)!.leaf;
        return nameWorkflowTests(draft, calledNames).get(leaf.id) ?? workflowBlockCardName(leaf, calledNames[leaf.id]);
    };
    switch (result.reason) {
        case 'test_has_no_browser_size': return t('workflowSuites.sizes.noSize', { name: testNamed(result.workflowRef) });
        case 'test_has_browser_size_binding': return t('workflowSuites.sizes.ownSize', { name: testNamed(result.workflowRef) });
        case 'test_result_used_outside': {
            const { reader } = result;
            const block = reader.kind === 'block' ? findWorkflowBlock(draft, reader.blockId) : null;
            return t('workflowSuites.sizes.readsResult', { name: block !== null ? workflowBlockCardName(block, calledNames[block.id])
                : t(reader.kind === 'observationFingerprint' ? 'workflows.page.sections.observationFingerprint' : 'workflows.page.inspector.resultFields.finalOutput') });
        }
        case 'unsupported_suite_layout': return t(rows.length === 0 ? 'workflowSuites.sizes.noTests' : 'workflowSuites.sizes.apart');
        case 'invalid_browser_size': return t('workflowSuites.sizes.wholeNumber');
    }
}
