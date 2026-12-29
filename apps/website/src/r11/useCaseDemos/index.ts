import marketing from './marketing.js';
import onboard from './onboard.js';
import stories from './stories.js';
import steps from './steps.js';
import support from './support.js';
import voice from './voice.js';

/** HTML figures for use cases whose features have no capture yet, by id (UseCaseShot kind 'demo'). Imported only by the
 *  server-rendered use-case page, so the markup never reaches the nav's client bundle. */
const USE_CASE_DEMOS: Record<string, string> = { ...marketing, ...onboard, ...stories, ...steps, ...support, ...voice };

export default USE_CASE_DEMOS;
