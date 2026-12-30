// The words, sorted. The same sofa again, one part of it for each word: the drawing is the repository, a second sofa is a worktree, two who talk are a
// session, the garage they stand in is the computer. The project is all of it.
import { wheel } from './garage-art.js';

const sofa = (c, d, x = 0, y = 0, k = 1) => `<g transform="translate(${x} ${y}) scale(${k})"><path d="M-34 6v-22q0-9 9-9h50q9 0 9 9V6z" fill="${c}"/><rect x="-43" y="-14" width="15" height="24" rx="7" fill="${d}"/><rect x="28" y="-14" width="15" height="24" rx="7" fill="${d}"/><path d="M-30 8h60" stroke="#5b4634" stroke-width="5"/>${wheel(-25, 16, 11)}${wheel(25, 16, 11)}</g>`;
const PIC = {
  project: `<path d="M-62 34V-22L0-46l62 24v56z" fill="#c9bca9"/><path d="M-68-20L0-47l68 27" fill="none" stroke="#7b5230" stroke-width="7" stroke-linecap="round"/><path d="M-50 34V-12H50v46z" fill="#3a343d"/>${sofa('#d95450', '#b93a38', -8, 14, 0.72)}<rect x="24" y="-4" width="18" height="13" fill="#2f66a8"/><circle cx="34" cy="24" r="8" fill="#58d68d"/>`,
  repository: '<rect x="-46" y="-34" width="92" height="66" rx="3" fill="#2f66a8"/><path d="M-26 10v-16q0-7 7-7h38q7 0 7 7v16zM-32 10H32" fill="none" stroke="#fff" stroke-width="3" stroke-linejoin="round"/><circle cx="-16" cy="17" r="6" fill="none" stroke="#fff" stroke-width="3"/><circle cx="16" cy="17" r="6" fill="none" stroke="#fff" stroke-width="3"/>',
  worktree: `${sofa('#d95450', '#b93a38', -30, 2, 0.74)}${sofa('#4f8fd0', '#2f66a8', 34, 6, 0.74)}`,
  session: '<path d="M-52-32h56q10 0 10 10v14q0 10-10 10h-34l-14 12V2h-8q-10 0-10-10v-14q0-10 10-10z" fill="#e5794e"/><path d="M52-6H8q-10 0-10 10v14q0 10 10 10h28l12 11V28h4q10 0 10-10V4q0-10-10-10z" fill="#e9e4d8"/><path d="M-44-20h36M-44-10h22" stroke="#fff" stroke-width="4" stroke-linecap="round"/><path d="M8 7h38M8 17h24" stroke="#6b655d" stroke-width="4" stroke-linecap="round"/>',
  machine: '<path d="M-46-32h92q6 0 6 6v46h-104v-46q0-6 6-6z" fill="#3a3f47"/><rect x="-44" y="-24" width="88" height="38" rx="2" fill="#a9dcf2"/><path d="M-62 20H62l-6 12h-112z" fill="#c9ced4"/>',
  workspace: '<path d="M-48-24h30l9 10h57v44h-96z" fill="#e9b949"/><path d="M-48-6h96v36h-96z" fill="#f2cc6b"/>',
};
const ROWS = [
  ['project', 'Project', 'Everything about one piece of work, and all of the words below.', 'One. You open it, and the rest is in it.'],
  ['repository', 'Repository', 'The code and its history, for example on GitHub.', 'One, or none.'],
  ['worktree', 'Worktree', 'A second folder with the same code and a branch of its own.', 'As many as you like. <a href="#worktrees">See worktrees</a>'],
  ['session', 'Session', 'One conversation with an agent, and the work it does.', 'All of them. None has to run. <a href="/features/sessions">See Sessions</a>'],
  ['machine', 'Machine', 'A computer the code lies on: yours, a server, one in the cloud.', 'One or more. All may be off. <a href="/features/machines">See Machines</a>'],
  ['workspace', 'Workspace', 'One folder on one computer. Some cloud services call the whole computer that.', 'One for every place the code lies.'],
];
export const html = `<div class="wd" role="table" aria-label="Project, repository, worktree, session, machine and workspace"><div class="wd__r wd__r--h" role="row"><span role="columnheader">Word</span><span role="columnheader">What it is</span><span role="columnheader">In one project</span></div>${ROWS.map(([id, name, what, many]) => `<div class="wd__r" role="row"${id === 'project' ? ' data-all' : ''}><b role="rowheader"><svg viewBox="-70 -52 140 92" aria-hidden="true">${PIC[id]}</svg>${name}</b><span role="cell">${what}</span><span role="cell">${many}</span></div>`).join('')}</div>`;
export const mount = () => {};
