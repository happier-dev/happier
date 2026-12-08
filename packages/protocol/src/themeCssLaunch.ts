/** URL contract shared by the desktop menu and the app's startup CSS owner. */
export const DISABLE_THEME_CSS_QUERY = 'noCustomCss';

/** Whether a launch URL's query asks to start with both CSS layers off. */
export function isThemeCssRecoveryLaunch(search: string): boolean {
    return new URLSearchParams(search).get(DISABLE_THEME_CSS_QUERY) === '1';
}

/** The same launch URL with CSS recovery on or off; every other part of the URL is kept. */
export function withThemeCssRecovery(href: string, recovering: boolean): string {
    const url = new URL(href);
    if (recovering) url.searchParams.set(DISABLE_THEME_CSS_QUERY, '1');
    else url.searchParams.delete(DISABLE_THEME_CSS_QUERY);
    return url.href;
}
