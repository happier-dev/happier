// Every question's picture, by the id of its section.
import { scene as howLong } from './angler.js';
import { scene as rules } from './button.js';
import { scene as talk } from './cat.js';
import { scene as atOnce } from './dogs.js';
import { scene as agentsMd } from './door.js';
import { scene as takeOver } from './fed.js';
import { scene as review } from './hedge.js';
import { scene as handOut } from './hello.js';
import { scene as tricked } from './keyring.js';
import { scene as howMany } from './many.js';
import { scene as nod } from './nod.js';
import { scene as yes } from './parcels.js';
import { scene as faster } from './queue.js';
import { scene as skills } from './remote.js';
import { scene as cost } from './scarecrow.js';
import { scene as ask } from './sofa.js';
import { scene as split } from './split.js';
import { scene as atTheStart } from './taxi.js';
import { scene as attempts } from './umbrella.js';

export const WAYS = {
  split, 'how-many': howMany, 'hand-out': handOut, talk, cost, review, nod, attempts, faster, ask, yes, 'at-once': atOnce, 'take-over': takeOver, rules, skills, 'agents-md': agentsMd,
  'at-the-start': atTheStart, tricked, 'how-long': howLong,
};
