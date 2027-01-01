import type { SelectionListOption, SelectionListStep } from './_types';

export function findStaticSelectionListOption(step: SelectionListStep, optionId: string): SelectionListOption | undefined {
    for (const section of step.sections) {
        if (section.kind !== 'static') continue;
        const option = section.options.find(option => option.id === optionId);
        if (option) return option;
    }
    return undefined;
}
