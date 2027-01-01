import { readLeveledSettingChoiceV1, type LeveledSettingChoicesV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';
import { resolveLeveledSettingV1, type LeveledSettingNearerLayerV1, type ManagedSessionDefaultsContext } from '@happier-dev/protocol/teams/managedDefaults';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import { leveledSettingCandidates, withOwnDeclaredSettingChoice, type DeclaredLeveledSettingRef, type LeveledSettingState } from './useLeveledSetting';

export type AuthoredLeveledSettingWrite = Readonly<{ saving: boolean; failure: ActionExecuteFailure | null; retry: () => Promise<void> }>;

/**
 * One setting chosen on something authored: this start, a Bot or a Preset. The choices stand in that document, which
 * decides when they are stored; the shared chooser decides whose value counts beside `context` and the `others`.
 */
export function authoredLeveledSettingState<Value extends LeveledSettingChoicesV1[string] | undefined>(input: Readonly<{
    setting: DeclaredLeveledSettingRef<Value>;
    source: 'request' | 'bot' | 'preset';
    settings: LeveledSettingChoicesV1 | undefined;
    onChange: (settings: LeveledSettingChoicesV1) => void;
    /** What counts without this choice. Nothing to compare with where a page only lists what it brings. */
    context?: ManagedSessionDefaultsContext;
    /** What else goes before the settings pages, such as the Preset a start begins with. */
    others?: readonly LeveledSettingNearerLayerV1[];
    names?: LeveledSettingState<Value>['names'];
    /** The Account it belongs to, for asking about what its Team fixed. */
    scope?: ServerAccountScope | null;
    groupNames?: ReadonlyMap<string, string | null>;
    write?: AuthoredLeveledSettingWrite;
}>): LeveledSettingState<Value> {
    const { setting, source, settings = {}, others = [], names = {}, write } = input;
    const { id, descriptor } = setting;
    const context = input.context && withOwnDeclaredSettingChoice(input.context, setting.member);
    const choice = readLeveledSettingChoiceV1(settings, id, descriptor);
    const { [id]: _previous, ...rest } = settings;
    const nearer = [{ source, settings }, ...others];
    const counts = resolveLeveledSettingV1({ ...(context ?? NOTHING), id, descriptor, nearer });
    return {
        status: 'ready',
        own: choice?.ok ? { state: 'chosen', value: choice.value } : { state: choice ? 'unreadable' : 'unset' },
        counts, next: resolveLeveledSettingV1({ ...(context ?? NOTHING), id, descriptor, nearer: others }),
        candidates: leveledSettingCandidates(context ?? NOTHING, setting, names, nearer, input.groupNames),
        team: input.scope && context?.primaryTeamId ? { scope: input.scope, teamId: context.primaryTeamId, settingId: id } : null,
        names, lock: counts.lock, canEdit: counts.lock === null, binding: null,
        saving: write?.saving ?? false, failure: write?.failure ?? null,
        choose: async (value: Value) => input.onChange(value === undefined ? rest : { ...settings, [id]: value }),
        // An empty map says the last choice is gone; a missing one leaves what was saved.
        reset: async () => input.onChange(rest),
        retry: write?.retry ?? (async () => {}),
    };
}

const NOTHING: ManagedSessionDefaultsContext = { primaryTeamId: null };
