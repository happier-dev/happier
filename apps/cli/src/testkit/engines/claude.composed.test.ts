import { withClaudeEngine } from './claude';
import { describeEngine } from './engineContract';

describeEngine('Claude', withClaudeEngine);
