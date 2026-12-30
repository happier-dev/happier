import * as React from 'react';
import type { SessionDirectoryIntentV1 } from '@happier-dev/protocol/sessions/creation/sessionDirectoryIntentV1';
import type { SessionServerStartSpawnDraftV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { LaunchProfileSaveNotice } from '@/components/settings/profiles/LaunchProfileSaveNotice';
import type { LaunchProfileSaveRefusal } from '@/components/profiles/edit/useSaveLaunchProfile';
import { CustomAgentFrame } from '@/components/sessions/authoring/customAgent/CustomAgentFrame';
import { useSaveParticipantPreset, type SavedParticipantPreset } from '@/components/sessions/authoring/useSaveParticipantPreset';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { isPermissionMode } from '@/sync/domains/permissions/permissionTypes';
import type { SessionServerStartDraftSeed, SessionServerStartDraftTarget } from './serverStartDraftComposer';
import { useSessionServerStartDraftRecipe } from './useSessionServerStartDraftRecipe';
import { SessionServerStartDraftComposerBody } from './SessionServerStartDraftComposerBody';

type RecipeEditorProps = Readonly<{
    seed: SessionServerStartDraftSeed;
    target: SessionServerStartDraftTarget;
    accountLifetime: ServerAccountScopeLifetime;
    requireWorkspaceWriteDenial?: boolean;
    /** `preset`: the one this setup was just saved as, when a start from it brings the whole setup. */
    onResolve: (draft: SessionServerStartSpawnDraftV1 | null, preset?: SavedParticipantPreset['preset']) => void;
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
    const [refusal, setRefusal] = React.useState<LaunchProfileSaveRefusal | null>(null);
    const savePreset = useSaveParticipantPreset(props.accountLifetime, setRefusal);
    const { resolveDraft, directoryEdited } = model;
    // Add and Change open the one Custom agent editor over the recipe's own chips. Change opens in a popover, which
    // already frames it.
    return <CustomAgentFrame testID="participant-recipe" surface={props.seed.existingDraft ? 'plain' : 'card'}
        disabled={!model.canSubmit}
        notice={refusal ? <LaunchProfileSaveNotice testID="participant-recipe-preset-refusal" refusal={refusal} /> : null}
        onCancel={() => props.onResolve(null)}
        onUse={() => {
            const draft = resolveDraft();
            if (draft) props.onResolve(draft);
        }}
        onSavePreset={async name => {
            const draft = resolveDraft();
            if (!draft) return false;
            setRefusal(null);
            const saved = await savePreset(name, draft, directoryEdited);
            if (saved) props.onResolve(saved.draft, saved.preset);
            return saved !== null;
        }}>
        {() => <SessionServerStartDraftComposerBody seed={props.seed} model={model} presentation="chips" customAgent onMoveMachine={move} />}
    </CustomAgentFrame>;
}
