import { usePierreEnclosingScrollRoot } from './pierre/PierreScrollRootVirtualizerProvider.web';
import { usePierreAllowed } from './pierre/usePierreAllowed';

/**
 * A large inline diff in a list that hands over its scroller windows its lines against that one scroller (QB-81),
 * so its caller draws no capped viewport. Only Pierre can window a body against another scroller.
 */
export function useInlineDiffSharesEnclosingScroller(): boolean {
    // Known limitation (Providers ORCH 2026-11-20): with the "happier" renderer setting the diff keeps its capped inner list.
    const enclosing = usePierreEnclosingScrollRoot();
    return usePierreAllowed() && enclosing;
}
