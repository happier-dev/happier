// /contributors: the prerendered page already says everything and links to GitHub's own list. This reads
// contributors.json and, when it holds anyone, swaps that link for the grid, most contributions first.
import { boot, $ } from '../engines/support-shim.js';
import { contributorRowHtml, fetchPublicStat, parseContributors } from '../engines/publicWalls.ts';

const world = boot();
world.ready();

fetchPublicStat('contributors.json', parseContributors).then((wall) => {
  if (!wall) return;
  $('[data-contributors-line]').textContent = `${wall.total.toLocaleString('en-US')} ${wall.total === 1 ? 'person' : 'people'}, sorted by contributions. Each one links to their GitHub profile.`;
  $('[data-contributors]').innerHTML = `<div class="sheet"><div class="wallgrid">${wall.contributors.map(contributorRowHtml).join('')}</div></div>`;
});
