import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, 'installers');
const bash = readFileSync(resolve(root, 'install.sh'), 'utf8');
const powershell = readFileSync(resolve(root, 'install.ps1'), 'utf8');

const bashFunction = (name) => {
  const body = bash.match(new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?\\n\\}$`, 'm'))?.[0];
  assert.ok(body, `expected ${name} in install.sh`);
  return body;
};
const NO_SERVICES = '{"entries":[]}';
const OTHER_SERVICE = '{"entries":[{"mode":"user","targetMode":"default-following","releaseChannel":"stable"}]}';

// The real question on a real terminal, answered with Enter alone.
function answerWithEnter({ channel, inventory, noninteractive = '' }) {
  const program = [
    'display_channel_label', 'normalize_installer_boolean', 'default_daemon_install_choice',
    'prompt_for_daemon_install_choice', 'resolve_with_daemon_choice', 'background_service_inventory_is_supported',
    'background_service_inventory_json_is_supported', 'background_service_inventory_is_empty', 'trim_installer_text',
    'background_service_inventory_json_is_empty', 'background_service_inventory_has_matching_default_following',
    'background_service_inventory_default_following_channel', 'json_first_boolean_value', 'json_first_string_value',
    'installer_has_controlling_tty', 'installer_can_prompt',
  ].filter((name) => bash.includes(`\n${name}() {\n`)).map(bashFunction);
  const script = `set -euo pipefail
PRODUCT=cli; ACTION=install; WITH_DAEMON=; WITH_DAEMON_EXPLICIT=0
CHANNEL='${channel}'; NONINTERACTIVE='${noninteractive}'
warn() { echo "$1" >&2; }
${program.join('\n')}
echo "choice=$(resolve_with_daemon_choice '${inventory}')"`;
  const result = spawnSync('script', ['-qec', `bash -c "$PROGRAM"`, '/dev/null'], {
    env: { ...process.env, PROGRAM: script, SHELL: '/bin/bash' }, input: '\n', encoding: 'utf8', timeout: 20_000,
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return result.stdout;
}

const linux = { skip: process.platform !== 'linux' && 'needs the Linux script(1)' };

for (const channel of ['stable', 'preview', 'publicdev']) {
  test(`install.sh: Enter sets up the background service on a computer without one (${channel})`, linux, () => {
    const output = answerWithEnter({ channel, inventory: NO_SERVICES });
    assert.match(output, /\[Y\/n\] \(recommended: yes\)/);
    assert.match(output, /choice=1/);
  });
}

// Alpha doesn't read the other channels' services: its own one never replaces them.
test('install.sh: Enter sets up alpha\'s own background service', linux, () => {
  const output = answerWithEnter({ channel: 'alpha', inventory: '' });
  assert.match(output, /\[Y\/n\] \(recommended: yes\)/);
  assert.match(output, /choice=1/);
});

test('install.sh: Enter leaves another channel\'s service alone in preview', linux, () => {
  const output = answerWithEnter({ channel: 'preview', inventory: OTHER_SERVICE });
  assert.match(output, /\[y\/N\] \(recommended: no\)/);
  assert.match(output, /choice=0/);
});

test('install.sh: nothing is set up without a question', linux, () => {
  assert.match(answerWithEnter({ channel: 'alpha', inventory: '', noninteractive: '1' }), /choice=0/);
});

const pwsh = spawnSync('pwsh', ['-v'], { encoding: 'utf8' }).status === 0;
test('install.ps1 recommends the same as install.sh', { skip: !pwsh && 'needs pwsh' }, () => {
  const body = powershell.match(/function Get-DefaultBackgroundServiceChoice \{[\s\S]*?\n\}/)?.[0];
  assert.ok(body);
  const cases = [
    ['stable', '$false', '', '1'], ['preview', '$false', '', '1'], ['publicdev', '$false', '', '1'], ['alpha', '$false', '', '1'],
    ['stable', '$true', '', '1'], ['preview', '$true', '', '0'], ['alpha', '$false', '1', '0'],
  ];
  const result = spawnSync('pwsh', ['-NoProfile', '-Command', `${body}\n${cases.map(([channel, existing, noninteractive]) =>
    `$Channel='${channel}'; $Noninteractive='${noninteractive}'; Get-DefaultBackgroundServiceChoice -HasExistingServices ${existing}`).join('\n')}`],
  { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split(/\s+/), cases.map((entry) => entry[3]));
});
