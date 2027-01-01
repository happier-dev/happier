import { isNewSessionModalRoute } from '@/components/sessions/new/navigation/newSessionPresentation';

/**
 * Links that open on one question: a shared Session, a Team invitation, a terminal. On the web the question stands
 * over Home, which stays mounted under the link's own address.
 */
export const LINK_QUESTION_ROUTE_NAMES = ['share/[token]', 'join/[token]', 'terminal/connect'] as const;

const LINK_QUESTION_PATHNAMES = LINK_QUESTION_ROUTE_NAMES.map(name => new RegExp(`^/${name.replace(/\[[^\]]+\]/g, '[^/]+')}/*$`));

type OverlayAddress = Parameters<typeof isNewSessionModalRoute>[0];

export function isLinkQuestionRoute(params: Pick<OverlayAddress, 'pathname' | 'platformOs'>): boolean {
    return params.platformOs === 'web' && LINK_QUESTION_PATHNAMES.some(pattern => pattern.test(params.pathname));
}

/** The addresses that stand over the workspace's page instead of replacing it: New Session and the link questions. */
export function isWorkspacePageOverlayRoute(params: OverlayAddress): boolean {
    return isNewSessionModalRoute(params) || isLinkQuestionRoute(params);
}
