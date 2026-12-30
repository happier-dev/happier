import alone from './alone.js';
import builders from './builders.js';
import everyday from './everyday.js';
import marketing from './marketing.js';
import number from './number.js';
import old from './old.js';
import onboard from './onboard.js';
import stories from './stories.js';
import steps from './steps.js';
import support from './support.js';
import teamwork from './teamwork.js';
import typing from './typing.js';
import minutes from './minutes.js';
import customers from './customers.js';
import visitors from './visitors.js';
import voice from './voice.js';
import terminal from './terminal.js';
import everywhere from './everywhere.js';
import castle from './castle.js';
import aside from './aside.js';
import better from './better.js';

/** HTML figures for use cases whose features have no capture yet, by id (UseCaseShot kind 'demo'). Imported only by the
 *  server-rendered use-case page, so the markup never reaches the nav's client bundle. */
const USE_CASE_DEMOS: Record<string, string> = { ...alone, ...builders, ...everyday, ...marketing, ...number, ...old, ...onboard, ...stories, ...steps, ...support, ...teamwork, ...typing, ...minutes, ...customers, ...visitors, ...voice, ...terminal, ...everywhere, ...castle, ...aside, ...better };

export default USE_CASE_DEMOS;
