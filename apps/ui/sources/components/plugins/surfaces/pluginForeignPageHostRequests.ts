import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { ComposerRefV1Schema, composerRefsV1Equal, type ComposerRefV1 } from '@happier-dev/protocol/plugins/ui/composerRef';
import type { PluginUiHostApiRequestEnvelopeV1, PluginUiHostApiRequestMethodV1, PluginUiJsonValueV1 } from '@happier-dev/protocol/plugins/ui';

type ForeignPage = NonNullable<ActionExecutorContext['foreignPage']>;
type Payload = Readonly<Record<string, unknown>>;
type Reach = (payload: Payload, page: ForeignPage, mountedComposer: ComposerRefV1 | undefined) => boolean;

const always: Reach = () => true;
const isHere = (sessionId: unknown, page: ForeignPage) => typeof sessionId === 'string'
    && Boolean(page.machineId) && page.readSessionMachineId(sessionId) === page.machineId;
const session: Reach = ({ sessionId }, page) => isHere(sessionId, page);
/** Review exploration selects the page's computer. A Session seed may borrow a Session there. */
const seed: Reach = ({ teamModelFromSessionId, exploreApp, placement }, page) => {
    if (exploreApp !== undefined && (!page.machineId || readRecord(placement).machineId !== page.machineId)) return false;
    return teamModelFromSessionId === undefined || isHere(teamModelFromSessionId, page);
};
/** A message box of a Session there, or the new Session draft the page is shown in. */
const composer: Reach = (payload, page, mountedComposer) => {
    const ref = ComposerRefV1Schema.safeParse(payload.ref);
    return ref.success && ('sessionId' in ref.data ? isHere(ref.data.sessionId, page)
        : ref.data.kind === 'newSession' && mountedComposer !== undefined && composerRefsV1Equal(ref.data, mountedComposer));
};

/**
 * What a page whose code another person's computer supplied may ask the App itself for. Actions and host reads keep
 * the Action rule. The rest is the page's own frame, that computer, or an App screen in which the person chooses.
 * A method that is not listed is refused.
 */
const REACH: Readonly<Partial<Record<PluginUiHostApiRequestMethodV1, Reach>>> = {
    // The page itself.
    context: always, watchContext: always, publishCurrentUiContext: always, watchCurrentUiAction: always, presentActionFailure: always,
    replacePageLocation: always, setPageNavigation: always, pageBack: always, setUnsavedChanges: always, settleEphemeralInput: always,
    notify: always, confirm: always, diagnostic: always, disposeHostResource: always,
    // Decided by the Action rule.
    executeAction: always, admitAction: always, actionControl: always, widgetArea: always, readResource: always, watchResource: always,
    openResource: always, openExternalLink: always, writeClipboard: always, writeClipboardImage: always,
    // Bound to the computer the page is mounted from.
    downloadFile: always, readStoredImage: always, watchLiveStream: always, inspectComposerContent: always, releaseComposerContent: always,
    readMachineDisplayName: ({ machineId }, page) => Boolean(page.machineId) && machineId === page.machineId,
    readSession: session, watchSession: session, revealSessionInput: session,
    readComposer: composer, readDiscussionComposer: composer, watchComposer: composer, applyComposer: composer, focusComposer: composer,
    setComposerDecorations: composer, acquireComposerInputLock: composer, pickComposerMedia: composer,
    // Names the focused message box; every use of that name is checked above.
    activeComposer: always,
    // The person picks, drags, opens or sends in the App's own screen. pickWorkspaceFile with `content` also gives the page the
    // picked file itself; that one file is all it receives, read as the person who picked it.
    statOpenableContent: always, readOpenableContent: always, openSurface: always, openManagedMachineConfiguration: always,
    openConnectedAccounts: always, pickWorkspaceFile: always, selectActionInput: always, openExpressionPicker: always,
    openPageMachinePicker: always, openAutomationEvent: always, openAssignmentStart: always,
    readEntityDragItem: always, updateEntityDragDrop: ({ kind }) => kind !== 'mentionInComposer', watchEntityDragDrop: always,
    // Opening the page is navigation; a proposed edit would also answer with the Environment's own revision.
    openDeployment: ({ proposedServiceEdit }) => proposedServiceEdit === undefined,
    openNewSession: seed,
    openSideChat: (payload, page, mounted) => payload.kind === 'existing' ? session(payload, page, mounted)
        : seed(readRecord(payload.seed), page, mounted),
};

/** Methods that already answer a caller who may not see something keep that answer. */
const ABSENT: Readonly<Partial<Record<PluginUiHostApiRequestMethodV1, PluginUiJsonValueV1>>> = {
    readSession: null, readMachineDisplayName: { status: 'unavailable' }, deviceState: { status: 'unavailable', reason: 'scope_unavailable' },
};

/** The answer to a request that reaches beyond the page's computer, or undefined when the request may go on. */
export function refuseForeignPageHostRequest(request: Pick<PluginUiHostApiRequestEnvelopeV1, 'method' | 'payload'>, page: ForeignPage,
    mountedComposer: ComposerRefV1 | undefined, refusal: () => PluginUiJsonValueV1): PluginUiJsonValueV1 | undefined {
    if (REACH[request.method]?.(readRecord(request.payload), page, mountedComposer)) return undefined;
    const absent = ABSENT[request.method];
    return absent === undefined ? refusal() : absent;
}
