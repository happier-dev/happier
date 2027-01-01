import * as React from 'react';
import {
    resolveNewSessionCheckoutChipModel,
    type NewSessionCheckoutChipModel,
} from '@/components/sessions/new/modules/newSessionCheckoutChipModel';
import { readNewSessionCheckoutChoice, type NewSessionCheckoutCreationDraft } from '@/sync/domains/state/newSessionCheckoutDraft';
import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import { isFirstPartyGitScmBackendId } from '@/scm/registry/firstPartyScmBackendIdentity';
import { pathsAreSameWorktree } from '@/components/sessions/new/modules/worktreePathComparison';
import { generateWorktreeName } from '@/utils/worktree/generateWorktreeName';
import { readSessionStartCheckoutChoiceV1 } from '@happier-dev/protocol/sessions/creation/resolveSessionStartV1';

type HydratedCheckoutAuthoringDraft = Readonly<{
    checkoutCreationDraft?: NewSessionCheckoutCreationDraft | null;
}>;

type CheckoutFolder = Readonly<{ machineId: string | null; path: string }>;
/** `folder` names the folder the choice is for when picking it also moves the Session there. */
export type ChooseNewSessionCheckout = (next: React.SetStateAction<NewSessionCheckoutCreationDraft | null>, folder?: CheckoutFolder) => void;

