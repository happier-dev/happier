import marketing from './marketing.js';

/** HTML figures for use cases whose features have no capture yet, by id (UseCaseShot kind 'demo'). Imported only by the
 *  server-rendered use-case page, so the markup never reaches the nav's client bundle. */
const USE_CASE_DEMOS: Record<string, string> = { ...marketing };

export default USE_CASE_DEMOS;
