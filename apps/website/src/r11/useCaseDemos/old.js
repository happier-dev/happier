// What /use-cases/old-computers proves a step with where no capture exists: four computers in one list, a test run that came back, a pool, the
// models of the one strong computer, and a Home that lives on the old laptop. The names are Pete's own; nobody in here exists.
import { group, meter, notice, row } from '../engines/aui.js';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const fig = (label, title, sub, body) => `<div class="aui aui--sheet" role="img" aria-label="${esc(label)}"><div class="aui-body" aria-hidden="true"><div class="aui-sheet__h"><b>${title}</b><small>${sub}</small></div>${body}</div></div>`;

const LIST = fig('Machines: Pete’s laptop, the old laptop, the mini PC and the gaming PC, all online.', 'Machines', '4 Machines · all online', group({ rows: [
  row({ g: 'laptop', title: 'Pete’s laptop', sub: '10 cores · 16 GB', meta: '1 working' }), row({ g: 'laptop', title: 'Old laptop', sub: '2 cores · 8 GB', meta: 'No work' }),
  row({ g: 'box', title: 'Mini PC', sub: '4 cores · 16 GB', meta: 'No work' }), row({ g: 'server', title: 'Gaming PC', sub: '12 cores · 32 GB', meta: 'No work' }),
] }));
const RUN = fig('The tests ran on the mini PC and passed: 38 of 38. The result is on Pete’s laptop, which used 4% of its CPU.', 'yarn test', 'Started on Pete’s laptop', `${group({ rows: [row({ g: 'box', title: 'Ran on Mini PC', sub: 'With its own copy of your code', meta: '38 passed' }), row({ g: 'laptop', title: 'Pete’s laptop', right: meter(0.04, 'CPU 4%') })] })}${notice({ tone: 'quiet', title: 'The result is back on your laptop' })}`);
const POOL = fig('A Machine Pool called Under the stairs, set to Least busy: the old laptop has 1 session, the mini PC 2, the gaming PC none, so the next one goes there.', 'Under the stairs', 'Machine Pool · Least busy', `${group({ rows: [row({ g: 'laptop', title: 'Old laptop', meta: '1 session' }), row({ g: 'box', title: 'Mini PC', meta: '2 sessions' }), row({ g: 'server', title: 'Gaming PC', meta: 'Has room' })] })}${notice({ tone: 'quiet', title: 'The next one starts on Gaming PC' })}`);
const MODELS = fig('LM Studio was found on the gaming PC with three models. A session that uses one of them runs on the gaming PC.', 'LM Studio', 'Found on Gaming PC · 3 models', `${group({ rows: [row({ g: 'sparkle', title: 'Qwen3 Coder 30B', sub: 'Can call tools', meta: 'Loaded' }), row({ g: 'sparkle', title: 'Devstral Small', sub: 'Can call tools' }), row({ g: 'sparkle', title: 'Gemma 3 12B', sub: 'Can see pictures' })] })}${notice({ tone: 'quiet', title: 'Runs on Gaming PC', text: 'If it’s asleep, the session stops. It never changes to a paid model by itself.' })}`);
const HOME = fig('Pete’s Home runs on the old laptop, online, with a backup made last night and kept on the mini PC.', 'Pete’s Home', 'Runs on Old laptop', `${group({ rows: [row({ g: 'laptop', title: 'Old laptop', sub: 'No open ports', meta: 'Online' }), row({ g: 'copy', title: 'Backup', sub: 'Kept on Mini PC', meta: 'Last night' }), row({ g: 'phone', title: 'Pete’s phone', meta: 'Connected' })] })}`);

export default { 'old/list': LIST, 'old/run': RUN, 'old/pool': POOL, 'old/models': MODELS, 'old/home': HOME };
