import { OFFICE_EDITOR_HOLDER_UNREACHABLE } from '@happier-dev/plugins-office-editor';
import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionFailureCauseV1';
import { MACHINE_MANAGE_REQUIRED } from '@happier-dev/protocol/machines/machineAccessV1';

/** What the connected editor's page is showing now; the hook's state is mapped onto it by the page that mounts it. */
export type ConnectedEditorLaunch = Readonly<{
    editorUrl: string;
    form: Readonly<{ access_token: string; access_token_ttl: string; ui_defaults: string }>;
}>;

/** The connection as the person reviewed it: the name they gave it, and its server. */
export type ConnectedEditorIdentity = Readonly<{ title: string; destination: string }>;

/** Why the document never opened there. The file is unchanged in each. */
export type ConnectedEditorNotOpened = 'unreachable' | 'cannotLoad' | 'format' | 'macro' | 'connection' | 'https'
    /** The server doesn't sign its requests · doesn't answer · has no connection here, or two · isn't an editor · names another address. */
    | 'noKey' | 'noAnswer' | 'signedOut' | 'twice' | 'notEditor' | 'otherAddress'
    /** Somebody else's computer, and its owner hasn't allowed this there. */
    | 'needsManage';

/** While one of these holds, the editor stands in the file's place. */
export type ConnectedEditorStage =
    | Readonly<{ kind: 'opening' }>
    | Readonly<{ kind: 'open'; launch: ConnectedEditorLaunch }>
    | Readonly<{ kind: 'closing' }>;

export type ConnectedEditorChoiceFailure = 'copyNotWritten' | 'choiceIncomplete';

/** One quiet line over the ordinary viewer. */
export type ConnectedEditorNews =
    | Readonly<{ kind: 'elsewhere' }>
    | Readonly<{ kind: 'saved' }>
    /** refusal: the Home's or the computer's own typed answer, for the words it already has. */
    | Readonly<{ kind: 'notOpened'; why: ConnectedEditorNotOpened; refusal?: Readonly<{ code: string; cause: ActionFailureCauseV1 }> }>
    | Readonly<{ kind: 'notSaved' }>
    /** refusal: the code of a save that was refused for a reason; without it nobody knows more. */
    | Readonly<{ kind: 'choiceFailed'; reason: ConnectedEditorChoiceFailure; refusal?: string }>
    /** The editor was open and its result never arrived: the last changes may be saved or not. */
    | Readonly<{ kind: 'unconfirmed' }>
    | Readonly<{ kind: 'stopped'; lastSave: 'none' | 'saved' | 'refused' }>;

/** The server without its scheme: "office.acme.example". */
export function connectedEditorHost(destination: string): string {
    try { return new URL(destination).host; } catch { return destination; }
}

type Edition = Readonly<{ revision: string; sha256: string }>;
type Recovery = Readonly<{ id: string }>;

/** The state of `useConnectedOfficeEditor`, as far as it is shown. */
export type ConnectedEditorState =
    | Readonly<{ kind: 'idle' | 'opening' | 'cancelling' }>
    /** wasOpen: the result of an editor that was open is unknown. */
    | Readonly<{ kind: 'unreachable'; wasOpen?: true }>
    | Readonly<{ kind: 'open'; launch: ConnectedEditorLaunch }>
    | Readonly<{ kind: 'openElsewhere' | 'closing'; review: ConnectedEditorIdentity }>
    /** neverOpened: the request to open was itself refused, so there is nothing that could have been saved.
     *  cause: what the refusal itself named beneath its code. */
    | Readonly<{ kind: 'ended'; review: ConnectedEditorIdentity; neverOpened?: true; cause?: ActionFailureCauseV1; outcome:
        | Readonly<{ kind: 'saved' | 'unchanged'; edition: Edition }>
        | Readonly<{ kind: 'refused'; code: string; edition?: Edition; recovery?: Recovery }>
        | Readonly<{ kind: 'stopped'; edition: Edition; lastSave: 'none' | 'saved' | 'refused'; recovery?: Recovery }> }>;

export type ConnectedEditorView =
    | Readonly<{ kind: 'viewer'; news: ConnectedEditorNews | null }>
    | Readonly<{ kind: 'stage'; stage: ConnectedEditorStage }>
    | Readonly<{ kind: 'twoVersions'; recovery: Recovery; changed: boolean; stopped: boolean }>;

const NOT_OPENED_CODES: Readonly<Record<string, ConnectedEditorNotOpened>> = {
    office_editor_provider_unavailable: 'connection',
    office_editor_connection_unavailable: 'connection',
    office_editor_https_required: 'https',
    office_editor_account_not_connected: 'signedOut',
    office_editor_account_reconnect_required: 'signedOut',
    office_editor_account_ambiguous: 'twice',
    office_editor_destination_invalid: 'notEditor',
    office_editor_same_origin_refused: 'notEditor',
    office_editor_discovery_unavailable: 'notEditor',
    office_editor_discovery_unreachable: 'noAnswer',
    office_editor_discovery_http_error: 'notEditor',
    office_editor_discovery_host_mismatch: 'otherAddress',
    office_editor_discovery_proof_missing: 'noKey',
    office_editor_discovery_format_unavailable: 'format',
    office_editor_format_unsupported: 'format',
    office_editor_macro_content: 'macro',
    office_editor_load_failed: 'cannotLoad',
    office_editor_artifact_source_unavailable: 'cannotLoad',
    [OFFICE_EDITOR_HOLDER_UNREACHABLE]: 'unreachable',
    office_editor_document_route_unavailable: 'unreachable',
    [MACHINE_MANAGE_REQUIRED]: 'needsManage',
};

/** The guarded writer's words for: the file is no longer the one that was opened. */
const SAVED_FIRST_CODES: readonly string[] = ['version_mismatch', 'hash_mismatch'];

const viewer = (news: ConnectedEditorNews | null): ConnectedEditorView => ({ kind: 'viewer', news });

export function resolveConnectedEditorView(state: ConnectedEditorState): ConnectedEditorView {
    switch (state.kind) {
        case 'idle':
        case 'cancelling': return viewer(null);
        case 'opening': return { kind: 'stage', stage: { kind: 'opening' } };
        case 'open': return { kind: 'stage', stage: { kind: 'open', launch: state.launch } };
        case 'closing': return { kind: 'stage', stage: { kind: 'closing' } };
        case 'openElsewhere': return viewer({ kind: 'elsewhere' });
        case 'unreachable': return viewer(state.wasOpen ? { kind: 'unconfirmed' } : { kind: 'notOpened', why: 'cannotLoad' });
        case 'ended': break;
    }
    const { outcome } = state;
    switch (outcome.kind) {
        case 'saved': return viewer({ kind: 'saved' });
        case 'unchanged': return viewer(null);
        case 'refused':
        case 'stopped': break;
    }
    if (outcome.recovery) return { kind: 'twoVersions', recovery: outcome.recovery,
        changed: outcome.kind === 'refused' && SAVED_FIRST_CODES.includes(outcome.code), stopped: outcome.kind === 'stopped' };
    if (outcome.kind === 'stopped') return viewer({ kind: 'stopped', lastSave: outcome.lastSave });
    const { cause } = state;
    const why = NOT_OPENED_CODES[outcome.code] ?? NOT_OPENED_CODES[cause?.errorCode ?? ''];
    if (why) return viewer({ kind: 'notOpened', why });
    return viewer(state.neverOpened ? { kind: 'notOpened', why: 'cannotLoad', ...(cause && { refusal: { code: outcome.code, cause } }) } : { kind: 'notSaved' });
}
