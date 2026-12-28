import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { SessionDirectoryIntentV1 } from '@happier-dev/protocol/sessions/creation/sessionDirectoryIntentV1';
import type { SessionServerStartSpawnDraftV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { LaunchProfileSaveNotice } from '@/components/settings/profiles/LaunchProfileSaveNotice';
import type { LaunchProfileSaveRefusal } from '@/components/profiles/edit/useSaveLaunchProfile';
import { useSaveParticipantPreset } from '@/components/sessions/authoring/useSaveParticipantPreset';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { t } from '@/text';
import { isPermissionMode } from '@/sync/domains/permissions/permissionTypes';
import type { SessionServerStartDraftSeed, SessionServerStartDraftTarget } from './serverStartDraftComposer';
import { useSessionServerStartDraftRecipe } from './useSessionServerStartDraftRecipe';
import { SessionServerStartDraftComposerBody } from './SessionServerStartDraftComposerBody';

type RecipeEditorProps = Readonly<{
    seed: SessionServerStartDraftSeed;
    target: SessionServerStartDraftTarget;
    accountLifetime: ServerAccountScopeLifetime;
    requireWorkspaceWriteDenial?: boolean;
    onResolve: (draft: SessionServerStartSpawnDraftV1 | null) => void;
}>;

/**
 * A value editor: the default and Change share the selector's recipe model; neither admits work.
 * The recipe model belongs to one Machine, so choosing another Machine in the Where chip starts the
 * recipe again there, keeping its permissions and the chosen folder.
 */
export function SessionServerStartDraftRecipeEditor(props: RecipeEditorProps) {
    const [placed, setPlaced] = React.useState(() => ({ seed: props.seed, target: props.target }));
    return <RecipeEditor key={`${placed.target.serverId}:${placed.target.machineId}`} {...props}
        seed={placed.seed} target={placed.target} onMove={(target, seed) => setPlaced({ target, seed })} />;
}

function RecipeEditor(props: RecipeEditorProps & Readonly<{
    onMove: (target: SessionServerStartDraftTarget, seed: SessionServerStartDraftSeed) => void;
}>) {
    const model = useSessionServerStartDraftRecipe(props);
    const { onMove, target } = props;
    const permissionMode = model.selection.permissionMode;
    const move = React.useCallback((machineId: string, directoryIntent: SessionDirectoryIntentV1 | undefined) => onMove({ ...target, machineId }, {
        ...(isPermissionMode(permissionMode) ? { permissionMode } : {}),
        ...(directoryIntent ? { directoryIntent } : {}),
    }), [onMove, permissionMode, target]);
    const [presetName, setPresetName] = React.useState<string | null>(null);
    const [refusal, setRefusal] = React.useState<LaunchProfileSaveRefusal | null>(null);
    const [savingPreset, setSavingPreset] = React.useState(false);
    const savePreset = useSaveParticipantPreset(props.accountLifetime, setRefusal);
    const resolved = React.useRef(false);
    const resolve = React.useCallback(() => {
        if (resolved.current || savingPreset) return;
        const draft = model.resolveDraft();
        if (!draft) return;
        resolved.current = true;
        props.onResolve(draft);
    }, [model, props.onResolve, savingPreset]);
    const saveAsPreset = React.useCallback(async () => {
        const name = presetName?.trim();
        if (!name || savingPreset || resolved.current) return;
        const draft = model.resolveDraft();
        if (!draft) return;
        setRefusal(null);
        setSavingPreset(true);
        try {
            const next = await savePreset(name, draft, model.directoryEdited);
            if (next && !resolved.current) {
                resolved.current = true;
                props.onResolve(next);
            }
        } finally {
            setSavingPreset(false);
        }
    }, [model, presetName, props.onResolve, savePreset, savingPreset]);
    // Add and Change (lab dpRev `add`): the composer's own chips, framed under the list they add to.
    return <View testID="participant-recipe-editor" style={styles.frame}>
        <SessionServerStartDraftComposerBody seed={props.seed} model={model} presentation="chips" onMoveMachine={move} />
        {presetName !== null ? <FieldTextInput testID="participant-recipe-preset-name" value={presetName}
            onChangeText={setPresetName} placeholder={t('profiles.enterName')} accessibilityLabel={t('profiles.profileName')}
            editable={!savingPreset} /> : null}
        {refusal ? <LaunchProfileSaveNotice testID="participant-recipe-preset-refusal" refusal={refusal} /> : null}
        <View style={styles.actions}>
            <RoundButton testID="participant-recipe-save-as-preset" size="small" display="secondary"
                title={t('profilesPage.saveAsPreset')} disabled={!model.canSubmit || savingPreset || (presetName !== null && !presetName.trim())}
                loading={savingPreset} onPress={() => presetName === null ? setPresetName('') : void saveAsPreset()} />
            <RoundButton testID="participant-recipe-cancel" size="small" display="inverted" title={t('common.cancel')}
                disabled={savingPreset} onPress={() => props.onResolve(null)} />
            <RoundButton testID="participant-recipe-save" size="small" display="secondary" title={props.seed.existingDraft ? t('common.save') : t('common.add')}
                disabled={!model.canSubmit || savingPreset} onPress={resolve} />
        </View>
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    // The shared body's grouped sheet is the recipe's one frame (lab `recipe`/`recipeP`); a border here
    // drew a second frame around it.
    frame: {
        marginTop: theme.space.s4,
        marginBottom: theme.space.s8,
    },
    actions: {
        flexDirection: 'row',
        justifyContent: 'flex-end',
        gap: theme.space.s8,
        paddingHorizontal: theme.space.s16,
        paddingBottom: theme.space.s8,
    },
}));
