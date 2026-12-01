import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseChangelogSections, stripChangelogComments } from '../../../scripts/pipeline/release/release-notes/changelog-sections.mjs';
import { writeChangedFileSync } from './writeChangedFile.mjs';

const outputDir = fileURLToPath(new URL('../public/r11/data/', import.meta.url));
const editorialUrl = new URL('../changelog/editorial.source.json', import.meta.url);
const changelogUrl = new URL('../../ui/CHANGELOG.md', import.meta.url);
const repoUrl = 'https://github.com/happier-dev/happier';
const apiUrl = 'https://api.github.com';
const components = { 'ui-desktop': 'Desktop', 'ui-web': 'Web', 'ui-mobile': 'Mobile', server: 'Server', cli: 'CLI', stack: 'Stack' };
const componentOrder = Object.keys(components);
const versionedTag = new RegExp(`^(${componentOrder.join('|')})-v(\\d+\\.\\d+\\.\\d+(?:-(alpha|preview|dev)\\.\\d+)?)$`);
const buildStub = /^(?:.*\b(?:stable|alpha) build v\d+\.\d+\.\d+(?:-alpha\.\d+)?\.|\*\*Full Changelog\*\*: https:\/\/github\.com\/happier-dev\/happier\/compare\/\S+)$/;
const newestFirst = (a, b) => b.at.localeCompare(a.at) || a.tag.localeCompare(b.tag);

async function readReleases() {
  const releases = [];
  let url = `${apiUrl}/repos/happier-dev/happier/releases?per_page=100`;
  while (url) {
    // The GitHub API also returns numeric repository paths in its Link header.
    if (new URL(url).origin !== apiUrl) throw new Error('Invalid GitHub releases pagination origin');
    const response = await fetch(url, {
      method: 'GET',
      redirect: 'error',
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(process.env.GH_TOKEN ? { Authorization: `Bearer ${process.env.GH_TOKEN}` } : {}),
      },
    });
    if (!response.ok) throw new Error(`GitHub releases request failed (HTTP ${response.status})`);
    const page = await response.json();
    if (!Array.isArray(page)) throw new Error('Expected a list of GitHub releases');
    for (const release of page) {
      const match = versionedTag.exec(release.tag_name);
      if (release.draft !== false || !match || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(release.published_at)) continue;
      const [, c, v, suffix] = match;
      const ch = suffix || 'stable';
      if (release.prerelease !== (ch !== 'stable')) continue;
      releases.push({
        c, v, ch, tag: release.tag_name, at: release.published_at,
        sha: /^[a-f0-9]{40}$/.test(release.target_commitish) ? release.target_commitish : '',
        notes: stripChangelogComments(release.body ?? '').replace(/\r\n?/g, '\n').trim(),
      });
    }
    url = response.headers.get('link')?.match(/<([^>]+)>;\s*rel="next"/)?.[1];
  }
  return releases.sort(newestFirst);
}

function releaseText(markdown) {
  const sections = [];
  let section = { title: 'Changes', items: [] };
  let summary = '';
  for (const line of markdown.split('\n')) {
    if (!line.trim()) continue;
    const heading = /^#{1,6}\s+(.+)$/.exec(line);
    if (heading) {
      if (section.items.length) sections.push(section);
      section = { title: heading[1], items: [] };
      continue;
    }
    const bullet = /^\s*[-*+]\s+(.+)$/.exec(line);
    if (!summary && !sections.length && !section.items.length && section.title === 'Changes' && !bullet) {
      summary = line;
    } else {
      section.items.push({ t: bullet ? 'li' : 'p', md: bullet?.[1] ?? line.trim() });
    }
  }
  if (section.items.length) sections.push(section);
  return { summary, sections, count: sections.reduce((total, { items }) => total + items.length, 0) };
}

function groupKey(build) {
  const { ch, notes, sha, v } = build;
  // Approved public notes are projected verbatim across independently versioned
  // components. A published Alpha may carry only build metadata and a source SHA.
  if (ch === 'alpha' && sha) return `alpha:source:${sha}`;
  if (notes && !buildStub.test(notes)) return `${ch}:notes:${notes}`;
  return sha ? `${ch}:source:${sha}` : `${ch}:version:${v}`;
}

function projectReleases(builds, editorial, legacy) {
  const groups = Map.groupBy(builds.filter(({ ch }) => ch === 'stable' || ch === 'alpha'), groupKey);
  const releases = [];
  const usedIds = new Set();
  for (const group of groups.values()) {
    const byComponent = Map.groupBy(group, ({ c }) => c);
    const shipped = componentOrder.flatMap(c => byComponent.get(c)?.[0] ?? []);
    const primary = shipped[0];
    const copy = group.map(({ tag }) => editorial.releases[tag]).find(Boolean) ?? {};
    const archived = copy.legacy && legacy.get(copy.legacy);
    const notes = archived?.markdown ?? shipped.find(b => b.notes && !buildStub.test(b.notes))?.notes ?? '';
    const version = copy.version ?? primary.v;
    const versionId = `v${version.replaceAll('.', '-')}`;
    const id = copy.id ?? (usedIds.has(versionId) ? `${primary.tag.replaceAll('.', '-')}` : versionId);
    usedIds.add(id);
    const { legacy: _legacy, ...presentation } = copy;
    releases.push({
      ...presentation,
      id,
      version,
      title: copy.title ?? `Happier ${version}`,
      channel: primary.ch,
      kind: copy.kind ?? 'release',
      date: group[0].at.slice(0, 10),
      components: shipped.map(({ c, v, tag }) => ({ c, v, tag })),
      source: { label: 'GitHub release', href: `${repoUrl}/releases/tag/${primary.tag}` },
      ...releaseText(notes),
    });
  }
  return releases;
}

export async function exportChangelog({ output = outputDir } = {}) {
  const [builds, editorial, changelog] = await Promise.all([
    readReleases(),
    readFile(editorialUrl, 'utf8').then(JSON.parse),
    readFile(changelogUrl, 'utf8'),
  ]);
  const legacy = new Map(parseChangelogSections(stripChangelogComments(changelog))
    .filter(({ kind }) => kind === 'Version').map(entry => [entry.id, entry]));
  const releases = projectReleases(builds, editorial, legacy);
  const latest = {};
  for (const channel of ['stable', 'alpha']) {
    const release = releases.find(r => r.channel === channel);
    if (release) {
      const { id, version, date, title } = release;
      latest[channel] = { id, version, date, title, channel };
    }
  }
  if (!latest.stable) throw new Error('GitHub returned no published stable Happier releases');
  if (!latest.alpha) releases.unshift(editorial.upcoming);
  const first = legacy.get('1');
  releases.push({
    ...editorial.first,
    date: first.date,
    components: [],
    channel: 'stable',
    kind: 'release',
    ...releaseText(first.markdown),
  });

  const data = {
    components, latest, releases,
    builds: builds.map(({ c, v, ch, at }) => ({ c, v, ch, at })),
  };
  writeChangedFileSync(join(output, 'changelog.json'), JSON.stringify(data) + '\n');
  writeChangedFileSync(join(output, 'changelog-latest.json'), JSON.stringify(latest) + '\n');
  return data;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { latest, builds, releases } = await exportChangelog();
  console.log(`Changelog exported ${releases.length} entries and ${builds.length} builds. Stable: ${latest.stable.version} · ${latest.stable.date}`);
}
