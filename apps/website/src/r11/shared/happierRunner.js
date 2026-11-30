/* Happier Runner, as its native window draws it (apps/cli/runner-native-shell/web + the core's English strings in
   apps/cli/src/ephemeralRunner/endpointTerminalUi.ts): the "Happier Runner" heading, the phase "Review the exact
   request", fact groups on one sheet each (Home and destination, Agent and AI access, Request), Technical details folded
   away, secrets shown as "(value sealed)", and "Allow this exact request?" with Allow and Decline. Styles: `.ed-runner`
   in public/r11/styles/editorial.css. Consumers: Computer use (Temporary Computer tab) and Machines (#temporary). */
const fact = (k, v, cls = '') =>
  `<div class="ed-runner__row${cls}"><dt>${k}</dt><dd>${v}</dd></div>`;

export const RUNNER_HTML = `<div class="ed-runner" aria-label="Happier Runner on the other person’s computer, asking them to review the exact request">
  <div class="ed-runner__bar"><span class="ed-runner__tls" aria-hidden="true"><i></i><i></i><i></i></span><span>Happier Runner</span></div>
  <div class="ed-runner__main">
    <p class="ed-runner__h">Happier Runner</p>
    <p class="ed-runner__st">Review the exact request</p>
    <p class="ed-runner__k">Home and destination</p>
    <dl>${fact('Requested by', 'Maya Park')}${fact('Home', 'Northstar Studio')}${fact('Working folder', '~/Projects/billing-export')}</dl>
    <p class="ed-runner__k">Agent and AI access</p>
    <dl>${fact('Agent', 'Claude Code')}${fact('Environment variables', 'BILLING_API_KEY (value sealed)')}</dl>
    <p class="ed-runner__k">Request</p>
    <dl>${fact('Prompt', 'The billing export crashes on launch on this laptop. Find out why and fix it.', ' ed-runner__row--prompt')}</dl>
    <p class="ed-runner__more">Technical details</p>
    <p class="ed-runner__q">Allow this exact request?</p>
    <div class="ed-runner__acts"><span class="ed-runner__btn ed-runner__btn--primary">Allow</span><span class="ed-runner__btn">Decline</span></div>
  </div>
</div>`;
