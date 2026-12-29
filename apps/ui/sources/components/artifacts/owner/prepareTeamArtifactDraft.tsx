import * as React from 'react';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import {
    applyTeamArtifactReferenceChoicesV1,
    reviewTeamArtifactReferencesV1,
    type TeamArtifactReferenceV1,
    type TeamReferenceChoice,
    type UnreadableTeamReferenceV1,
} from '@happier-dev/protocol/artifacts/teamArtifactReferenceV1';
import { HappierField, HappierForm } from '@happier-dev/plugin-ui/presentation';

import { teamReadFailureLabel } from '@/components/settings/teams/teamMutationPresentation';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ValueFieldSelect } from '@/components/ui/forms/ValueFieldSelect';
import { Modal } from '@/modal';
import { createDeferredOnce } from '@/modal/async/createDeferredOnce';
import { createAnchoredSheetChrome } from '@/modal/components/card/anchoredSheetChrome';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { runTeamAction } from '@/sync/ops/teams/teamActionClient';
import { t } from '@/text';
import type { ArtifactTeamOwner } from './useArtifactOwnerChoices';

const TEST_ID = 'team-artifact-reference-review';

type ReviewField = Readonly<{ key: string; label: string; replacements: readonly TeamReferenceChoice[] }>;
type ReviewHeading = Readonly<{ title: string; description?: string }>;

type ReviewProps = Readonly<{
    references: readonly ReviewField[];
    heading: ReviewHeading;
    accept: (selections: readonly (TeamReferenceChoice | null)[] | null) => void;
}>;

const styles = StyleSheet.create(theme => ({
    form: { gap: theme.space.s16, paddingTop: theme.space.s4, paddingBottom: theme.space.s8 },
}));

const referenceSheetChrome = ({ title, description }: ReviewHeading) => ({
    ...createAnchoredSheetChrome({ testID: TEST_ID, header: 'question', title, subtitle: description }),
    bodyScroll: 'auto' as const,
});

/** One named item gets one answer, however often the draft names it. */
const referenceKey = ({ what, title, document }: UnreadableTeamReferenceV1) => JSON.stringify([what, document?.id ?? title ?? null]);

function TeamReferenceReview({ references, heading, accept, onClose, setChrome }: ReviewProps & CustomModalInjectedProps) {
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    const gutter = useFlowSheetGutterPx();
    const fields = React.useMemo(() => [...new Map(references.map(reference => [reference.key, reference]))], [references]);
    // Leaving out is the only answer where the Team has nothing of that kind.
    const [selections, setSelections] = React.useState<ReadonlyMap<string, TeamReferenceChoice | null>>(() =>
        new Map(fields.flatMap(([key, reference]) => reference.replacements.length ? [] : [[key, null] as const])));
    const complete = selections.size === fields.length;
    const chrome = React.useMemo(() => ({ ...referenceSheetChrome(heading),
        footer: <ModalCardFooterActions cancel={{ onPress: () => { accept(null); onClose(); }, testID: `${TEST_ID}.cancel` }}>
            <RoundButton testID={`${TEST_ID}.continue`} disabled={!complete} title={t('common.continue')} onPress={() => {
                accept(references.map(reference => selections.get(reference.key) ?? null));
                onClose();
            }} />
        </ModalCardFooterActions>,
    }), [accept, complete, heading, onClose, references, selections]);
    useModalCardChrome(setChrome, chrome);
    return <HappierForm stacked style={[styles.form, { paddingHorizontal: gutter }]}>
        {fields.map(([key, { label, replacements }], index) => {
            const selected = selections.get(key);
            return <HappierField key={key} label={label} theme={pluginTheme}>
                <ValueFieldSelect testID={`${TEST_ID}:${index}`} label={label} fill
                    disabled={!replacements.length}
                    placeholder={t('common.choose')}
                    items={[...replacements.map(choice => ({ id: `replace:${choice.id}`, title: choice.title })),
                        { id: 'omit', title: replacements.length ? t('artifacts.teamReferences.leaveOut') : t('artifacts.teamReferences.leftOut') }]}
                    selectedId={selected === undefined ? null : selected ? `replace:${selected.id}` : 'omit'}
                    onSelect={id => setSelections(current => new Map(current).set(key,
                        replacements.find(choice => id === `replace:${choice.id}`) ?? null))} />
            </HappierField>;
        })}
    </HappierForm>;
}

export async function askForArtifactReferenceChoices(references: readonly ReviewField[], heading: ReviewHeading, signal?: AbortSignal) {
    if (signal?.aborted) return null;
    const { promise, resolve } = createDeferredOnce<readonly (TeamReferenceChoice | null)[] | null>();
    const cancel = () => resolve(null);
    const id = Modal.show({
        component: TeamReferenceReview, props: { references, heading, accept: resolve },
        closeOnBackdrop: true, onRequestClose: cancel, onHostUnmount: cancel,
        chrome: referenceSheetChrome(heading),
    });
    if (!id) return null;
    const dismiss = () => { cancel(); Modal.hide(id); };
    signal?.addEventListener('abort', dismiss, { once: true });
    if (signal?.aborted) dismiss();
    try {
        return await promise;
    } finally {
        signal?.removeEventListener('abort', dismiss);
    }
}

/** Team create and Copy to both review the maker’s draft on the addressed Home before its create Action. */
export async function prepareTeamArtifactDraft<T>(input: Readonly<{
    body: T;
    owner: ArtifactTeamOwner | undefined;
    scope: ServerAccountScope | null;
    collect: (body: T, teamId: string) => readonly TeamArtifactReferenceV1[];
    parse: (candidate: unknown) => T;
    signal?: AbortSignal;
    isCurrent: () => boolean;
}>): Promise<T | null> {
    const { body, owner, scope, collect, parse, isCurrent, signal } = input;
    if (!owner) return body;
    if (!scope || !isCurrent() || signal?.aborted) return null;
    try {
        const references = collect(body, owner.teamId);
        if (!references.length) return body;
        const review = await reviewTeamArtifactReferencesV1({ teamId: owner.teamId, serverId: scope.serverId, references,
            list: async query => {
                const result = await runTeamAction({ scope, actionId: 'artifact.list', input: query, signal,
                    parse: value => ArtifactActionOutputSchemasV1['artifact.list'].parse(value) });
                if (result.kind === 'failed') throw new Error(teamReadFailureLabel(result.failure));
                return result.value;
            },
        });
        if (!isCurrent() || signal?.aborted) return null;
        if (!review.length) return body;
        const chosen = await askForArtifactReferenceChoices(review.map(reference => {
            const kind = t(`artifacts.teamReferences.kinds.${reference.what}`);
            return { key: referenceKey(reference), label: reference.title ? `${kind} · ${reference.title}` : kind,
                replacements: reference.replacements };
        }), { title: t('artifacts.teamReferences.title'), description: t('artifacts.teamReferences.description') }, signal);
        if (!chosen || !isCurrent() || signal?.aborted) return null;
        try {
            return parse(applyTeamArtifactReferenceChoicesV1(body, review, chosen,
                { session: t('crews.session'), subagent: t('crews.subagent') }));
        } catch {
            Modal.alert(t('artifacts.teamReferences.title'), t('artifacts.teamReferences.invalid'));
            return null;
        }
    } catch (error) {
        if (isCurrent() && !signal?.aborted) {
            Modal.alert(t('artifacts.teamReferences.title'), error instanceof Error ? error.message : t('teams.errors.loadFailed'));
        }
        return null;
    }
}
