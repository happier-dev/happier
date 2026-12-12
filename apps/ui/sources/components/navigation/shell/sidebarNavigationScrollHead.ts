/** Keep the shared destination rows at the same offset when a different column claims them. */
export function bindSidebarNavigationScrollHead(
    head: HTMLElement,
    position: { current: number | null },
): () => void {
    let scroll = head.parentElement;
    while (scroll && !/^(auto|scroll)$/.test(getComputedStyle(scroll).overflowY)) scroll = scroll.parentElement;
    if (!scroll) return () => {};
    const scroller = scroll;
    const height = head.getBoundingClientRect().height;
    if (position.current !== null) {
        // Once the destinations are fully out of view, retain the list's own deeper position too.
        scroller.scrollTop = position.current < height ? position.current : Math.max(height, scroller.scrollTop);
    }
    const remember = () => { position.current = Math.min(height, scroller.scrollTop); };
    remember();
    scroller.addEventListener('scroll', remember, { passive: true });
    return () => { scroller.removeEventListener('scroll', remember); };
}
