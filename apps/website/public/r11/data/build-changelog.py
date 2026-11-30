"""Bake data/changelog.json for the changelog lab page from real sources only.

Sources: apps/ui/CHANGELOG.md, apps/docs/content/docs/releases/whats-new.mdx,
GitHub releases (gh release list / view, cached as data/bodies/ + data/gh-releases.json).
Run with --curate to re-apply only the curation below to the existing changelog.json.
"""
import json, re, glob, os, hashlib, sys
from collections import defaultdict

S = os.path.dirname(os.path.abspath(__file__))
REPO = '/home/leeroy.guest/.happier-stack/workspace/0.3'
OUT = os.path.join(S, 'changelog.json')
GH = 'https://github.com/happier-dev/happier/releases/tag/'

COMP = {'cli': 'CLI', 'server': 'Server', 'stack': 'Stack', 'ui-web': 'Web', 'ui-desktop': 'Desktop', 'ui-mobile': 'Mobile'}
TAG_RE = re.compile(r'^(cli|server|stack|ui-web|ui-desktop|ui-mobile)-v(\d+\.\d+\.\d+)(?:-(dev|preview)\.([\d.]+))?$')


# ── Curation: release stories (round 2) ──────────────────────────────────────────
# Release notes ship only for stable releases, so the page tells the stable story. Each curated release gets a
# cover (one big fact, drawn on a Daybreak scene by changelog.js) and the lead gets hand-picked highlights.
# Dev and preview builds appear only in the builds strip, never as timeline entries.
# A cover fact is a plain statement or a count taken from that release's notes, never a figure nobody measured.
CURATED = {
    'v0-2-17': {'cover': {'fact': 'Automatic resume', 'label': 'Claude turns pick up again after a usage limit resets.'},
                'highlights': [
                    {'title': 'Antigravity and CodeBuddy Code', 'md': 'Connect an Antigravity account, or start CodeBuddy Code with read-only mode enforced.'},
                    {'title': 'Hand off without copying', 'md': 'Send a session to another computer using the state already there. Happier checks the destination first.'},
                    {'title': 'Chat and voice', 'md': 'Wrap long code lines, optional haptics, and local voice packs that download in parallel and resume safely.'},
                    {'title': 'For self-hosters', 'md': 'OIDC token exchange, AWS web-identity storage credentials, JSON logs and a stricter proxy-trust setting.'}]},
    'oct-9-update': {'cover': {'fact': '3 fixes', 'label': 'for setup over SSH and everyday reliability'}},
    'v0-2-16': {'cover': {'fact': 'Herdr', 'label': 'a new terminal host on macOS and Linux'}},
    'v0-2-15': {'cover': {'fact': 'Manual entry', 'label': 'keeps custom reminders usable on older installs without the native picker'}},
    'v0-2-14': {'cover': {'fact': '4 Agents', 'label': 'experimental, in refreshed preview and stable builds'}},
    'v0-2-13': {'cover': {'fact': '4', 'label': 'new experimental Agents, from Devin to Factory Droid'}},
    'v0-2-12': {'cover': {'fact': '31', 'label': 'changes, led by recovery across reconnects, provider limits and daemon restarts'}},
    'v0-2-11': {'cover': {'fact': '111', 'label': 'changes since 0.2.1, gathered into one release'}},
    'v0-2-1': {'cover': {'fact': '238', 'label': 'changes listed, the most of any release here'}},
    'v1': {'cover': {'fact': 'Day one', 'label': 'end-to-end encrypted sessions from the very first release'}},
}


def change_count(r):
    # Listed changes only: credits in a "Thank you" section are not changes.
    return sum(1 for s in r['sections'] if not re.match(r'thank', s['title'], re.I) for b in s['items'] if b['t'] == 'li')


def curate(data):
    data['releases'] = [r for r in data['releases'] if r['channel'] == 'stable' or r['kind'] == 'upcoming']
    for r in data['releases']:
        r.update(CURATED.get(r['id'], {}))
        r['count'] = change_count(r)
    return data


if '--curate' in sys.argv:
    # Re-apply curation to the baked JSON without the GitHub caches (gh-releases.json, bodies/).
    json.dump(curate(json.load(open(OUT))), open(OUT, 'w'), ensure_ascii=False, separators=(',', ':'))
    print('curated', OUT)
    sys.exit(0)


