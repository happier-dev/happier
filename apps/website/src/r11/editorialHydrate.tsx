/**
 * Client-side hydration for any SSR-rendered `<EditorialFeaturePage />`.
 *
 * Loaded lazily via the `r11-editorial` island so zero feature-page JS is on
 * the critical path, and each page dynamically imports only its OWN data module.
 */
import { useEffect } from 'react';
import { useTheme } from '../islands/themeStore';
import { BARS_SAY } from './editorialRenderer';
import { armStepRail, armWalk } from './engines/step-rail.js';
import { armCopy } from './engines/lab-shim.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyRec = Record<string, any>;

const DATA_LOADERS: Record<string, () => Promise<{ default: AnyRec }>> = {
    actions: () => import('./data/actions.js'),
    agents: () => import('./data/agents.js'),
    'agent-swarms': () => import('./data/agent-swarms.js'),
    'orchestration': () => import('./data/orchestration.js'),
    'agent-communication': () => import('./data/agent-communication.js'),
    notifications: () => import('./data/notifications.js'),
    'app-testing': () => import('./data/app-testing.js'),
    'app-map': () => import('./data/app-map.js'),
    boards: () => import('./data/boards.js'),
    artifacts: () => import('./data/artifacts.js'),
    bots: () => import('./data/bots.js'),
    browser: () => import('./data/browser.js'),
    channels: () => import('./data/channels.js'),
    'cli-sdk': () => import('./data/cli-sdk.js'),
    'computer-use': () => import('./data/computer-use.js'),
    'connect-your-assistant': () => import('./data/connect-your-assistant.js'),
    'data-views': () => import('./data/data-views.js'),
    databases: () => import('./data/databases.js'),
    decisions: () => import('./data/decisions.js'),
    'always-on': () => import('./data/always-on.js'),
    deployments: () => import('./data/deployments.js'),
    design: () => import('./data/design.js'),
    desktop: () => import('./data/desktop.js'),
    discussions: () => import('./data/discussions.js'),
    enterprise: () => import('./data/enterprise.js'),
    extensibility: () => import('./data/extensibility.js'),
    files: () => import('./data/files.js'),
    issues: () => import('./data/issues.js'),
    machines: () => import('./data/machines.js'),
    'managed-sign-in': () => import('./data/managed-sign-in.js'),
    mobile: () => import('./data/mobile.js'),
    monitoring: () => import('./data/monitoring.js'),
    telemetry: () => import('./data/telemetry.js'),
    insights: () => import('./data/insights.js'),
    growth: () => import('./data/growth.js'),
    plugins: () => import('./data/plugins.js'),
    profiles: () => import('./data/profiles.js'),
    providers: () => import('./data/providers.js'),
    'remote-workspaces': () => import('./data/remote-workspaces.js'),
    reviews: () => import('./data/reviews.js'),
    search: () => import('./data/search.js'),
    secrets: () => import('./data/secrets.js'),
    security: () => import('./data/security.js'),
    'self-hosting': () => import('./data/self-hosting.js'),
    servers: () => import('./data/servers.js'),
    sessions: () => import('./data/sessions.js'),
    'software-factory': () => import('./data/software-factory.js'),
    teams: () => import('./data/teams.js'),
    terminal: () => import('./data/terminal.js'),
    usage: () => import('./data/usage.js'),
    voice: () => import('./data/voice.js'),
    'voice-control': () => import('./data/voice-control.js'),
    open: () => import('./data/open.js'),
    why: () => import('./data/why.js'),
    studies: () => import('./data/studies.js'),
    community: () => import('./data/community.js'),
    workflows: () => import('./data/workflows.js'),
    'ci-releases': () => import('./data/ci-releases.js'),
    projects: () => import('./data/projects.js'),
    'little-things': () => import('./data/little-things.js'),
    'office-files': () => import('./data/office-files.js'),
    store: () => import('./data/store.js'),
    'your-home': () => import('./data/your-home.js'),
    'parallel-agents': () => import('./data/parallel-agents.js'),
    'moving-in': () => import('./data/moving-in.js'),
    git: () => import('./data/git.js'),
    simulators: () => import('./data/simulators.js'),
    'built-as-designed': () => import('./data/built-as-designed.js'),
    'ab-testing': () => import('./data/ab-testing.js'),
    'feature-flags': () => import('./data/feature-flags.js'),
    'tell-me-when': () => import('./data/tell-me-when.js'),
    'shared-access': () => import('./data/shared-access.js'),
    goals: () => import('./data/goals.js'),
    tasks: () => import('./data/tasks.js'),
};

