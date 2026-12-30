import * as React from 'react';

/** `bar`: the page draws the whole bar itself for now, with its own Back, and the Project's steps aside. */
type ProjectBackLayer = 'page' | 'details' | 'bar';
type ProjectBack = (() => void) | null;
type RegisterProjectPageBack = (back: ProjectBack, layer?: ProjectBackLayer) => void;

export function useProjectPageBackRegistration(): Readonly<{ onBack: ProjectBack; ownBar: boolean; register: RegisterProjectPageBack }> {
    const [page, setPage] = React.useState<ProjectBack>(null);
    const [details, setDetails] = React.useState<ProjectBack>(null);
    const [bar, setBar] = React.useState<ProjectBack>(null);
    const register = React.useCallback<RegisterProjectPageBack>((back, layer = 'page') => {
        const set = layer === 'bar' ? setBar : layer === 'details' ? setDetails : setPage;
        set(() => back);
    }, []);
    return { onBack: bar ?? details ?? page, ownBar: bar !== null, register };
}

const ProjectPageBackContext = React.createContext<RegisterProjectPageBack | null>(null);

/**
 * The Project's phone bar owns Back. While a page inside the Project has pushed a detail of its own,
 * that Back must close the detail instead of leaving the Project, so the page registers its way out here
 * rather than drawing a second arrow beside the bar's.
 */
export const ProjectPageBackProvider = ProjectPageBackContext.Provider;

/** The hosting bar's registration, for a body that is kept outside the Project's own tree (the Browser). */
export function useProjectPageBackHost(): RegisterProjectPageBack | null {
    return React.useContext(ProjectPageBackContext);
}

/**
 * While `active`, hands `back` to the hosting Project bar. Returns whether a bar hosts the page: when it
 * does, the page draws no Back of its own; elsewhere (a Session's panel) it keeps its own.
 */
export function useProjectPageBack(active: boolean, back: () => void, layer?: ProjectBackLayer): boolean {
    const register = React.useContext(ProjectPageBackContext);
    const backRef = React.useRef(back);
    backRef.current = back;
    React.useEffect(() => {
        if (!active || !register) return;
        register(() => backRef.current(), layer);
        return () => register(null, layer);
    }, [active, layer, register]);
    return register !== null;
}
