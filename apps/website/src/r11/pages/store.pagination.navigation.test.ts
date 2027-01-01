// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { HTML } from './html/store';

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
});

it('loads the selected kind or source after an earlier page settles and keeps that list’s own retry', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal('requestIdleCallback', () => 1);
    vi.stubGlobal('cancelIdleCallback', () => {});
    vi.stubGlobal('scrollTo', () => {});
    vi.stubGlobal('scrollY', 0);
    const canvas = {
        clearRect() {}, fillRect() {}, createRadialGradient: () => ({ addColorStop() {} }),
    } as unknown as CanvasRenderingContext2D;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(canvas);
    document.body.innerHTML = `<canvas data-field></canvas><canvas data-sky-canvas></canvas><main class="store">${HTML}</main>`;
    history.replaceState(null, '', '/store');

    const listing = (kind: string, sourceId: string, itemId: string, title: string) => ({
        kind, sourceId, itemId, slug: `item-${kind}-${itemId}`, title,
        publisher: { name: 'Ana' }, category: 'Community', description: title,
    });
    const firstRole = listing('role', 'roles', 'first', 'First Role');
    const chosenRole = listing('role', 'publisher', 'chosen', 'Publisher Role');
    const nextRole = listing('role', 'publisher', 'next', 'Next Publisher Role');
    const firstSkill = listing('skill', 'skills', 'first', 'First Skill');
    const nextSkill = listing('skill', 'skills', 'next', 'Next Skill');
    const page = (item: ReturnType<typeof listing>) => Response.json({ items: [item] });
    const heldResponse = () => {
        let resolve!: (response: Response) => void;
        const promise = new Promise<Response>(settle => { resolve = settle; });
        return { promise, resolve };
    };
    const holdFirstRole = heldResponse();
    const holdMoreRoles = heldResponse();
    let publisherAvailable = false;
    const fetch = vi.fn(async (url: string) => {
        switch (url) {
            case import.meta.env.HAPPIER_COMMUNITY_CATALOG_URL:
                return Response.json({ v: 1, kind: 'happier-catalog', items: [] });
            case '/r11/data/store/index.json':
                return Response.json({
                    kinds: {
                        role: { count: 4, pages: 4, sources: [
                            { id: 'roles', start: 0, count: 2 },
                            { id: 'publisher', start: 2, count: 2 },
                        ] },
                        skill: { count: 2, pages: 2, sources: [{ id: 'skills', start: 0, count: 2 }] },
                    },
                    sources: {
                        roles: { title: 'Roles', kinds: { role: { count: 2 } } },
                        publisher: { title: 'Publisher', kinds: { role: { count: 2 } } },
                        skills: { title: 'Skills', kinds: { skill: { count: 2 } } },
                    },
                    items: [firstRole, firstSkill], total: 6, pageSize: 1, featured: [], jobs: [], discoveryCopy: {},
                });
            case '/r11/data/store/pages/role/1.json': return holdFirstRole.promise;
            case '/r11/data/store/pages/role/2.json': return holdMoreRoles.promise;
            case '/r11/data/store/pages/role/3.json':
                return publisherAvailable ? page(chosenRole) : new Response('', { status: 503 });
            case '/r11/data/store/pages/role/4.json': return page(nextRole);
            case '/r11/data/store/pages/skill/1.json': return page(firstSkill);
            case '/r11/data/store/pages/skill/2.json': return page(nextSkill);
            default: throw new Error(`Unexpected Store request ${url}`);
        }
    });
    vi.stubGlobal('fetch', fetch);

    await import('./store.js');
    const tab = (kind: string) => document.querySelector<HTMLButtonElement>(`[data-kinds] [data-kind="${kind}"]`)!;
    const more = () => document.querySelector<HTMLButtonElement>('[data-more]');
    const titles = () => Array.from(document.querySelectorAll('.row b'), title => title.textContent);
    await vi.waitFor(() => expect(titles()).toContain('First Role'));
    tab('role').click();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith('/r11/data/store/pages/role/1.json'));
    tab('skill').click();
    expect(titles()).toEqual(['First Skill']);
    holdFirstRole.resolve(page(firstRole));
    await vi.waitFor(() => expect(more()?.textContent).toBe('Show more'));
    more()!.click();
    await vi.waitFor(() => expect(titles()).toEqual(['First Skill', 'Next Skill']));

    tab('role').click();
    expect(more()?.textContent).toBe('Show more');
    more()!.click();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith('/r11/data/store/pages/role/2.json'));
    document.querySelector<HTMLButtonElement>('[data-source="publisher"]')!.click();
    holdMoreRoles.resolve(new Response('', { status: 503 }));
    await vi.waitFor(() => expect(more()?.textContent).toBe('Try again'));
    expect(fetch).toHaveBeenCalledWith('/r11/data/store/pages/role/3.json');
    publisherAvailable = true;
    more()!.click();
    await vi.waitFor(() => {
        expect(titles()).toEqual(['Publisher Role']);
        expect(more()?.textContent).toBe('Show more');
    });
    more()!.click();
    await vi.waitFor(() => expect(titles()).toEqual(['Publisher Role', 'Next Publisher Role']));
    expect(more()).toBeNull();
});