def kind_for(title):
    t = title.lower()
    if re.search(r'fix|reliab|bug', t): return 'fixed'
    if re.search(r'compat|operator|thank|downloads and doc|note', t): return 'notes'
    if re.search(r'^new|introduc|adds?\b|more agents|plugin|herdr|pr.s & issues|channels', t): return 'new'
    return 'improved'


def parse_blocks(text):
    """Markdown body -> list of {t: 'p'|'li'|'sub', md}. Keeps release text verbatim."""
    blocks, cur = [], None
    for raw in text.splitlines():
        line = raw.rstrip()
        if not line.strip() or line.strip() == '---':
            cur = None; continue
        m = re.match(r'^(\s*)[-*] (.*)$', line)
        if m:
            cur = {'t': 'li', 'md': m.group(2).strip()}
            if len(m.group(1)) >= 2: cur['sub'] = 1
            blocks.append(cur); continue
        if line.startswith('|'):
            cells = [c.strip() for c in line.strip('|').split('|')]
            if all(re.match(r'^-+$', c) for c in cells if c) : continue
            if cur and cur.get('table'):
                cur = {'t': 'li', 'md': ' · '.join(c for c in cells if c), 'table': 1}
                blocks.append(cur); continue
            cur = {'t': 'li', 'md': '', 'table': 1, 'head': 1}; continue  # header row dropped
        if re.match(r'^<\/?Callout', line.strip()):
            cur = None; continue
        if line.startswith('```'):
            cur = None; continue
        if cur is not None and cur['t'] in ('li', 'p') and raw.startswith(' '):
            cur['md'] += ' ' + line.strip(); continue
        if cur is not None and cur['t'] == 'p':
            cur['md'] += ' ' + line.strip(); continue
        cur = {'t': 'p', 'md': line.strip()}
        blocks.append(cur)
    return [b for b in blocks if b['md']]


def split_sections(body, level='###'):
    pat = re.compile(r'^' + level + r' (.+)$', re.M)
    parts = pat.split(body)
    lead = parts[0].strip()
    secs = []
    for i in range(1, len(parts), 2):
        title = parts[i].strip()
        blocks = parse_blocks(parts[i + 1])
        if blocks: secs.append({'title': title, 'kind': kind_for(title), 'items': blocks})
    return lead, secs


# ── GitHub releases ──────────────────────────────────────────────────────────
rel_list = json.load(open(os.path.join(S, 'gh-releases.json')))
builds = []
for r in rel_list:
    m = TAG_RE.match(r['tagName'])
    if not m: continue
    c, base, ch, n = m.groups()
    builds.append({'c': c, 'v': base + (f'-{ch}.{n}' if ch else ''), 'ch': ch or 'stable', 'at': r['publishedAt']})
builds.sort(key=lambda b: b['at'], reverse=True)

bodies = {}
for f in glob.glob(os.path.join(S, 'bodies', '*.json')):
    j = json.load(open(f)); bodies[os.path.basename(f)[:-5]] = j
groups = defaultdict(list)
for tag, j in bodies.items():
    groups[hashlib.md5(j['body'].encode()).hexdigest()].append(tag)


extra_comps = {'v0-2-11': [('ui-mobile-v0.2.11', 'ui-mobile', '0.2.11')]}


def gh_release(any_tag, rid, version, title, media=None, kind='release'):
    body = bodies[any_tag]['body']
    tags = groups[hashlib.md5(body.encode()).hexdigest()]
    stable = [t for t in tags if TAG_RE.match(t) and not TAG_RE.match(t).group(3)]
    date = min(bodies[t]['publishedAt'] for t in (stable or tags))
    comps = []
    for t in sorted(stable, key=lambda t: (list(COMP).index(TAG_RE.match(t).group(1)), [-int(x) for x in TAG_RE.match(t).group(2).split('.')])):
        c, v = TAG_RE.match(t).groups()[:2]
        if not any(x['c'] == c for x in comps): comps.append({'c': c, 'v': v, 'tag': t})
    for t, c, v in extra_comps.get(rid, []):
        comps.append({'c': c, 'v': v, 'tag': t})
    lead, secs = split_sections(body)
    if not secs:
        secs = [{'title': 'Changes', 'kind': 'improved', 'items': parse_blocks(body)}]
    summary = lead.split('\n\n')[0].replace('\n', ' ') if lead else ''
    previews = sorted({t for t in tags if TAG_RE.match(t) and TAG_RE.match(t).group(3) == 'preview'})
    out = {'id': rid, 'version': version, 'title': title, 'date': date[:10], 'channel': 'stable', 'kind': kind,
           'summary': summary, 'components': comps, 'previews': previews, 'sections': secs,
           'source': {'label': 'GitHub release', 'href': GH + (stable[0] if stable else tags[0])}}
    if media: out['media'] = media
    return out


