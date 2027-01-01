import { expect, it } from 'vitest';

import { renderSystemdServiceUnit } from './systemd.js';

it('escapes literal dollars in ExecStart arguments after the executable', () => {
  const unit = renderSystemdServiceUnit({
    description: 'Happier Test',
    execStart: ['/opt/$$bin/node', '/opt/app/$dir/index.js', '$LITERAL_DOLLAR', '${VAR}', '100%'],
  });

  expect(unit.split('\n').find((line) => line.startsWith('ExecStart='))).toBe(
    'ExecStart="/opt/$$bin/node" "/opt/app/$$dir/index.js" "$$LITERAL_DOLLAR" "$${VAR}" 100%%',
  );
});
