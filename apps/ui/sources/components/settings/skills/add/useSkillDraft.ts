import * as React from 'react';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { readSkillFrontmatterV1 } from '@happier-dev/protocol/prompts/library/skills/skillLibraryItemV1';
import type { ReachRulesChangeV1 } from '@happier-dev/protocol/reach/reachRulesChangeV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { reachRulesToDraftsV1 } from '@happier-dev/protocol/reach/reachRulesChangeV1';

import type { ArtifactTeamOwner } from '@/components/artifacts/owner/useArtifactOwnerChoices';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import type { TextEditorHandle } from '@/components/ui/code/editor/codeEditorTypes';
import { useDraftReachRules } from '@/components/capabilities/where/WhereItsOnControl';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { usePinnedServerCredentialAccountScopeDisplayBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { TeamAddress } from '@/sync/domains/teams/teamAddress';
import { t } from '@/text';
import { lintSkillMarkdown } from '../detail/SkillInstructionsSection';
import { SKILL_DRAFT_TEMPLATE } from '../detail/skillDraftTemplate';
import { skillTextFile } from '../detail/skillFileContent';
import { createSkill, describeSkillActionFailure, describeSkillInstallIncomplete, retrySkillInstallRules, type SkillCreationAcknowledgment } from './skillInstall';

export type SkillDraftSeed = Readonly<{ text: string; scope: ServerAccountScope }>;

type SkillDraftState = {
  text: string; dirty: boolean; busy: boolean; receipt: SkillCreationAcknowledgment | null;
  error: string | null; where?: ReachRulesChangeV1; owner?: ArtifactTeamOwner;
};

export type SkillDraft = Readonly<{
  store: StoreApi<SkillDraftState>;
  /** Authority to write: the draft's own Account is current. */
  current: boolean;
  isCurrent: () => boolean;
  /** The draft is still shown: its own Account, current or only being rechecked. */
  displayed: boolean;
  resolving: boolean;
  serverId: string | null;
  setOwner: (owner: ArtifactTeamOwner | undefined) => void;
  reach: ReturnType<typeof useDraftReachRules>;
  changeText: (text: string) => void;
  editorRef: React.RefObject<TextEditorHandle | null>;
  canSave: () => boolean;
  create: () => Promise<string | null>;
  reset: () => void;
}>;

/** Explicit creation and receipt custody shared by Write and the existing new-skill route. */
export function useSkillDraft(fromTeam?: TeamAddress | null, seed?: SkillDraftSeed): SkillDraft {
  const scope = useAccountSettingsScope();
  const { displayBinding, resolution } = usePinnedServerCredentialAccountScopeDisplayBinding(seed?.scope.serverId ?? fromTeam?.serverId ?? scope?.serverId);
  const shown = seed && !areServerAccountScopesEqual(seed.scope, displayBinding?.scope) ? null : displayBinding;
  const latest = React.useRef(shown);
  latest.current = shown;
  const execution = useMountedActionExecution(shown?.scope ?? null);
  const [initialOwner] = React.useState<ArtifactTeamOwner | undefined>(() =>
    fromTeam ? { kind: 'team', teamId: fromTeam.teamId } : undefined);
  const [store] = React.useState(() => createStore<SkillDraftState>(() => ({
    text: seed?.text ?? SKILL_DRAFT_TEMPLATE, dirty: seed !== undefined, busy: false, receipt: null, error: null, owner: initialOwner,
  })));
  const editorRef = React.useRef<TextEditorHandle | null>(null);
  const reach = useDraftReachRules('skill');
  const [initialRules] = React.useState(() => reachRulesToDraftsV1(reach.rules));
  const liveReach = React.useRef(reach);
  liveReach.current = reach;
  const liveScope = React.useRef(scope);
  liveScope.current = scope;
  const isCurrent = React.useCallback(() => latest.current?.isCurrent() === true
    && (fromTeam != null || areServerAccountScopesEqual(latest.current.scope, liveScope.current))
    && execution.isCurrent(), [execution.isCurrent, fromTeam]);
  const current = isCurrent();
  const changeText = React.useCallback((text: string) => {
    if (!isCurrent()) return;
    store.setState(state => state.busy || state.receipt || state.text === text ? state : {
      ...state, text, error: null, dirty: text !== SKILL_DRAFT_TEMPLATE
        || !sameStrictJsonValue(reachRulesToDraftsV1(liveReach.current.rules), initialRules),
    });
  }, [initialRules, isCurrent, store]);
  const changeReach = React.useCallback<typeof reach.onChange>(async change => {
    if (!isCurrent() || store.getState().busy || store.getState().receipt) return { ok: false, message: t('common.unavailable') };
    const result = await liveReach.current.onChange(change);
    if (result.ok) store.setState(state => ({ ...state, where: change,
      dirty: state.text !== SKILL_DRAFT_TEMPLATE || !sameStrictJsonValue(change.rules, initialRules) }));
    return result;
  }, [initialRules, isCurrent, store]);
  const setOwner = React.useCallback((owner: ArtifactTeamOwner | undefined) => {
    if (!isCurrent()) return;
    store.setState(state => state.busy || state.receipt ? state : { ...state, owner });
  }, [isCurrent, store]);
  const canCreate = React.useCallback((state: SkillDraftState) =>
    isCurrent() && !state.busy && (state.receipt !== null || lintSkillMarkdown(state.text).ok), [isCurrent]);
  const canSave = React.useCallback(() => canCreate(store.getState()), [canCreate, store]);
  const create = React.useCallback(async (): Promise<string | null> => {
    const editor = editorRef.current;
    if (editor && !store.getState().receipt) {
      try {
        await editor.flushPendingChange();
      } catch {
        if (isCurrent()) store.setState({ error: t('errors.operationFailed') });
        return null;
      }
    }
    const state = store.getState();
    if (!canCreate(state)) return null;
    store.setState({ busy: true, error: null });
    try {
      let receipt = state.receipt;
      if (receipt) {
        if (receipt.incomplete.length > 0) receipt = await retrySkillInstallRules(execution.execute, receipt, state.where);
      } else {
        const frontmatter = readSkillFrontmatterV1(state.text);
        receipt = await createSkill(execution.execute, {
          name: frontmatter.name!, ...(frontmatter.description ? { description: frontmatter.description } : {}),
          files: [skillTextFile('SKILL.md', state.text)], ...(state.where ? { where: state.where } : {}),
          ...(state.owner ? { owner: state.owner } : {}),
        });
      }
      store.setState({ receipt, dirty: false });
      if (receipt.incomplete.length > 0) {
        store.setState({ error: describeSkillInstallIncomplete(receipt) });
        return null;
      }
      return isCurrent() ? receipt.skillIds[0]! : null;
    } catch (error) {
      if (isCurrent()) store.setState({ error: describeSkillActionFailure(error) });
      return null;
    } finally { store.setState({ busy: false }); }
  }, [canCreate, execution.execute, isCurrent, store]);
  const reset = React.useCallback(() => {
    if (store.getState().busy || store.getState().receipt) return;
    void liveReach.current.onChange({ kind: 'replace', rules: initialRules });
    store.setState({ text: SKILL_DRAFT_TEMPLATE, dirty: false, error: null, where: undefined, owner: initialOwner });
  }, [initialOwner, initialRules, store]);
  return { store, current, isCurrent, serverId: shown?.scope.serverId ?? null, setOwner, displayed: shown !== null, resolving: shown === null && resolution.kind === 'resolving',
    reach: { ...reach, onChange: changeReach }, changeText, editorRef, canSave, create, reset };
}