# ── apps/ui/CHANGELOG.md ─────────────────────────────────────────────────────
cl = open(os.path.join(REPO, 'apps/ui/CHANGELOG.md')).read()
cl = re.sub(r'<!--.*?-->', '', cl, flags=re.S)
chunks = re.split(r'^## (Release .+|Version .+)$', cl, flags=re.M)
cl_rel = {}
for i in range(1, len(chunks), 2):
    cl_rel[chunks[i].strip()] = chunks[i + 1]

# 0.2.1: '## Bug Fixes' + '## New Features and Improvements' with ### subsections
v021 = cl_rel['Version 0.2.1 - 2026-04-05']
fix_part = v021.split('## Bug Fixes')[1].split('## New Features and Improvements')[0]
feat_part = v021.split('## New Features and Improvements')[1]
fixes = [b for b in parse_blocks(fix_part) if b['t'] == 'li']

AREAS = [
    ('Security', r'injection|environment leaks'),
    ('CLI and daemon', r'happier |hstack|bun install|ERR_MODULE|Illegal instruction|daemon|CLI|resume <'),
    ('Agents', r'Claude|Codex|OpenCode|ACP|Kilo|provider|compaction|change_title|/clear'),
    ('Mobile', r'iOS|Android|mobile|Mobile|taps'),
    ('Sessions and sync', r'.'),
]
for f in fixes:
    for name, rx in AREAS:
        if re.search(rx, f['md']): f['area'] = name; break
area_order = [a for a, _ in AREAS]
fixes.sort(key=lambda f: area_order.index(f['area']))

_, feat_secs = split_sections(feat_part)
sections_021 = [{'title': 'Fixed', 'kind': 'fixed', 'grouped': True, 'items': fixes}]
for s in feat_secs:
    s['kind'] = 'new'
    sections_021.append(s)

releases = []

# Up next: 0.3 from published docs (not released)
wn = open(os.path.join(REPO, 'apps/docs/content/docs/releases/whats-new.mdx')).read()
wn = re.sub(r'^---.*?---\s*', '', wn, flags=re.S)
wn = re.sub(r'\[([^\]]+)\]\((?:/|#)[^)]*\)', r'\1', wn)  # docs-relative links -> text
lead, secs = split_sections(wn, '##')
secs = [s for s in secs if s['title'] != 'Related']
releases.append({'id': 'up-next', 'version': '0.3', 'title': 'Almost everything is a plugin', 'date': None,
                 'channel': 'preview', 'kind': 'upcoming', 'summary': lead.split('\n\n')[0].replace('\n', ' '),
                 'components': [], 'previews': [], 'sections': secs,
                 'source': {'label': 'Read the upgrade notes', 'href': 'https://docs.happier.dev/releases/whats-new'}})

releases.append(gh_release('cli-v0.2.17', 'v0-2-17', '0.2.17', 'Claude resumes itself after a usage limit',
                           {'src': 'assets/f-sail-past-limits.webp', 'alt': 'Happier on a phone showing account usage windows with reset times', 'w': 1600, 'h': 1000}))
releases.append(gh_release('cli-v0.2.16', 'oct-9-update', 'Oct 9 update', 'Reliability fixes', kind='patch'))
releases.append(gh_release('cli-v0.2.15', 'v0-2-16', '0.2.16', 'Work in Herdr, follow along in Happier',
                           {'src': 'assets/f-terminal.webp', 'alt': 'A Claude Code terminal session beside the same session in Happier on a phone', 'w': 1600, 'h': 1000}))
