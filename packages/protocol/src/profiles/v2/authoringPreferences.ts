import { backendTargetKeysMatch } from '../../backends/targets/backendTargetRefV2.js';
import { sameStrictJsonValue } from '../../json/strictJsonValue.js';
import type { SessionSetupBodyV1 } from '../../sessions/creation/sessionSetupBodyV1.js';
import type { SessionAuthoringExecutionTargetV2 } from '../../sessions/authoring/fieldCatalog.js';
import type { SessionAuthoringCheckoutCreationDraftV1 } from '../../sessions/authoring/creationFieldsV1.js';
import type { SessionDirectoryIntentV1 } from '../../sessions/creation/sessionDirectoryIntentV1.js';
import type { ManagedCreationSelectionV1 } from '../../machines/managed/managedConfigurationV1.js';
import { resolveLaunchProfilePlacementDirectoryIntentV1, type LaunchProfileCheckoutPreferenceV1, type LaunchProfilePlacementPreferenceV1 } from '../launchPreferencesV1.js';

export type LaunchProfileEditorSetupV1 = Partial<SessionSetupBodyV1> &
    Readonly<{ checkout?: LaunchProfileCheckoutPreferenceV1 }>;

export function projectReusableSessionConfigurationV1(configuration: SessionSetupBodyV1['configuration']) {
    if (!configuration || (!configuration.providerEnvironment && !configuration.providerSessionResume)) return configuration;
    const { providerEnvironment: _environment, providerSessionResume: _resume, ...setup } = configuration;
    return setup;
}

type AuthoredPresetChanges = Readonly<{
    baseline?: LaunchProfileEditorSetupV1;
    authoredSetup: LaunchProfileEditorSetupV1;
    authoredPlacement?: boolean;
    authoredCheckout?: boolean;
}>;

export type LaunchProfileAuthoringPreferencesV1 =
    | Readonly<{ status: 'supported'; placement: LaunchProfilePlacementPreferenceV1; checkout: LaunchProfileCheckoutPreferenceV1;
        editor?: Readonly<{ setup: LaunchProfileEditorSetupV1; changed: boolean; folderChanged: boolean }> }>
    | Readonly<{ status: 'unsupported'; reason: 'ephemeralPlacement' }>;

/** Reusable preferences describe authored choices, never an acquired machine or pool result. */
export function projectLaunchProfileAuthoringPreferencesV1(input: Readonly<{
    executionTarget?: SessionAuthoringExecutionTargetV2 | null;
    directoryIntent?: SessionDirectoryIntentV1;
    checkoutCreationDraft?: SessionAuthoringCheckoutCreationDraftV1 | null;
    managedCreationSelection?: ManagedCreationSelectionV1 | null;
    editor?: AuthoredPresetChanges;
}>): LaunchProfileAuthoringPreferencesV1 {
    const target = input.editor && input.executionTarget === null && input.directoryIntent?.kind === 'managed'
        ? undefined
        : input.executionTarget;
    if ((!input.editor || input.editor.authoredPlacement) && (input.managedCreationSelection
        || target?.kind === 'temporary_computer' || (target?.kind === 'machine' && target.selectionOrigin))) {
        return { status: 'unsupported', reason: 'ephemeralPlacement' };
    }
    const placement: LaunchProfilePlacementPreferenceV1 = target === undefined
        ? input.directoryIntent?.kind === 'managed' ? input.directoryIntent : 'automatic'
        : target === null ? 'ask'
        : target.kind !== 'machine' ? 'automatic'
        : { fixed: target.target, ...(input.directoryIntent?.kind === 'managed'
            ? { directoryIntent: input.directoryIntent }
            : input.directoryIntent?.kind === 'path' ? { directory: input.directoryIntent.path } : {}) };
    const checkout: LaunchProfileCheckoutPreferenceV1 = input.checkoutCreationDraft ? 'create_worktree' : 'reuse_workspace';
    if (!input.editor) return { status: 'supported', placement, checkout };

    const { baseline, authoredSetup, authoredPlacement, authoredCheckout } = input.editor;
    const inheritedModel = baseline?.preferredModelSelection;
    const authoredAgent = authoredSetup.preferredAgentTargetKey;
    // A model is scoped to its Agent. An Agent-only edit inherits that Agent's default model.
    const clearInheritedModel = authoredAgent && inheritedModel && authoredSetup.preferredModelSelection === undefined
        && !backendTargetKeysMatch(authoredAgent, inheritedModel.ref.agentTargetKey);
    const setup = { ...baseline, ...authoredSetup,
        ...(clearInheritedModel ? { preferredModelSelection: undefined } : {}),
        ...(authoredPlacement ? { placement } : {}),
        ...(authoredCheckout ? { checkout } : {}),
    };
    if (setup.configuration) setup.configuration = projectReusableSessionConfigurationV1(setup.configuration);
    const folderChanged = Boolean(authoredPlacement) && !sameStrictJsonValue(
        resolveLaunchProfilePlacementDirectoryIntentV1(baseline?.placement),
        resolveLaunchProfilePlacementDirectoryIntentV1(setup.placement),
    );
    return { status: 'supported', placement, checkout, editor: {
        setup, folderChanged, changed: !sameStrictJsonValue(baseline ?? {}, setup, { omitUndefinedObjectMembers: true }),
    } };
}
