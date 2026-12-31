import * as React from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { HAPPIER_PAGE_METRICS } from '../presentation/layout/pageMetrics.js';
import { HappierShareSheet, HappierShareSummary } from '../presentation/sharing/ShareSheet.js';
import { buildShareSheetSelectionStep, SHARE_DIRECTORY_KINDS, ShareHelp, shareSheetStepId } from './buildShareSheetSelectionStep.js';
import { useShareSheetHost } from './useShareSheetHost.js';
import type { ShareSheetHost } from './shareSheetHost.js';
import type { ShareCandidateRowModel, ShareDirectoryKind, ShareGrantRowModel, ShareSheetActions, ShareSheetCommit, ShareSheetFooterStatus, ShareSheetModel } from './shareGrantModels.js';
import type { ShareSheetAdapter, ShareSheetPresentation } from './shareSheetModels.js';
const noop = () => {};
export type ShareSheetProps<TRow extends ShareGrantRowModel> = Readonly<{
    host?: ShareSheetHost;
    model: ShareSheetModel<TRow>;
    actions: ShareSheetActions<TRow['level']['value']>;
    adapter: ShareSheetAdapter<TRow>;
    /** Resolve a member route for this host. A null result uses the existing copy-failed feedback. */
    resolveLinkPath?: (path: string) => string | null;
    presentation: ShareSheetPresentation;
    onRequestClose?: () => void;
    /** Reviewed flows replace Done with their commit action in the one primary slot. */
    primaryAction?: NonNullable<React.ComponentProps<typeof HappierShareSheet>['done']> & Readonly<{ loading?: boolean }>;
    /** The host's own field above the sheet is filled first: the search doesn't take the cursor on opening. */
    hostFieldFirst?: boolean;
    /** A host's explicit navigation intent opens a row without replacing the sheet or its state. */
    openRowRequest?: Readonly<{ key: string }>;
    /** An entry can resume the directory step the person was using. */
    openDirectoryRequest?: ShareDirectoryKind;
    testID: string;
    /**
     * A floating host's bound for the sheet's list. The list owns its own scroll (SelectionList contract), so a
     * popover passes its height here and keeps its own surface unscrolled instead of nesting a second scroller.
     */
    maxHeight?: number;
    /**
     * A presenter with its own head (the share card) receives Copy link and the sheet's rare operations there, as one
     * element it places in the head, instead of in the footer and the rows. Called again when they change.
     */
    publishHeaderActions?: (actions: React.ReactNode) => void;
}>;

/**
 * Whom Invite may add for the typed words: everyone a directory offers for them who can be added, or only the one they
 * name exactly. Access is never given on a guess, so several matches leave the choice to the suggestions.
 * Searchable directories answer the words themselves; fixed lists match the name. A directory that has more to say
 * than it answered is named instead: the person meant may be further on.
 */
async function findInvitees<TRow extends ShareGrantRowModel>(model: ShareSheetModel<TRow>, query: string,
    signal: AbortSignal): Promise<readonly ShareCandidateRowModel[] | ShareDirectoryKind | null> {
    const current = model.owner ? [model.owner, ...model.grants] : model.grants;
    const present = new Set(current.map(row => row.principal.key));
    const needle = query.toLocaleLowerCase();
    const names = ({ principal }: Pick<ShareCandidateRowModel, 'principal'>) => [
        principal.displayName,
        principal.handle,
        // A Group's secondary label is its Team, so it cannot identify the Group as a recipient.
        principal.ref.kind === 'group' ? undefined : principal.secondaryLabel,
    ].flatMap(name => name ? [name.toLocaleLowerCase()] : []);
    const isExact = (row: Pick<ShareCandidateRowModel, 'principal'>) =>
        names(row).some(name => name === needle || name === `@${needle}`);
    const found = new Map<string, ShareCandidateRowModel>();
    let incomplete = false;
    const reportIncomplete = () => { incomplete = true; };
    for (const kind of SHARE_DIRECTORY_KINDS) {
        const source = model.directory.sections.find(section => section.kind === kind);
        if (!source) continue;
        const rows = source.resolveCandidates ? await source.resolveCandidates(query, signal, reportIncomplete).catch(() => {
            if (kind === 'team') reportIncomplete();
            return [];
        }) : source.candidates.filter(row => names(row).some(name => name.includes(needle)));
        if (signal.aborted) return null;
        if (incomplete) return kind;
        for (const row of rows) found.set(row.principal.key, row);
    }
    const matches = [...found.values()];
    const eligible = (rows: readonly ShareCandidateRowModel[]) =>
        rows.filter(row => row.addition.kind !== 'blocked' && !present.has(row.principal.key));
    const exact = matches.filter(isExact);
    const exactKeys = new Set([...current.filter(isExact), ...exact].map(row => row.principal.key));
    if (exactKeys.size === 0) return eligible(matches);
    // Somebody of this name may already have access, or can't be added: only the person knows who was meant.
    return exactKeys.size === 1 && eligible(exact).length === 1 ? exact : null;
}

