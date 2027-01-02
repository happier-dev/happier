import { DEPLOYMENT_TELEMETRY_ENVIRONMENTS_OPTIONS_SOURCE_ID_V1 } from '@happier-dev/protocol/inputs/deploymentTelemetryEnvironmentOptions';
import type { InputFieldHint } from '@happier-dev/protocol/inputs/inputFields';
import { inputTypeOptionsSourceId } from '@happier-dev/protocol/inputs/inputTypes';
import { SAVED_HEALTH_CHECKS_OPTIONS_SOURCE_ID_V1 } from '@happier-dev/protocol/inputs/savedHealthCheckOptions';

import { SERVICES_ROUTE } from '@/components/projects/deployments/deploymentNavigation';
import { t } from '@/text';

/** The saved Check a form names by its source rather than its address: the same Checks, made in the same place. */
const SAVED_HEALTH_SOURCES_OPTIONS_SOURCE_ID = inputTypeOptionsSourceId({ hostType: 'savedHealthSourceId' });
const FOLDERS_OPTIONS_SOURCE_ID = inputTypeOptionsSourceId({ hostType: 'workspace' });

export type OptionSourceEmptyState = Readonly<{
    message: string;
    /** Where the person makes the first choice exist; only a source whose prerequisite has a place names one. */
    action?: Readonly<{ label: string; href: string;
        /** A form that must keep what it holds makes this in place instead of leaving for `href`. */
        adds?: 'project' }>;
}>;

/**
 * Whether an input's own source settled with nothing to offer while nothing is chosen. Its setup row then says so in
 * words; the step's preview and footer read this same decision and leave the fact to the row (said once).
 */
export function isNothingToChoose(input: Readonly<{
    field: Pick<InputFieldHint, 'widget' | 'optionsSourceId' | 'inputType' | 'allowCustomValue'>;
    optionsStatus: 'loading' | 'ready' | 'failed';
    optionCount: number;
    hasNextPage?: boolean;
    value: unknown;
    follows: boolean;
}>): boolean {
    const { field } = input;
    return (field.widget === 'select' || field.widget === 'multiselect') && field.optionsSourceId !== undefined
        && field.inputType === undefined && field.allowCustomValue !== true && input.optionsStatus === 'ready'
        && input.optionCount === 0 && !input.hasNextPage && input.value === undefined && !input.follows;
}

/**
 * What an input says when its option source has nothing to offer yet (patterns.md prerequisites: never a form that
 * cannot succeed). Every source says there is nothing to choose; a host source whose choices are made elsewhere names
 * that place: saved Checks are added from an app's Checks and alerts in Services (the Monitoring empty scene's step),
 * an app's Environments are the apps deployed there, and folders are the ones added in Projects.
 */
export function readOptionSourceEmptyState(optionsSourceId: string | undefined): OptionSourceEmptyState {
    const deployments = { label: t('projects.deployments.monitoring.openServices'), href: SERVICES_ROUTE };
    if (optionsSourceId === SAVED_HEALTH_CHECKS_OPTIONS_SOURCE_ID_V1 || optionsSourceId === SAVED_HEALTH_SOURCES_OPTIONS_SOURCE_ID) {
        return { message: `${t('projects.deployments.monitoring.widgetNoChecks')} · ${t('projects.deployments.monitoring.widgetNoChecksHow')}`,
            action: deployments };
    }
    if (optionsSourceId === DEPLOYMENT_TELEMETRY_ENVIRONMENTS_OPTIONS_SOURCE_ID_V1) return { message: t('widgetAdd.noChoices'), action: deployments };
    if (optionsSourceId === FOLDERS_OPTIONS_SOURCE_ID) return { message: t('widgetAdd.noChoices'),
        action: { label: t('projects.actions.addProject'), href: '/projects', adds: 'project' } };
    return { message: t('widgetAdd.noChoices') };
}