releases.append(gh_release('ui-mobile-v0.2.15', 'v0-2-15', '0.2.15', 'Reminders on older mobile installs', kind='patch'))
releases.append(gh_release('cli-v0.2.14', 'v0-2-14', '0.2.14', 'Refreshed builds for four new Agents', kind='patch'))
releases.append(gh_release('cli-v0.2.13', 'v0-2-13', '0.2.13', 'Devin, Antigravity, FX and Factory Droid'))
releases.append(gh_release('cli-v0.2.12', 'v0-2-12', '0.2.12', 'Long-running work that survives interruptions',
                           {'src': 'assets/f-review.webp', 'alt': 'A diff review on desktop and phone with review comments', 'w': 1600, 'h': 1000}))
releases.append(gh_release('cli-v0.2.11', 'v0-2-11', '0.2.11', 'Continue a session with another Agent',
                           {'src': 'assets/f-agent-switching.webp', 'alt': 'Fork this session sheet: native fork, replay fork or a new session with another Agent', 'w': 1600, 'h': 1000}))

dev = cl_rel['Release 2026-08-09.1 - 2026-08-09']
releases.append({'id': 'dev-2026-08-09', 'version': '2026-08-09.1', 'title': 'Workspace-aware session handoff', 'date': '2026-08-09',
                 'channel': 'dev', 'kind': 'release', 'summary': parse_blocks(dev)[0]['md'], 'components': [], 'previews': [],
                 'sections': [{'title': 'Handoff', 'kind': 'new', 'items': [b for b in parse_blocks(dev) if b['t'] == 'li']}],
                 'source': {'label': 'CHANGELOG.md', 'href': 'https://github.com/happier-dev/happier/blob/dev/apps/ui/CHANGELOG.md'}})

releases.append({'id': 'v0-2-1', 'version': '0.2.1', 'title': 'Browse, follow and take over any session', 'date': '2026-04-05', 'channel': 'stable',
                 'kind': 'release', 'summary': "This is a massive release. Here's everything that changed.",
                 'components': [{'c': 'cli', 'v': '0.2.1', 'tag': 'cli-v0.2.1'}, {'c': 'server', 'v': '0.2.1', 'tag': 'server-v0.2.1'},
                                {'c': 'stack', 'v': '0.2.0', 'tag': 'stack-v0.2.0'}, {'c': 'ui-web', 'v': '0.2.0', 'tag': 'ui-web-v0.2.0'},
                                {'c': 'ui-desktop', 'v': '0.2.0', 'tag': 'ui-desktop-v0.2.0'}, {'c': 'ui-mobile', 'v': '0.2.0', 'tag': 'ui-mobile-v0.2.0'}],
                 'previews': [], 'sections': sections_021,
                 'media': {'src': 'assets/f-existing-sessions.webp', 'alt': 'Browsing existing provider sessions on desktop and phone', 'w': 1600, 'h': 1000},
                 'source': {'label': 'CHANGELOG.md', 'href': 'https://github.com/happier-dev/happier/blob/dev/apps/ui/CHANGELOG.md'}})

v1 = cl_rel['Version 1 - 2026-02-15']
v1b = parse_blocks(v1)
releases.append({'id': 'v1', 'version': '1', 'title': 'Happier begins', 'date': '2026-02-15', 'channel': 'stable', 'kind': 'release',
                 'summary': v1b[0]['md'], 'components': [], 'previews': [],
                 'sections': [{'title': 'New', 'kind': 'new', 'items': [b for b in v1b if b['t'] == 'li']}],
                 'media': {'src': 'assets/mobile.webp', 'alt': 'Happier sessions list on a phone', 'w': 1000, 'h': 1600},
                 'source': {'label': 'CHANGELOG.md', 'href': 'https://github.com/happier-dev/happier/blob/dev/apps/ui/CHANGELOG.md'}})

data = curate({'generatedAt': '2026-11-01', 'components': COMP, 'releases': releases, 'builds': builds,
        'sources': ['apps/ui/CHANGELOG.md', 'apps/docs/content/docs/releases/whats-new.mdx', 'github.com/happier-dev/happier/releases']})
os.makedirs(os.path.dirname(OUT), exist_ok=True)
json.dump(data, open(OUT, 'w'), ensure_ascii=False, separators=(',', ':'))
print('releases', len(releases), 'builds', len(builds), 'bytes', os.path.getsize(OUT))
for r in releases: print(r['id'], r['date'], r['channel'], len(r['sections']), r['count'], [c['c'] + ' ' + c['v'] for c in r['components']])
print('fix areas', {a: sum(1 for f in fixes if f['area'] == a) for a in area_order})