/**
 * The one share sheet. Sessions, workflows, roles and launch profiles all mount it with their own
 * adapter; there is no second sheet. It owns the list, which grant is open, the browsed directory
 * and Copy link.
 */
export function ShareSheet<TRow extends ShareGrantRowModel>(props: ShareSheetProps<TRow>): React.ReactElement {
    const { model, actions, adapter, presentation, onRequestClose, testID } = props;
    const levels: ShareSheetAdapter['levels'] = adapter.levels;
    const host = useShareSheetHost(props.host);
    const { writeClipboard, phone, host: presentationHost, onFooterLayout } = host.usePresentation();
    const [expanded, setExpanded] = React.useState<string | null>(props.openRowRequest?.key ?? null);
    React.useEffect(() => {
        if (props.openRowRequest) setExpanded(props.openRowRequest.key);
    }, [props.openRowRequest]);
    const [directoryKind, setDirectoryKind] = React.useState(props.openDirectoryRequest);
    React.useEffect(() => {
        if (props.openDirectoryRequest) setDirectoryKind(props.openDirectoryRequest);
    }, [props.openDirectoryRequest]);
    const [copiedPath, setCopiedPath] = React.useState<string | null>(null);
    // Suggestions appear once someone starts adding and stay for the sheet's life: hiding them again on
    // blur would pull a row out from under the click that blurred the field. A compact popover is the
    // add flow itself, so it always lists them.
    const [addingStarted, setAddingStarted] = React.useState(false);
    const revealSuggestions = presentation === 'compact' || addingStarted || model.directory.query.trim().length > 0;
    // An open row belongs to its person. When they are gone nothing is open, so a second press on Remove access
    // never lands on somebody else. A republished or failed row is still present, so it is left alone.
    const previousGrants = React.useRef(model.grants);
    // Once the person added from the search has access, the search is done: who has access leads again, and Enter
    // never lands on whatever else matched. Until then the row stays, because a refusal is said on it.
    const adding = React.useRef<string | null>(null);
    React.useEffect(() => {
        if (adding.current === null || !model.grants.some(row => row.principal.key === adding.current)) return;
        adding.current = null;
        actions.setQuery('');
    }, [actions, model.grants]);
    React.useEffect(() => {
        const previous = previousGrants.current;
        previousGrants.current = model.grants;
        if (previous === model.grants || expanded === null) return;
        const removed = previous.find((row) => row.principal.key === expanded);
        if (!removed || model.grants.some((row) => row.principal.key === expanded)) return;
        setExpanded(null);
        if (!model.draft) host.announceRemoval(removed.principal);
    }, [expanded, model.draft, model.grants]);

    const linkPath = adapter.linkPath;
    const linkUrl = adapter.linkUrl;
    const copyTarget = linkUrl ?? linkPath;
    const copyLink = copyTarget ? {
        copied: copiedPath === copyTarget,
        onCopy: () => {
            void (async () => {
                const url = linkUrl ?? (props.resolveLinkPath
                    ? props.resolveLinkPath(copyTarget)
                    : `${host.applicationBaseUrl()}${copyTarget}`);
                if (!url || !await writeClipboard(url)) {
                    host.copyLinkFailed();
                    return;
                }
                setCopiedPath(copyTarget);
                host.announce(host.text('shareSheet.linkCopied'));
            })();
        },
    } : undefined;
    const idPrefix = testID === `${adapter.namespace}-editor` ? '' : `${testID}:`;
    const headerHosted = props.publishHeaderActions !== undefined;
    // A tabbed sheet (People | Link): the link editor is the Link tab's body, the summary closes People and Publish to
    // Store is one row at the end of either. Both panes stay mounted once opened, so a half-made link survives a look at People.
    const linkTab = presentation !== 'inline' && adapter.publicLink?.placement === 'tab' && adapter.publicLink.renderContent
        ? adapter.publicLink.renderContent : null;
    const [tab, setTab] = React.useState<'people' | 'link'>(() => linkTab && props.openRowRequest?.key === 'public-link' ? 'link' : 'people');
    const [linkOpened, setLinkOpened] = React.useState(false);
    const hasLinkTab = linkTab !== null;
    const [linkCommit, setLinkCommit] = React.useState<ShareSheetCommit | ShareSheetFooterStatus | null>(null);
    React.useEffect(() => {
        if (hasLinkTab && props.openRowRequest?.key === 'public-link') {
            setLinkOpened(true);
            setTab('link');
        }
    }, [hasLinkTab, props.openRowRequest]);
    const peopleComposition = presentation !== 'inline' && (linkTab !== null || adapter.composition === 'people');
    const rosterAdapter = React.useMemo(() => peopleComposition ? { ...adapter, publicLink: undefined, publishToStore: undefined, description: undefined }
        : adapter, [adapter, peopleComposition]);
    // Browse keeps its list for the next person; only the root's search is done with the one it was for.
    const input = { host, model, actions, adapter: rosterAdapter, presentation, onExpand: setExpanded,
        onAdd: (key: string) => { if (!directoryKind) adding.current = key; }, expandedKey: expanded, idPrefix, revealSuggestions,
        tabbed: peopleComposition, headerHosted, ...(copyLink ? { copyLink } : {}) };
    // Keep the signed-in Copy link in the menu when the phone already has a guest Link tab.
    const latest = React.useRef({ copyLink, setExpanded, expanded, headerMenu: adapter.headerMenu });
    latest.current = { copyLink, setExpanded, expanded, headerMenu: adapter.headerMenu };
    // The head is published again when an entry comes, goes or is renamed, not on every render of the domain.
    const headerMenuKey = adapter.headerMenu?.map(item => `${item.id}:${item.title}`).join('|') ?? '';
    const helpLabel = (Object.values(levels).some(level => level.help) || adapter.notes?.length)
        ? adapter.helpLabel ?? host.text('common.details') : null;
    const copyLabel = host.text(copyLink?.copied ? 'shareSheet.linkCopied' : 'shareSheet.copyLink');
    const copyLinkInMenu = phone && hasLinkTab;
    const publishHeaderActions = props.publishHeaderActions;
    React.useEffect(() => {
        if (!publishHeaderActions) return undefined;
        const copy = copyTarget ? { label: copyLabel, testID: `${idPrefix}${adapter.namespace}-copy-link`,
            onPress: () => latest.current.copyLink?.onCopy() } : undefined;
        publishHeaderActions(<host.HeaderActions menuTestID={`${idPrefix}${adapter.namespace}-more`}
            {...(copy && !copyLinkInMenu ? { copyLink: copy } : {})}
            menu={[
                ...(copy && copyLinkInMenu ? [{ id: 'copy-link', title: copy.label, testID: copy.testID, onSelect: copy.onPress }] : []),
                ...(helpLabel ? [{ id: 'access-help', title: helpLabel, testID: `${idPrefix}${adapter.namespace}-help-open`,
                    onSelect: () => latest.current.setExpanded('access-help') }] : []),
                ...(latest.current.headerMenu ?? []).map(item => ({ id: item.id, title: item.title, testID: item.testID,
                    onSelect: () => latest.current.headerMenu?.find(current => current.id === item.id)?.onSelect() })),
            ]} />);
        return () => publishHeaderActions(null);
    }, [adapter.namespace, copyLabel, copyLinkInMenu, headerMenuKey, helpLabel, host, idPrefix, copyTarget, publishHeaderActions]);
    const [inviting, setInviting] = React.useState(false);
    const inviteRequest = React.useRef<AbortController | null>(null);
    React.useEffect(() => () => inviteRequest.current?.abort(), []);
    const invite = () => {
        const query = model.directory.query.trim();
        // Nothing typed yet: Invite opens the suggestions, as focusing the field does.
        if (!query) { setAddingStarted(true); return; }
        inviteRequest.current?.abort();
        const request = new AbortController();
        inviteRequest.current = request;
        setInviting(true);
        void findInvitees(model, query, request.signal).then((matches) => {
            if (request.signal.aborted) return;
            if (matches === null) { setAddingStarted(true); return; }
            // Browse holds the same words with the rest of the matches, or the failure and its Retry.
            if (typeof matches === 'string') { setDirectoryKind(matches); host.announce(host.text('shareSheet.searchIncomplete')); return; }
            const [match] = matches;
            if (match && matches.length === 1) { adding.current = match.principal.key; actions.addPrincipal(match.principal.ref); }
            else {
                setAddingStarted(true);
                if (!match) host.announce(host.noMatchingPeople(query));
            }
        }).finally(() => { if (inviteRequest.current === request) { inviteRequest.current = null; setInviting(false); } });
    };
    const rootStep = buildShareSheetSelectionStep(input);
    const source = directoryKind && model.directory.sections.find((section) => section.kind === directoryKind);
    const activeStep = directoryKind ? buildShareSheetSelectionStep({ ...input, directoryKind }) : null;
    const done = onRequestClose ? { testID: `${idPrefix}${adapter.namespace}-done`, label: host.text('common.done'), onPress: onRequestClose } : undefined;
    const sectionContext = { idPrefix, editable: model.editable, onExpand: setExpanded, revealSuggestions };
    const help = rootStep.helpInFooter && !directoryKind
        ? <ShareHelp host={host} adapter={adapter} testID={`${idPrefix}${adapter.namespace}-help`} /> : null;
    const summary = peopleComposition && !directoryKind && adapter.summary?.length
        ? <HappierShareSummary host={presentationHost} testID={`${idPrefix}${adapter.namespace}-summary`}
            facts={adapter.summary.map(fact => ({ text: fact.text, icon: <host.Icon name={fact.icon} size="line" /> }))} />
        : null;
    const summaryLead = peopleComposition && !directoryKind && adapter.summaryLead ? <View style={SUMMARY_LEAD}>{adapter.summaryLead}</View> : null;
    const publish = peopleComposition ? adapter.publishToStore : undefined;
    const publishRow = publish ? <host.NavigationRow icon="store" title={publish.label} subtitle={publish.description}
        testID={`${idPrefix}${adapter.namespace}-publish-to-store`} onPress={publish.onOpen} /> : null;
    // The Link pane's commit stands in the footer, so the row under both panes never covers it.
    const linkFooter = tab === 'link' ? linkCommit : null;
    const commit = linkFooter && 'onPress' in linkFooter ? linkFooter : null;
    // A phone keeps the footer for Done; the link's own row says the same count above it.
    const status = linkFooter && 'status' in linkFooter && presentation === 'full' && !phone ? linkFooter.status : undefined;
    const list = <host.List rootStep={rootStep} syncActiveStep={activeStep ?? undefined}
        onActiveStepChange={(step) => {
            setDirectoryKind(model.directory.sections.find((section) => step.id === shareSheetStepId(adapter.namespace, section.kind))?.kind);
        }}
        inputValue={model.directory.query} onChangeInputValue={(query) => {
            inviteRequest.current?.abort();
            actions.setQuery(query);
        }}
        onInputFocus={() => setAddingStarted(true)}
        selectedOptionId={expanded} onSelect={noop} onRequestClose={onRequestClose ?? noop}
        optionsHostInlineControls
        selectionMark="none"
        listAccessibilityLabel={adapter.title} testID={`${testID}:list`}
        inputTestID={idPrefix ? `${testID}:${adapter.namespace}-search` : `${adapter.namespace}-search`}
        {...(peopleComposition && rootStep.inputPlaceholder !== undefined ? { inputPlacement: 'field' as const, inputAside: <host.Button emphasis="secondary"
            label={host.text('shareSheet.invite')} testID={`${idPrefix}${adapter.namespace}-invite`} onPress={invite}
            loading={inviting} disabled={inviting} /> } : {})}
        autoFocusInputOnWeb={!phone && presentation !== 'inline' && tab === 'people' && !props.hostFieldFirst} autoFocusInputOnNative={false}
        surface={presentation === 'inline' ? 'none' : undefined}
        bodyFooter={help || summaryLead || summary ? <>{help}{summaryLead}{summary}</> : undefined}
        // A popover has no footer beside Done: its list keeps the note in view below the rows.
        pinnedRow={presentation === 'compact' && adapter.footnote
            ? <View style={[PINNED_NOTE, { borderTopColor: presentationHost.borderColor }]}>
                <presentationHost.Text tone="secondary" variant="meta">{adapter.footnote}</presentationHost.Text>
            </View> : undefined}
        fillAvailableSpace={presentation === 'full'}
        {...(props.maxHeight === undefined ? { heightBehavior: presentation === 'full' ? 'content' as const : 'stabilizedContentHeight' as const }
            : { maxHeight: props.maxHeight, heightBehavior: 'fixedToMaxHeight' as const })}
        pagination={source ? { hasMore: source.hasMore, loadingMore: source.loadingMore, requestKey: source.cursor,
            error: source.error?.message, onEndReached: () => actions.loadMore(source.kind),
            ...(source.error?.retryable === false ? {} : { onRetry: () => actions.retryDirectory(source.kind) }),
            loadingLabel: host.text('common.loading'), moreLabel: host.text('shareSheet.browseAll'), retryLabel: host.text('common.retry'),
            endReachedLabel: source.candidates.length === 0 ? '' : host.text('shareSheet.allLoaded') } : undefined} />;
    const handoffs = [
        ...(copyLink && !headerHosted ? [{ testID: `${idPrefix}${adapter.namespace}-copy-link`, label: host.text(copyLink.copied ? 'shareSheet.linkCopied' : 'shareSheet.copyLink'),
            leading: <host.Icon name="link" />, onPress: copyLink.onCopy }] : []),
        ...(adapter.sendCopy ? [{ testID: `${idPrefix}${adapter.namespace}-send-copy`, label: host.text('shareSheet.sendCopy'),
            leading: <host.Icon name="copy" />, onPress: adapter.sendCopy }] : []),
        ...(adapter.publishToStore ? [{ testID: `${idPrefix}${adapter.namespace}-publish-to-store`,
            label: adapter.publishToStore.label, onPress: adapter.publishToStore.onOpen }] : []),
    ];
    // A full sheet's pane takes the room the list would; a popover's pane is as tall as what it holds.
    const paneShown = presentation === 'full' ? PANE_FILL : PANE_FIT;
    return <HappierShareSheet testID={testID} presentation={presentation} phone={phone} host={presentationHost} Button={host.Button}
        handoffs={peopleComposition ? handoffs.filter(action => action.testID !== `${idPrefix}${adapter.namespace}-publish-to-store`) : handoffs}
        noteIcon={status ? <host.Icon name="eye" /> : undefined}
        note={commit ? commit.note : status ? status : presentation === 'full' ? adapter.footnote ?? (peopleComposition && tab === 'people' ? host.text('shareSheet.footnote') : undefined) : undefined}
        // Finishing stays quiet beside a link; while the link is still being set up, leaving is its Cancel.
        primary={props.primaryAction ?? commit ?? (peopleComposition && tab === 'people' ? done : undefined)}
        cancel={commit && done && !props.primaryAction ? { ...done, label: host.text('common.cancel') } : undefined}
        done={done} onFooterLayout={onFooterLayout}>
        {linkTab ? <host.Tabs accessibilityLabel={adapter.title} value={tab}
            tabs={[{ key: 'people', label: host.text('shareSheet.tabs.people'), testID: `${idPrefix}${adapter.namespace}-tab:people` },
                // The Link tab keeps the link row's id, so every entry that opened the link still opens it.
                { key: 'link', label: host.text('shareSheet.tabs.link'), testID: `${idPrefix}${adapter.namespace}-public-link`,
                    ...(adapter.publicLink?.tabDetail ? { detail: adapter.publicLink.tabDetail } : {}) }]}
            onChange={(key) => {
                if (key === 'link') setLinkOpened(true);
                setTab(key === 'link' ? 'link' : 'people');
            }} /> : adapter.description && !peopleComposition ? <host.Description>{adapter.description}</host.Description> : null}
        {peopleComposition ? <>
            <View style={tab === 'people' || !linkTab ? [paneShown, linkTab ? PANE_UNDER_TABS : null] : PANE_HIDDEN} testID={`${idPrefix}${adapter.namespace}-pane:people`}>
                {list}
            </View>
            {/* The link editor stands on the rows' text edge, its field on the line the People field has. */}
            {linkTab && (linkOpened || tab === 'link') ? <ScrollView style={tab === 'link' ? paneShown : PANE_HIDDEN}
                testID={`${idPrefix}${adapter.namespace}-pane:link`} keyboardShouldPersistTaps="handled">
                <View style={LINK_PANE_CONTENT}>{linkTab({ ...sectionContext,
                    ...(presentation === 'full' ? { publishCommit: setLinkCommit } : {}) })}</View>
            </ScrollView> : null}
            {directoryKind && tab === 'people' ? null : publishRow}
        </> : list}
    </HappierShareSheet>;
}

const PANE_FILL = { flex: 1, minHeight: 0 } as const;
const PANE_FIT = { flexShrink: 1, minHeight: 0 } as const;
const PANE_UNDER_TABS = { paddingTop: HAPPIER_PAGE_METRICS.rowPaddingVerticalPx } as const;
const SUMMARY_LEAD = { paddingHorizontal: HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx, paddingVertical: HAPPIER_PAGE_METRICS.rowPaddingVerticalPx } as const;
const PANE_HIDDEN = { display: 'none' } as const;
const PINNED_NOTE = { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx,
    paddingVertical: HAPPIER_PAGE_METRICS.groupHeadingGapPx } as const;
const LINK_PANE_CONTENT = { paddingHorizontal: HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx,
    paddingTop: HAPPIER_PAGE_METRICS.rowPaddingVerticalPx, paddingBottom: HAPPIER_PAGE_METRICS.groupHeadingGapPx } as const;
