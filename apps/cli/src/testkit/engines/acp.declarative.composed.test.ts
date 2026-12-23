import { withCustomAcpEngine, withDevinEngine } from './acp';
import { describeEngine } from './engineContract';

describeEngine('Devin', withDevinEngine);
describeEngine('Custom ACP', withCustomAcpEngine);
