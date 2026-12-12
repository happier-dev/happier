// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { bindSidebarNavigationScrollHead } from './sidebarNavigationScrollHead';

it('keeps destination rows scrolled when another list claims the column head', () => {
    const position = { current: null as number | null };
    function column() {
        const scroll = document.createElement('div');
        scroll.style.overflowY = 'auto';
        const head = document.createElement('div');
        // Layout is supplied by the browser boundary; the column head is 200px tall.
        head.getBoundingClientRect = () => ({ height: 200 }) as DOMRect;
        scroll.append(head);
        document.body.append(scroll);
        return { scroll, detach: bindSidebarNavigationScrollHead(head, position) };
    }
    const settings = column();
    settings.scroll.scrollTop = 60;
    settings.scroll.dispatchEvent(new Event('scroll'));
    settings.detach();
    settings.scroll.remove();
    const projects = column();
    expect(projects.scroll.scrollTop).toBe(60);
    projects.detach();
    projects.scroll.remove();
});
