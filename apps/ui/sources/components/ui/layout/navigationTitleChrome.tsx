import * as React from 'react';

/**
 * Whether the surrounding navigation chrome already shows the page title (a native stack header on
 * phones). When it does, a page header shows only its purpose line so the title is never duplicated.
 */
const NavigationTitleChromeContext = React.createContext<boolean>(false);
const NavigationBackChromeShownContext = React.createContext<boolean>(false);
const NavigationPageTopOpenContext = React.createContext<boolean>(false);
type NavigationTitleChromePublisher = Readonly<{
    setTitle?: (title: string | null | undefined) => void;
    /** Page identity can name its tab while phone chrome deliberately names only its kind. */
    setPageTitle?: (title: string | null | undefined) => void;
    /** A details tab consumes its presented detail heading without renaming the enclosing page. */
    setDetailTitle?: (title: string | null | undefined) => void;
    setBack?: (back: React.ReactNode) => void;
    /** Chrome with a place for a page's own buttons takes them here instead of from the navigator's options. */
    setTrailing?: (trailing: React.ReactNode) => void;
    /** The page's Back stands alone in this chrome: its words are the only name there. */
    namesPage?: boolean;
}>;
const NavigationTitleChromePublisherContext = React.createContext<NavigationTitleChromePublisher | null>(null);

export function NavigationTitleChromeProvider(props: Readonly<{
    showsTitle: boolean;
    /** Retained deep links can have title chrome without a history Back. */
    showsBack?: boolean;
    /**
     * On a phone, the route draws no bar, so the page's own title row stands in the page's top trailing corner. Only
     * a route host says so; a dialog, details pane or other surface in the page leaves it out, and its headers don't.
     */
    pageTopOpen?: boolean;
    publisher?: NavigationTitleChromePublisher;
    children: React.ReactNode;
}>) {
    return (
        <NavigationTitleChromeContext.Provider value={props.showsTitle}>
            <NavigationBackChromeShownContext.Provider value={props.showsBack ?? props.showsTitle}>
                <NavigationPageTopOpenContext.Provider value={props.pageTopOpen === true}>
                    <NavigationTitleChromePublisherContext.Provider value={props.publisher ?? null}>
                        {props.children}
                    </NavigationTitleChromePublisherContext.Provider>
                </NavigationPageTopOpenContext.Provider>
            </NavigationBackChromeShownContext.Provider>
        </NavigationTitleChromeContext.Provider>
    );
}

/** Retained destinations publish into their own navigation chrome, never Expo's URL mirror. */
export function useNavigationTitleChromePublisher() {
    return React.useContext(NavigationTitleChromePublisherContext);
}

/** Whether the surrounding navigation chrome already shows the page title (see `NavigationTitleChromeProvider`). */
export function useNavigationTitleChromeShowsTitle(): boolean {
    return React.useContext(NavigationTitleChromeContext);
}

export function useNavigationChromeShowsBack(): boolean {
    return React.useContext(NavigationBackChromeShownContext);
}

/** Whether the page's own title row stands in the page's top trailing corner (see `pageTopOpen`). */
export function useNavigationPageTopOpen(): boolean {
    return React.useContext(NavigationPageTopOpenContext);
}

/** While `taken`, a line above the title stands in that corner: a phone main screen's Home line, a details pane's band. */
export function NavigationPageTopTaken(props: Readonly<{ taken: boolean; children: React.ReactNode }>) {
    const open = useNavigationPageTopOpen() && !props.taken;
    return <NavigationPageTopOpenContext.Provider value={open}>{props.children}</NavigationPageTopOpenContext.Provider>;
}

/**
 * A state that stands in for a page (loading, not found, couldn't open) names the navigation chrome as the page header
 * would: `null` names nothing, a string names it. `pageTitle` names the page's tab, as a page header's title does, when
 * the phone chrome deliberately names only its kind. Each withdraws its title when the state ends.
 */
export function NavigationChromeTitle(props: Readonly<{ title: string | null; pageTitle?: string | null }>): null {
    const publisher = useNavigationTitleChromePublisher();
    const setTitle = publisher?.setTitle;
    const setPageTitle = props.pageTitle === undefined ? undefined : publisher?.setPageTitle;
    React.useEffect(() => { setTitle?.(props.title); }, [props.title, setTitle]);
    React.useEffect(() => () => setTitle?.(undefined), [setTitle]);
    React.useEffect(() => { setPageTitle?.(props.pageTitle); }, [props.pageTitle, setPageTitle]);
    React.useEffect(() => () => setPageTitle?.(undefined), [setPageTitle]);
    return null;
}

/**
 * The navigation chrome leaves the page's name to the page's own large title under it: a phone's top-level
 * collection page, as the Inbox tab (lab `phone-P4`). A mounted plugin page reads it as page chrome
 * (`HappierPageChromeInternal.largeTitle`), and its Collection leads with the name.
 */
const NavigationLargeTitleContext = React.createContext<boolean>(false);

export function NavigationLargeTitleProvider(props: Readonly<{ largeTitle: boolean; children: React.ReactNode }>) {
    return <NavigationLargeTitleContext.Provider value={props.largeTitle}>{props.children}</NavigationLargeTitleContext.Provider>;
}

/** Whether the surrounding navigation leaves the page's name to its large title (see `NavigationLargeTitleProvider`). */
export function useNavigationLeavesLargeTitle(): boolean {
    return React.useContext(NavigationLargeTitleContext);
}
