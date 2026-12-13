import type * as React from 'react';

/** What a new Session starts as: a Preset (Code and Work included), a Role, or a Crew. */
export type StartAsKind = 'preset' | 'role' | 'crew';

export type StartAsChoice = Readonly<{ kind: StartAsKind; id: string }>;

/** One fact in a details pane ("Model · Opus 5.5 · High"). `id` lets the composer's own facts step aside. */
export type StartAsFact = Readonly<{
    id: string;
    label: string;
    value: string;
    glyph?: React.ReactNode;
}>;

/** What the details pane (phone: the details step) shows for one row, under the shared header. */
export type StartAsDetails = Readonly<{
    description?: string;
    sections: ReadonlyArray<Readonly<{ id: string; title: string; content: React.ReactNode }>>;
    /** The facts this row sets itself; the composer's own facts with the same ids are not repeated under it. */
    setsFactIds?: ReadonlyArray<string>;
}>;

/**
 * One row of the Start as list, projected by the owner of its kind (Presets, Roles, Crews). The picker owns
 * the row's look, search, selection and details placement; the owner supplies the words and the mark.
 */
export type StartAsRow = Readonly<{
    kind: StartAsKind;
    id: string;
    title: string;
    /** A muted tag beside the title: "Default", "Project crew". */
    tag?: string;
    /** The one summary line under the title. */
    summary: string;
    mark: React.ReactNode;
    /** Listed, dimmed and not choosable; `reason` is the typed cause in words. */
    unavailable?: Readonly<{ reason: string }>;
    details: StartAsDetails;
    /** The phone details step's "Edit …". */
    onEdit?: () => void;
    /** Extra words that should find this row ("Scout, Builder and Reviewer"). */
    searchText?: string;
}>;

/** One owner's rows as it can give them now. A failing source keeps its own section with one line and Retry. */
export type StartAsSource =
    | Readonly<{ status: 'loading' }>
    | Readonly<{ status: 'failed'; message: string; retry: () => void }>
    | Readonly<{
        status: 'ready';
        rows: ReadonlyArray<StartAsRow>;
        /** None of yours yet: one inviting line in place of the rows. */
        empty?: Readonly<{ text: string; actionLabel: string; onAction: () => void }>;
    }>;

export type StartAsSection = Readonly<{
    id: string;
    title: string;
    description?: string;
    source: StartAsSource;
}>;

export function startAsChoiceKey(choice: StartAsChoice): string {
    return `${choice.kind}:${choice.id}`;
}