function isReduced(): boolean {
    return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

function whileVisible(el: Element, start: () => void, stop: () => void) {
    let inView = false;
    let active = false;
    const sync = () => {
        const shouldRun = inView && !document.hidden;
        if (shouldRun === active) return;
        active = shouldRun;
        if (active) start();
        else stop();
    };
    const io = new IntersectionObserver(
        ([e]) => {
            inView = e.isIntersecting;
            sync();
        },
        { threshold: 0.2 },
    );
    io.observe(el);
    document.addEventListener('visibilitychange', sync);
    return () => {
        io.disconnect();
        document.removeEventListener('visibilitychange', sync);
        if (active) {
            active = false;
            stop();
        }
    };
}

export function armTabs(el: HTMLElement) {
    const tabs = [...el.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    const panels = [...el.querySelectorAll<HTMLElement>('[data-tp]')];
    const rail = el.querySelector<HTMLElement>('[role="tablist"]');
    let cur = 0;
    const go = (i: number, focus = false) => {
        cur = (i + tabs.length) % tabs.length;
        tabs.forEach((t, k) => {
            t.setAttribute('aria-selected', String(k === cur));
            t.tabIndex = k === cur ? 0 : -1;
        });
        panels.forEach((p, k) => {
            p.toggleAttribute('data-on', k === cur);
            (p as HTMLElement & { inert: boolean }).inert = k !== cur;
        });
        if (focus) tabs[cur]?.focus({ preventScroll: true });
        if (rail && rail.scrollWidth > rail.clientWidth && tabs[cur]?.parentElement) {
            rail.scrollTo({ left: tabs[cur].parentElement!.offsetLeft - 20, behavior: isReduced() ? 'auto' : 'smooth' });
        }
    };
    tabs.forEach((t, i) => {
        t.addEventListener('click', () => go(i));
        t.addEventListener('keydown', (e) => {
            const map: Record<string, number> = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 };
            if (e.key in map) {
                e.preventDefault();
                go(map[e.key], true);
            }
        });
    });
}

function armLedger(el: HTMLElement, rowsData: AnyRec[]) {
    const rows = [...el.querySelectorAll<HTMLElement>('.ed-lg__row')];
    const layers = [...el.querySelectorAll<HTMLElement>('[data-lp]')];
    const cap = el.querySelector<HTMLElement>('[data-lp-cap]');
    const narrowQ = window.matchMedia('(max-width: 899px)');
    const open = (i: number) => {
        rows.forEach((r, k) => {
            const on = k === i;
            r.toggleAttribute('data-on', on);
            r.querySelector('button')?.setAttribute('aria-expanded', String(on));
            const body = r.querySelector<HTMLElement & { inert: boolean }>('.ed-lg__body');
            if (body) body.inert = !on;
        });
        if (i < 0 || !rowsData[i]) return;
        layers.forEach((l, k) => l.toggleAttribute('data-on', k === i));
        if (cap) cap.textContent = rowsData[i].cap || '';
    };
    open(0);
    rows.forEach((r, i) => {
        r.querySelector('button')?.addEventListener('click', () => {
            const was = r.hasAttribute('data-on');
            const y = r.getBoundingClientRect().top;
            open(was && narrowQ.matches ? -1 : i);
            if (narrowQ.matches) {
                const d = r.getBoundingClientRect().top - y;
                if (d) window.scrollBy({ top: d, behavior: 'instant' as ScrollBehavior });
            }
        });
    });
}

function armBars(el: HTMLElement, S: AnyRec) {
    const rows = [...el.querySelectorAll<HTMLElement>('.ed-bar')];
    const status = el.querySelector<HTMLElement>('[data-bars-status]');
    const replay = el.querySelector<HTMLButtonElement>('[data-bars-replay]');
    let acc: Array<{ v: number; rate: number }> = [];
    let active = 0;
    let after = -1;
    let timer = 0;
    let seen = false;
    const say = (t: string) => {
        if (status) status.textContent = t;
    };
    const render = () =>
        rows.forEach((r, i) => {
            const a = acc[i];
            if (!a) return;
            r.toggleAttribute('data-active', i === active);
            r.toggleAttribute('data-low', a.v >= 80);
            r.toggleAttribute('data-limit', a.v >= 100);
            const bar = r.querySelector<HTMLElement>('.ed-bar__dots i');
            if (bar) bar.style.setProperty('--v', `${a.v}%`);
            const v = r.querySelector<HTMLElement>('.ed-bar__v');
            if (v) v.textContent = a.v >= 100 ? 'Limit reached' : `${Math.round(a.v)}% used`;
        });
    const reset = () => {
        acc = S.items.map((a: AnyRec) => ({ v: Math.min(100, +a.pct || 0), rate: Math.max(1.5, (100 - (+a.pct || 0)) / 10) }));
        active = Math.max(0, S.items.findIndex((a: AnyRec) => a.state === 'active'));
        after = -1;
        say(BARS_SAY.start(S));
        render();
    };
    const tick = () => {
        if (after >= 0 && ++after > 6) return false;
        const a = acc[active];
        a.v = Math.min(100, a.v + (after >= 0 ? a.rate / 4 : a.rate));
        // A pool moves at `switchAt` (% used) while the account still has quota; without one, at the limit.
        const switchAt = +S.switchAt || 100;
        const n = acc.length;
        const to = a.v >= switchAt && after < 0 ? [...Array(n - 1)].map((_, k) => (active + 1 + k) % n).find((i) => acc[i].v < 70) : undefined;
        if (a.v >= 100 && after < 0 && to === undefined) {
            say(BARS_SAY.full(S.items[active].name));
            render();
            return false;
        }
        if (to !== undefined) {
            a.v = Math.min(a.v, switchAt); // the pool moves at its threshold, so the bar and the caption agree
            say(BARS_SAY.moved(S.items[active].name, S.items[to].name, switchAt < 100 ? 100 - switchAt : 0));
            active = to;
            after = 0;
        }
        render();
        return true;
    };
    const run = () => {
        window.clearInterval(timer);
        timer = window.setInterval(() => {
            if (!tick()) {
                window.clearInterval(timer);
                if (replay) replay.hidden = false;
            }
        }, 420);
    };
    const play = () => {
        reset();
        if (replay) replay.hidden = true;
        if (isReduced()) {
            while (tick()) {
                // run to end
            }
            if (replay) replay.hidden = false;
        } else {
            run();
        }
    };
    reset();
    if (replay) {
        replay.hidden = true;
        replay.addEventListener('click', play);
    }
    return whileVisible(
        el,
        () => {
            if (!seen) {
                seen = true;
                play();
            } else if (replay?.hidden) {
                run();
            }
        },
        () => window.clearInterval(timer),
    );
}

// One state drives the loop: the current stop `at` sets the amber dot, the bright label, the text and the figure, whether
// the walk got there on its own or the reader picked it. Picking a stop takes over from the walk; Approve resumes it.
const LOOP_DWELL = 4200;
function armLoop(el: HTMLElement, S: AnyRec) {
    const st = S.stops;
    const railEl = el.querySelector<HTMLElement>('[data-step-rail]');
    const says = [...el.querySelectorAll<HTMLElement>('[data-ls]')];
    const layers = [...el.querySelectorAll<HTMLElement>('[data-lp]')];
    const status = el.querySelector<HTMLElement>('[data-loop-status]');
    const approve = el.querySelector<HTMLButtonElement>('[data-loop-approve]');
    const gate = el.querySelector<HTMLInputElement>('[data-loop-gate]');
    if (!railEl || !status || !approve || !gate) return () => {};
    const gates = new Set<string>(st.filter((x: AnyRec) => x.gateDefault).map((x: AnyRec) => x.id));
    let at = 0;
    let waiting = false;
    let auto = !isReduced();
    let visible = false;
    let timer = 0;
    const paintGates = () => st.forEach((x: AnyRec, i: number) => rail.gate(i, gates.has(x.id)));
    const say = () => {
        status.innerHTML = `<span>${waiting ? '<b>Waiting for you</b>' : '<b>Current step</b>'} · ${st[at].label}</span>`;
        approve.hidden = !waiting;
    };
    const schedule = () => {
        window.clearTimeout(timer);
        if (auto && visible && !waiting) timer = window.setTimeout(() => go(at === st.length - 1 ? 0 : at + 1), LOOP_DWELL);
    };
    const go = (i: number) => {
        const wrap = i === 0 && at === st.length - 1;
        at = i;
        waiting = gates.has(st[i].id);
        rail.walk(i, { jump: wrap });
        rail.select(i);
        says.forEach((p, k) => p.toggleAttribute('data-on', k === i));
        layers.forEach((l, k) => l.toggleAttribute('data-on', k === i));
        gate.checked = waiting;
        say();
        schedule();
    };
    const rail = armStepRail(railEl, {
        onPick: (i: number) => {
            auto = false;
            go(i);
        },
    });
    approve.addEventListener('click', () => {
        auto = !isReduced();
        waiting = false;
        go(at === st.length - 1 ? 0 : at + 1);
    });
    gate.addEventListener('change', () => {
        if (gate.checked) gates.add(st[at].id);
        else gates.delete(st[at].id);
        paintGates();
        waiting = gate.checked;
        say();
        schedule();
    });
    paintGates();
    go(0);
    const stopVis = whileVisible(
        el,
        () => {
            visible = true;
            schedule();
        },
        () => {
            visible = false;
            window.clearTimeout(timer);
        },
    );
    return () => {
        stopVis();
        window.clearTimeout(timer);
        rail.destroy();
    };
}

export function R11EditorialIsland({ slug }: { slug: string }) {
    const { theme } = useTheme();

    useEffect(() => {
        const main = document.querySelector<HTMLElement>(`[data-r11-feature="${slug}"]`);
        const load = DATA_LOADERS[slug];
        if (!main || !load) return;

        let cancelled = false;
        const cleanups: Array<() => void> = [];

        void Promise.all([
            load(),
            import('./engines/doticon.js'),
            import('./engines/marks-r11.js'),
            import('./engines/plate-art.js'),
            import('./engines/icon-morph.js'),
            import('./engines/support-shim.js'),
        ]).then(async ([dataMod, dotMod, marksMod, plateMod, morphMod, supportMod]) => {
            if (cancelled) return;
            const D = dataMod.default;
            const t = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';

            // Paint static dot icons
            const paintIcons = (curTheme: 'dark' | 'light') => {
                main.querySelectorAll<HTMLCanvasElement>('canvas[data-dot-icon]').forEach((cv) => {
                    const key = cv.dataset.dotIcon;
                    if (!key || !dotMod.DOT_ICONS[key]) return;
                    dotMod.paintDotIcon(cv, dotMod.DOT_ICONS[key], {
                        size: Number(cv.dataset.size || 24),
                        theme: curTheme,
                    });
                });
            };
            paintIcons(t);
            marksMod.paintMarks(main, t);

            armCopy(main);

            // Standard interactive widgets
            main.querySelectorAll<HTMLElement>('[data-tabs]').forEach(armTabs);
            main.querySelectorAll<HTMLElement>('[data-walk]').forEach(armWalk);
            const heroStage = typeof D.hero?.mount === 'function' ? main.querySelector<HTMLElement>('[data-hero-stage]') : null;
            if (heroStage) {
                try {
                    D.hero.mount(heroStage);
                } catch (err) {
                    console.error('editorial: hero stage failed to mount', err);
                }
            }
            D.sections.forEach((s: AnyRec) => {
                const el = s.id ? document.getElementById(s.id) : null;
                if (!el) return;
                if (s.type === 'ledger') {
                    const lg = el.querySelector<HTMLElement>('[data-ledger]');
                    if (lg) armLedger(lg, s.rows);
                }
                if (s.type === 'bars') {
                    const b = el.querySelector<HTMLElement>('[data-bars]');
                    if (b) cleanups.push(armBars(b, s));
                }
                if (s.type === 'loop') {
                    const lp = el.querySelector<HTMLElement>('[data-loop]');
                    if (lp) cleanups.push(armLoop(lp, s));
                }
                if (s.type === 'custom' && typeof s.mount === 'function') {
                    try {
                        s.mount(el);
                    } catch (err) {
                        console.error(`editorial: custom section #${s.id} failed to mount`, err);
                    }
                }
            });

            // Plates + cast-backed widgets (seats, moods, living diagram)
            // The scenes look shows pictures without the dotted art behind them, so there is nothing to paint.
            const plates = D.look === 'scenes' ? [] : [...main.querySelectorAll<HTMLElement>('.ed-plate[data-palette], .ed-cd__stage[data-palette], .ed-frame[data-palette]')];
            const paintNear = () =>
                plates.forEach((h) => {
                    const r = h.getBoundingClientRect();
                    if (r.width && r.bottom > -window.innerHeight && r.top < window.innerHeight * 2.2) {
                        plateMod.paintPlate(h);
                    }
                });
            const io = new IntersectionObserver(
                (es) => {
                    for (const e of es) if (e.isIntersecting) plateMod.paintPlate(e.target as HTMLElement);
                },
                { rootMargin: '120% 0px' },
            );
            const cast = (await plateMod.castReady) as AnyRec;
            if (cancelled) return;
            plates.forEach((h) => io.observe(h));
            cleanups.push(() => io.disconnect());
            paintNear();

            const needsCastFigs =
                main.querySelector('canvas[data-seat]') ||
                main.querySelector('[data-moods]') ||
                D.sections.some((s: AnyRec) => s.type === 'diagram');
            if (needsCastFigs) {
                const [{ paintFig }, { createDiagram }] = await Promise.all([
                    import('./engines/diagram/figs.js'),
                    import('./engines/diagram/diagram.js'),
                ]);
                if (cancelled) return;

                const paintSeats = (curTheme: 'dark' | 'light') => {
                    const small = window.innerWidth <= 720;
                    main.querySelectorAll<HTMLCanvasElement>('canvas[data-seat]').forEach((c) => {
                        const k = c.dataset.seat;
                        const ref = c.dataset.ref || '';
                        if (k === 'empty') cast.paintEmptySeat(c, { size: small ? 52 : 76, theme: curTheme });
                        else paintFig(cast, c, `${k === 'bot' ? 'bot' : 'person'}:${ref}`, { size: k === 'bot' ? (small ? 52 : 76) : small ? 46 : 66, theme: curTheme });
                    });
                };
                paintSeats(t);

                const paintMoods = (curTheme: 'dark' | 'light') => {
                    main.querySelectorAll<HTMLElement>('[data-moods]').forEach((m) => {
                        const cv = m.querySelector<HTMLCanvasElement>('canvas');
                        const on = m.querySelector<HTMLElement>('[aria-pressed="true"]')?.dataset.m || 'quiet';
                        if (cv) paintFig(cast, cv, `bot:${m.dataset.moods}`, { size: window.innerWidth <= 720 ? 128 : 168, mood: on, theme: curTheme });
                    });
                };
                main.querySelectorAll<HTMLElement>('[data-moods]').forEach((m) =>
                    m.addEventListener('click', (e) => {
                        const b = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('button[data-m]');
                        if (!b) return;
                        m.querySelectorAll('button').forEach((o) => o.setAttribute('aria-pressed', String(o === b)));
                        paintMoods(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
                    }),
                );
                paintMoods(t);

                const dg = D.sections.find((s: AnyRec) => s.type === 'diagram');
                const dgEl = main.querySelector<HTMLElement>('.dg--stage');
                if (dg && dgEl) {
                    createDiagram(dgEl, dg.model, { cast, variant: 'stage' });
                }
            }

            // Dusk closing planet stage
            const stageEl = main.querySelector<HTMLElement>('[data-stage]');
            if (stageEl) {
                try {
                    supportMod.mountPlanetStage(stageEl);
                } catch {
                    // optional
                }
            }

            // Number-assembly icon morphs
            morphMod.armR11IconMorphs(main);
        });

        return () => {
            cancelled = true;
            cleanups.forEach((fn) => fn());
        };
    }, [slug]);

    // Repaint dot icons, marks, and plates on theme toggle
    useEffect(() => {
        const main = document.querySelector<HTMLElement>(`[data-r11-feature="${slug}"]`);
        if (!main) return;
        void Promise.all([
            import('./engines/doticon.js'),
            import('./engines/marks-r11.js'),
            import('./engines/plate-art.js'),
        ]).then(([dotMod, marksMod, plateMod]) => {
            main.querySelectorAll<HTMLCanvasElement>('canvas[data-dot-icon]').forEach((cv) => {
                const key = cv.dataset.dotIcon;
                if (!key || !dotMod.DOT_ICONS[key]) return;
                dotMod.paintDotIcon(cv, dotMod.DOT_ICONS[key], { size: Number(cv.dataset.size || 24), theme });
            });
            marksMod.paintMarks(main, theme);
            main.querySelectorAll<HTMLElement>('.ed-plate[data-palette], .ed-cd__stage[data-palette], .ed-frame[data-palette]').forEach((h) => {
                const r = h.getBoundingClientRect();
                if (r.width && r.bottom > -window.innerHeight && r.top < window.innerHeight * 2.2) {
                    plateMod.paintPlate(h);
                }
            });
        });
    }, [slug, theme]);

    return null;
}