export function useNewSessionCheckoutSelectionState(params: Readonly<{
    hydratedTempAuthoringDraft: HydratedCheckoutAuthoringDraft | null;
    hydratedPersistedAuthoringDraft: HydratedCheckoutAuthoringDraft | null;
    selectedMachineId: string | null;
    selectedPath: string;
    machineHomeDir?: string | null;
    machinePlatform?: string | null;
    repoScmSnapshot: ScmWorkingSnapshot | null;
    /** The saved choices below this draft's own; `null` where a new worktree can't apply to what starts here. */
    savedChoices: Omit<Parameters<typeof readSessionStartCheckoutChoiceV1>[0], 'composer'> | null;
    autoOpenWorktreePickerKey?: string | null;
    setCheckoutPickerOpen: React.Dispatch<React.SetStateAction<boolean>>;
}>): Readonly<{
    /** What this start does: the person's own choice, else the saved one. */
    checkoutCreationDraft: NewSessionCheckoutCreationDraft | null;
    /** What the person chose for this start: `null` is the folder itself, `undefined` nothing yet. The draft keeps only this. */
    checkoutChoice: NewSessionCheckoutCreationDraft | null | undefined;
    setCheckoutCreationDraft: ChooseNewSessionCheckout;
    pendingGitWorktreeBaseRefRef: React.MutableRefObject<string | null>;
    pendingGitWorktreeSourceKindRef: React.MutableRefObject<'current' | 'local' | 'remote'>;
    checkoutChipModel: NewSessionCheckoutChipModel;
}> {
    const hydrated = params.hydratedTempAuthoringDraft?.checkoutCreationDraft !== undefined
        ? params.hydratedTempAuthoringDraft.checkoutCreationDraft : params.hydratedPersistedAuthoringDraft?.checkoutCreationDraft;
    const initialChoice = React.useMemo(() => readNewSessionCheckoutChoice(hydrated), [hydrated]);
    const [checkoutChoice, setCheckoutChoice] = React.useState(initialChoice);
    const chosenFolderRef = React.useRef<CheckoutFolder | undefined>(undefined);
    const setCheckoutCreationDraft = React.useCallback<ChooseNewSessionCheckout>((next, folder) => {
        chosenFolderRef.current = folder;
        setCheckoutChoice(current => typeof next === 'function' ? next(current ?? null) : next);
    }, []);
    const [generatedName] = React.useState(generateWorktreeName);
    const hasAppliedCheckoutDraftEffectRef = React.useRef(false);
    const pendingGitWorktreeBaseRefRef = React.useRef<string | null>(null);
    const pendingGitWorktreeSourceKindRef = React.useRef<'current' | 'local' | 'remote'>('current');
    const previousFolderRef = React.useRef({ machineId: params.selectedMachineId, path: params.selectedPath });
    const lastAutoOpenWorktreePickerKeyRef = React.useRef<string | null>(null);

    React.useEffect(() => {
        if (!hasAppliedCheckoutDraftEffectRef.current) {
            hasAppliedCheckoutDraftEffectRef.current = true;
            return;
        }
        setCheckoutChoice(initialChoice);
    }, [initialChoice]);

    // Unknown until the Machine has read the folder.
    const folderHasGit = params.repoScmSnapshot === null ? null : params.repoScmSnapshot.repo.isRepo === true
        && isFirstPartyGitScmBackendId(params.repoScmSnapshot.repo.backendId);
    const decided = readSessionStartCheckoutChoiceV1({ ...params.savedChoices,
        composer: checkoutChoice === undefined ? undefined : checkoutChoice ? 'create_worktree' : 'reuse_workspace' });
    // A saved choice leaves a repository without a commit as it is: a worktree has nothing to start from there.
    const savedChoiceFits = params.repoScmSnapshot === null || Boolean(params.repoScmSnapshot.branch.headOid);
    const createsWorktree = decided?.value === 'create_worktree' && folderHasGit !== false && (Boolean(checkoutChoice) || savedChoiceFits);
    const checkoutCreationDraft = React.useMemo<NewSessionCheckoutCreationDraft | null>(() => !createsWorktree ? null
        : checkoutChoice ?? { kind: 'git_worktree', displayName: generatedName, baseRef: null, branchMode: 'new', automatic: true },
    [checkoutChoice, createsWorktree, generatedName]);

    const checkoutChipModel = React.useMemo(() => {
        return resolveNewSessionCheckoutChipModel({
            selectedPath: params.selectedPath,
            machineHomeDir: params.machineHomeDir ?? null,
            machinePlatform: params.machinePlatform ?? null,
            checkoutCreationDraft,
            repoSnapshot: params.repoScmSnapshot,
        });
    }, [
        checkoutCreationDraft,
        params.machineHomeDir,
        params.machinePlatform,
        params.repoScmSnapshot,
        params.selectedPath,
    ]);

    React.useEffect(() => {
        if (folderHasGit === false && checkoutChoice) setCheckoutChoice(undefined);
    }, [checkoutChoice, folderHasGit]);

    React.useEffect(() => {
        const previous = previousFolderRef.current;
        previousFolderRef.current = { machineId: params.selectedMachineId, path: params.selectedPath };
        if (!previous.machineId || !previous.path) return;
        const chosenFor = chosenFolderRef.current ?? previous;
        if (chosenFor.machineId === params.selectedMachineId
            && pathsAreSameWorktree(chosenFor.path, params.selectedPath, params.machineHomeDir, params.machinePlatform)) return;
        // The choice was made for the folder before; in another one the saved choices count again.
        chosenFolderRef.current = undefined;
        setCheckoutChoice(undefined);
    }, [params.machineHomeDir, params.machinePlatform, params.selectedMachineId, params.selectedPath]);

    React.useEffect(() => {
        const autoOpenKey = params.autoOpenWorktreePickerKey ?? null;
        // A Preset that says "New worktree" has answered this already.
        if (!autoOpenKey || (decided?.source === 'preset' && decided.value === 'create_worktree')) {
            return;
        }
        if (!(
            params.repoScmSnapshot?.repo.isRepo === true
            && isFirstPartyGitScmBackendId(params.repoScmSnapshot.repo.backendId)
        )) {
            return;
        }
        if (lastAutoOpenWorktreePickerKeyRef.current === autoOpenKey) {
            return;
        }
        lastAutoOpenWorktreePickerKeyRef.current = autoOpenKey;
        params.setCheckoutPickerOpen(true);
    }, [decided?.source, decided?.value, params.autoOpenWorktreePickerKey, params.repoScmSnapshot, params.setCheckoutPickerOpen]);

    return {
        checkoutCreationDraft,
        checkoutChoice,
        setCheckoutCreationDraft,
        pendingGitWorktreeBaseRefRef,
        pendingGitWorktreeSourceKindRef,
        checkoutChipModel,
    };
}
