import { SHARE_SHEET_HOST } from '@/components/sharing/shareSheetHost';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import type { ResourceRecipientReadinessSummaryV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { useSessionAccessDirectory } from '@/components/sessions/access/useSessionAccessDirectory';
import { ShareSheet } from '@happier-dev/plugin-ui/components';
import { shareRecipientReadinessLabels } from '../shareRecipientReadinessLabels';
import { presentSharePrincipal, sharePrincipalKey } from '../sharePrincipalPresentation';
import { useShareRecipientReadiness } from '../useShareRecipientReadiness';
import { useShareViewerProfile } from '../useShareViewerProfile';
import type { ShareGrantRowModel, SharePrincipalPresentation, ShareSheetActions, ShareSheetAdapter, ShareUiReason } from '../shareSheetTypes';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { createDocumentShareAdapter } from './documentShareAdapter';
import { documentShareAccessLabel } from './documentShareLevels';
import { useDocumentShareController } from './useDocumentShareController';
import { DocumentSignedInLinkSection } from './DocumentSignedInLinkSection';
import { CopyValueField } from '@/components/ui/copy/CopyValueField';
import { Switch } from '@/components/ui/forms/Switch';
import { useDocumentPublicLinkController } from './useDocumentPublicLinkController';
import { Item } from '@/components/ui/lists/Item';
import { Text } from '@/components/ui/text/Text';
import type { DocumentShareSheetProps } from './DocumentShareSheet';

export type DocumentShareSelection = Readonly<{ recipients: readonly PrincipalRefV1[]; signedInLink: boolean }>;
export type ReviewedDocumentShareSelection = Readonly<{
    onSubmit(selection: DocumentShareSelection): Promise<void | Readonly<{ shareUrl?: string; /** What went wrong, in words; everything chosen stays. */ failure?: string }>>;
    /** Shares one version of a document as its own: what goes out stands above the people it goes to. */
    version?: Readonly<{
        shown: React.ReactNode | ((chosen: readonly SharePrincipalPresentation[],
            readiness: ReadonlyMap<string, ResourceRecipientReadinessSummaryV1>) => React.ReactNode);
        /** It goes back to a Task: its readers are chosen by name, never through a link. */
        toTask?: Readonly<{ suggested: readonly SharePrincipalPresentation[]; ready: (selected: readonly SharePrincipalPresentation[]) => boolean;
            /** Who was given the copy although it isn't on the Task yet; `again` finishes that return. */
            given?: readonly string[]; /** All of `given` can open the copy already. */ open: boolean; again: boolean }>;
    }>;
}>;

const EMPTY_TEAMS: readonly [] = [];
const EMPTY_GRANTS: readonly [] = [];
const NOBODY: readonly SharePrincipalPresentation[] = [];
const EMPTY_OPERATIONS = {};
const noop = () => {};
const styles = StyleSheet.create({
    root: { flex: 1, minHeight: 0 },
});

/** The existing sheet stages audience intent; the host's reviewed release owns every write. */
export function ReviewedDocumentShareSheet(props: DocumentShareSheetProps & Readonly<{
    scope: ServerAccountScope; reviewedSelection: ReviewedDocumentShareSelection;
}>) {
    const [selected, setSelected] = React.useState<readonly SharePrincipalPresentation[]>([]);
    // The Task's readers arrive while the person writes, and join whoever was added meanwhile. Another Task starts over.
    const suggested = props.reviewedSelection.version?.toTask?.suggested;
    const [joined, setJoined] = React.useState<typeof suggested>();
    if (suggested !== joined) {
        setJoined(suggested);
        setSelected(rows => suggested?.length ? [...suggested, ...rows.filter(row => !suggested.some(reader => reader.key === row.key))] : []);
    }
    const [query, setQuery] = React.useState('');
    const [signedInLink, setSignedInLink] = React.useState(false);
    const [pending, setPending] = React.useState(false);
    const [shared, setShared] = React.useState(false);
    const [failureMessage, setFailureMessage] = React.useState<string | null>(null);
    const [shareUrl, setShareUrl] = React.useState<string | null>(null);
    const [notice, setNotice] = React.useState<ShareUiReason | undefined>();
    const audience = useDocumentShareController({ artifactId: props.artifactId, kind: props.kind, scope: props.scope });
    // Nothing released yet: nobody has access, and the first release creates the document.
    const unreleased = audience.issue?.code === 'artifact_not_found';
    // Only the owner releases, so only the owner sees who has it.
    const owned = audience.model.owner !== null;
    const canReadLink = owned && audience.canLoadPublicLink;
    const link = useDocumentPublicLinkController({ artifactId: props.artifactId, kind: props.kind, scope: props.scope,
        audience: 'signed_in', enabled: canReadLink, canManage: false });
    const existingLink = link.publication !== null;
    const linkOn = existingLink || signedInLink;
    const linkState = link.error ? 'common.error' : canReadLink && !link.loaded ? 'common.loading' : linkOn ? 'common.on' : 'common.off';
    const present = owned ? audience.model.grants : EMPTY_GRANTS;
    const editable = !pending && !shared && (owned || unreleased);
    const version = props.reviewedSelection.version;
    const toTask = version?.toTask;
    const firstDirectory = useSessionAccessDirectory({ scope: props.scope, availability: 'available', contextTeams: EMPTY_TEAMS,
        operations: EMPTY_OPERATIONS, revision: 0, enabled: editable && unreleased });
    const directory = owned ? { sections: audience.model.directory.sections, retry: audience.actions.retryDirectory,
        loadMore: audience.actions.loadMore } : firstDirectory;
    const [seen] = React.useState(() => ({ current: new Map<string, SharePrincipalPresentation>() }));
    const sections = React.useMemo(() => directory.sections.map(section => ({ ...section,
        ...(section.resolveCandidates ? { resolveCandidates: async (...args: Parameters<NonNullable<typeof section.resolveCandidates>>) => {
            const candidates = await section.resolveCandidates!(...args);
            for (const row of candidates) seen.current.set(row.principal.key, row.principal);
            return candidates;
        } } : {}),
    })), [directory.sections]);
    const remove = (principal: PrincipalRefV1) => {
        if (editable && !toTask?.given?.includes(sharePrincipalKey(principal))) setSelected(rows => rows.filter(row => row.key !== sharePrincipalKey(principal)));
    };
    const actions: ShareSheetActions = {
        setQuery, retryDirectory: directory.retry, loadMore: directory.loadMore,
        addPrincipal: principal => {
            if (!editable) return;
            const key = sharePrincipalKey(principal);
            const known = seen.current.get(key) ?? directory.sections.flatMap(section => section.candidates)
                .find(row => row.principal.key === key)?.principal;
            if (known) setSelected(rows => rows.some(row => row.key === key) ? rows : [...rows, known]);
        },
        retryMutation: noop, setAccessLevel: noop, requestRemove: remove, confirmRemove: remove, cancelRemove: noop,
        explain: setNotice,
    };
    const profile = useShareViewerProfile(props.scope);
    // A version goes out as a copy of the person's own, so who can't open it is known before anybody gets it.
    const readiness = useShareRecipientReadiness(props.scope, version ? selected : NOBODY);
    const baseAdapter = createDocumentShareAdapter({ artifactId: props.artifactId, kind: props.kind,
            description: [props.description, props.previousPictureMayRemain ? t('files.pane.page.previousPictureMayRemain') : undefined].filter(Boolean).join('\n') || undefined,
            grants: owned ? audience.grants : EMPTY_GRANTS, loading: audience.loading, ...(audience.issue && !unreleased ? { issue: audience.issue } : {}),
            ...(notice ? { notice } : {}),
            readOnly: !audience.loading && !audience.issue && !owned, retryContent: audience.retryContent });
    const adapter: ShareSheetAdapter = {
        ...baseAdapter,
        levels: { view: { label: documentShareAccessLabel(props.artifactId, props.kind, 'view') },
            edit: { label: documentShareAccessLabel(props.artifactId, props.kind, 'edit') },
            admin: { label: documentShareAccessLabel(props.artifactId, props.kind, 'admin') } },
        showsLevelLock: () => true,
        principalTags: (principal, row) => [...new Set([...baseAdapter.principalTags?.(principal, row) ?? [],
            ...shareRecipientReadinessLabels(readiness.get(principal.key), false)])],
        // The row the whole document's sheet has, staged until Share like the people above it.
        ...(version && !toTask ? { sections: context => {
            const base = baseAdapter.sections?.(context) ?? {};
            if (context.directoryKind) return base;
            return { ...base, afterAccess: [...base.afterAccess ?? [], { kind: 'static', id: 'signed-in-link', options: [{
                id: 'signed-in-link', testID: `${context.idPrefix}document-share-signed-in-link-row`, subtitleLines: 2,
                label: t('shareSheet.documents.signedInLink.title'),
                subtitle: t(linkOn ? 'shareSheet.documents.signedInLink.on' : 'shareSheet.documents.signedInLink.off'),
                rightAccessoryOutsidePressable: true,
                rightAccessory: () => <Switch testID={`${context.idPrefix}document-share-signed-in-link`} value={linkOn}
                    accessibilityLabel={t('shareSheet.documents.signedInLink.title')} disabled={!editable || existingLink} onValueChange={setSignedInLink} />,
                ...(shareUrl ? { expandedContentVisibility: 'always' as const, expandedContentInset: 'text' as const,
                    expandedContent: () => <CopyValueField value={shareUrl} accessibilityLabel={t('shareSheet.documents.signedInLink.title')}
                        scope={props.scope} testID={`${context.idPrefix}document-share-signed-in-link-url`}
                        copyTestID={`${context.idPrefix}document-share-signed-in-link-copy`} /> } : {}),
            }] }] };
        } } satisfies Pick<ShareSheetAdapter, 'sections'> : {}),
        publicLink: version ? undefined : {
            label: t('botTemplates.signedInLink'), stateLabel: t(linkState),
            renderContent: context => link.error
                ? <Item title={link.issue?.message ?? t('common.error')} subtitle={t('common.retry')} onPress={() => void link.reload()} />
                : canReadLink && !link.loaded
                    ? <Text variant="meta">{t('common.loading')}</Text>
                    : <DocumentSignedInLinkSection value={linkOn} onChange={setSignedInLink}
                        disabled={!editable || existingLink} shareUrl={shareUrl} scope={props.scope} idPrefix={context.idPrefix} />,
        },
    };
    // This sheet shares a version; levels are changed on the template's page.
    const levelHeld: ShareUiReason = { code: 'level_held_while_sharing', message: t(version ? 'shareSheet.documents.version.level' : 'botTemplates.levelHeldWhileSharing') };
    // A new version reaches everyone who has it already; a first release needs somebody to reach.
    const canSubmit = editable && (toTask ? selected.length > 0 && toTask.ready(selected) : owned || selected.length > 0 || signedInLink);
    const submit = async () => {
        if (!canSubmit) return;
        setPending(true); setFailureMessage(null);
        try {
            const result = await props.reviewedSelection.onSubmit({ recipients: selected.map(row => row.ref), signedInLink });
            if (result?.failure) { setFailureMessage(result.failure); return; }
            setShareUrl(result?.shareUrl ?? null);
            setShared(true);
        } catch (error) {
            setFailureMessage(resolveActionExecutionErrorMessage(error, t(version ? 'shareSheet.documents.errors.unavailable' : 'botTemplates.unavailable'), { closedCodesOnly: true }));
        } finally { setPending(false); }
    };
    return <View style={styles.root}>
        {typeof version?.shown === 'function' ? version.shown(selected, readiness) : version?.shown}
        {failureMessage ? <AttentionBanner testID="document-share-error" tone="danger" title={failureMessage} /> : null}
        {/* Once shared, the sheet stands on who has it, also when Share was pressed from the list of people. */}
        <ShareSheet key={shared ? 'shared' : 'choosing'} host={SHARE_SHEET_HOST} presentation={props.presentation ?? 'full'} onRequestClose={props.onRequestClose}
            testID={props.testID ?? 'document-share-editor'} adapter={adapter} actions={actions} hostFieldFirst={toTask !== undefined}
            // Share is the sheet's one commit. Once shared, the sheet's own quiet Done ends it, like every share sheet
            // after its write, instead of a disabled "Shared" button the person has to close around.
            primaryAction={shared ? undefined
                : { testID: 'document-share-submit', label: toTask ? t(toTask.again ? 'common.retry' : 'sessionWork.cameBack.toTask.submit') : t('common.share'),
                    loading: pending, disabled: !canSubmit, onPress: () => { void submit(); } }}
            model={{ revision: selected.length, draft: true, editable, stale: false,
                owner: unreleased ? { principal: presentSharePrincipal({ ref: { kind: 'account', accountId: props.scope.accountId },
                    profile, viewerAccountId: props.scope.accountId }) } : audience.model.owner,
                // Whoever has it keeps that access: a release neither changes nor removes it, so these rows only say it.
                grants: [...present.map((row): ShareGrantRowModel => ({ ...row,
                    level: { kind: 'locked', value: row.level.value, reason: levelHeld }, removal: { kind: 'blocked', reason: levelHeld },
                })), ...selected.map((principal): ShareGrantRowModel => ({ grant: principal.ref, principal,
                    level: { kind: 'locked', value: 'view', reason: levelHeld },
                    removal: toTask?.given?.includes(principal.key) ? { kind: 'blocked', reason: levelHeld } : { kind: 'allowed' }, operation: { kind: 'idle' },
                    ...(shared || (toTask?.open && toTask.given?.includes(principal.key)) ? {} : { upcoming: true as const }) }))],
                directory: { query, sections } }} />
    </View>;
}
