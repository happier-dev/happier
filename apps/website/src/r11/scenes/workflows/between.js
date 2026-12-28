// Everything a workflow can be made of: what a step can do, what holds steps together, and what every step can have. Words only; the
// signs are the ones the running program uses.
import { sign } from './signs.js';

const KINDS = [
  ['What a step can be', [
    ['agent', 'An agent', 'Any agent and model, in a session or in the background. It gives back text, exact fields, a yes or no, one of your choices, or a score.'],
    ['code', 'Code', 'JavaScript that reads earlier results and returns new ones. It can also call Happier’s Actions and your MCP tools. It has 30 seconds, or the time limit you set.'],
    ['command', 'A command', 'Runs on the machine you chose. Earlier results arrive as JSON, never as part of the command, and its output is kept.'],
    ['action', 'An Action', 'Deploy, create a Task, send a message, read a shared number: any Happier Action, also from a plugin.'],
    ['hook', 'A webhook', 'A step that posts JSON to any service, keeps the response and fails on an error status.'],
    ['you', 'Wait for you', 'Ask a person mid-Run for a yes, a value or one of your named choices, with a reason and links if you want them.'],
    ['flow', 'Run a workflow', 'Another Workflow as one step. It takes inputs and gives back one result.'],
    ['finish', 'Finish', 'End here quietly when there is nothing to do. History keeps the reason.']]],
  ['What holds steps together', [
    ['fork', 'If', 'Reads one exact result, such as “passed is no”, and chooses the way.'],
    ['lanes', 'Side by side', 'Lanes that run at the same time, as many at once as you allow. One can fail while the others go on.'],
    ['again', 'Repeat', 'A number of times, until something is true, until a judge says done, or once for every item in a list.'],
    ['sweep', 'Group and Always', 'Steps that belong together, with a cleanup that runs however they end.']]],
  ['What every step can have', [
    ['live', 'Another try', 'Say how often a step may try again before it counts as failed.'],
    ['shield', 'A plan for failure', 'Stop the Run, go on without the result, or run steps of its own that receive the error.'],
    ['only', 'Only when', 'Run it only if a condition holds. A <a class="ed-inline-link" href="/features/channels">Notify me step</a> can stay quiet unless the agent reported something.'],
    ['hold', 'Pause for review', 'Hold the result until a person has read it. Later steps get the version you approve.']]],
];
export const html = `<div class="bt">${KINDS.map(([title, items]) => `<section><h3>${title}</h3><ul>${items.map(([s, name, text]) => `<li>${sign(s)}<b>${name}</b><p>${text}</p></li>`).join('')}</ul></section>`).join('')}</div>`;
