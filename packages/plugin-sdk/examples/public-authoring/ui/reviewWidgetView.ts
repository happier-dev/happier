export const REVIEW_WIDGET_SUMMARY_LINES = 3;

/**
 * The one bounded input this widget accepts. The host stores it with the Board
 * item and passes it back verbatim at every mount; anything else is ignored
 * rather than guessed at.
 */
export function readReviewWidgetView(launchInput: unknown): 'summary' | 'detail' {
    if (launchInput && typeof launchInput === 'object' && !Array.isArray(launchInput)) {
        const view = (launchInput as Readonly<Record<string, unknown>>).view;
        if (view === 'detail') return 'detail';
    }
    return 'summary';
}
