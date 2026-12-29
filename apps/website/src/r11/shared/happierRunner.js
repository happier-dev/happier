/* Happier Runner, as its native window draws it (apps/cli/runner-native-shell/web + the core's English strings in
   apps/cli/src/ephemeralRunner/endpointTerminalUi.ts): the "Happier Runner" heading, the phase "Review the exact
   request", fact groups on one sheet each (Home and destination, Agent and AI access, Request), Technical details folded
   away, secrets shown as "(value sealed)", and "Allow this exact request?" with Allow and Decline. Styles: `.ed-runner`
   in public/r11/styles/editorial.css. Consumers: Computer use (Temporary Computer tab), Machines (#temporary) and the IT support use case
   (useCaseDemos/support.js). */
const fact = (k, v, cls = '') =>
  `<div class="ed-runner__row${cls}"><dt>${k}</dt><dd>${v}</dd></div>`;

/** The review one person reads before anything runs. `ask` is who asks for what; every value in it is invented. */
export const runnerReview = ({ who, home, folder, agent, secret, prompt }) => `<div class="ed-runner" aria-label="Happier Runner on the other person’s computer, asking them to review the exact request">
  <div class="ed-runner__bar"><span class="ed-runner__tls" aria-hidden="true"><i></i><i></i><i></i></span><span>Happier Runner</span></div>
  <div class="ed-runner__main">
    <p class="ed-runner__h">Happier Runner</p>
    <p class="ed-runner__st">Review the exact request</p>
    <p class="ed-runner__k">Home and destination</p>
    <dl>${fact('Requested by', who)}${fact('Home', home)}${fact('Working folder', folder)}</dl>
    <p class="ed-runner__k">Agent and AI access</p>
    <dl>${fact('Agent', agent)}${fact('Environment variables', `${secret} (value sealed)`)}</dl>
    <p class="ed-runner__k">Request</p>
    <dl>${fact('Prompt', prompt, ' ed-runner__row--prompt')}</dl>
    <p class="ed-runner__more">Technical details</p>
    <p class="ed-runner__q">Allow this exact request?</p>
    <div class="ed-runner__acts"><span class="ed-runner__btn ed-runner__btn--primary">Allow</span><span class="ed-runner__btn">Decline</span></div>
  </div>
</div>`;

export const RUNNER_HTML = runnerReview({ who: 'Maya Park', home: 'Northstar Studio', folder: '~/Projects/billing-export', agent: 'Claude Code', secret: 'BILLING_API_KEY', prompt: 'The billing export crashes on launch on this laptop. Find out why and fix it.' });

/** The same window while the Agent works, as it asks before it stops ('close.runningTitle' and 'close.consequence' in endpointTerminalUi.ts). */
export const RUNNER_STOP_HTML = `<div class="ed-runner" aria-label="Happier Runner on the other person’s computer, saying what Stop Session does">
  <div class="ed-runner__bar"><span class="ed-runner__tls" aria-hidden="true"><i></i><i></i><i></i></span><span>Happier Runner</span></div>
  <div class="ed-runner__main">
    <p class="ed-runner__h">Happier Runner</p>
    <p class="ed-runner__st">The Agent is still running</p>
    <p class="ed-runner__s">Stopping ends the Session on this computer and revokes this Runner’s access. Keeping Happier Runner open leaves the Agent working and Stop Session available.</p>
    <div class="ed-runner__acts"><span class="ed-runner__btn">Keep open</span><span class="ed-runner__btn">Stop Session</span></div>
  </div>
</div>`;
