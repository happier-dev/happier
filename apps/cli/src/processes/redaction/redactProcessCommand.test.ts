import { describe, expect, it } from 'vitest';
import { redactProcessCommand } from './redactProcessCommand';
import { createHappierLinuxScopeName } from '@/daemon/platform/linux/systemdUserResourceGovernor';
import { createWindowsJobCustodyName } from '@/subprocess/supervision/processCustody';

describe('programs with their own option for a secret', () => {
    it.each([
        ['mysql -pabc123 shop', 'mysql -p[REDACTED] shop'],
        ['mysql --password1=abc123 shop', 'mysql --password1=[REDACTED] shop'],
        ['/usr/bin/mysqldump -h db -pabc123 shop', '/usr/bin/mysqldump -h db -p[REDACTED] shop'],
        ['docker exec -i mysql mariadb -pabc123 shop', 'docker exec -i mysql mariadb -p[REDACTED] shop'],
        ['mongosh -u app -p abc123', 'mongosh -u app -p [REDACTED]'],
        ['redis-cli -a abc123 ping', 'redis-cli -a [REDACTED] ping'],
        ['redis-cli --pass abc123 ping', 'redis-cli --pass [REDACTED] ping'],
        ['docker run redis:7 redis-server --requirepass abc123', 'docker run redis:7 redis-server --requirepass [REDACTED]'],
        ['sqlcmd -S db -U sa -P abc123', 'sqlcmd -S db -U sa -P [REDACTED]'],
        ['sshpass -p abc123 ssh -p 2222 host', 'sshpass -p [REDACTED] ssh -p 2222 host'],
        ['sshpass -P word: -pabc123 ssh host', 'sshpass -P word: -p[REDACTED] ssh host'],
        ['docker login -u me -p abc123 registry.test', 'docker login -u me -p [REDACTED] registry.test'],
        ['podman login -pabc123', 'podman login -p[REDACTED]'],
        ['zip -rP abc123 a.zip dir', 'zip -rP [REDACTED] a.zip dir'],
        ['unzip -P abc123 a.zip', 'unzip -P [REDACTED] a.zip'],
        ['gpg --batch --passphrase abc123 -d f', 'gpg --batch --passphrase [REDACTED] -d f'],
        ['openssl enc -k abc123 -in f', 'openssl enc -k [REDACTED] -in f'],
        ['openssl rsa -passin pass:abc123 -in f', 'openssl rsa -passin [REDACTED] -in f'],
        ['mysql -NBpabc123 shop', 'mysql -NBp[REDACTED] shop'],
        ['mysql -Bspabc123 shop', 'mysql -Bsp[REDACTED] shop'],
        ['mysqldump -Cepabc123 shop', 'mysqldump -Cep[REDACTED] shop'],
        ['mongodump -vpabc123', 'mongodump -vp[REDACTED]'],
        ['sshpass -vpabc123 ssh -p 2222 host', 'sshpass -vp[REDACTED] ssh -p 2222 host'],
        ['podman login -vp abc123 registry.test', 'podman login -vp [REDACTED] registry.test'],
        // The name of a known program can be an ordinary argument of another one.
        ['curl https://x.test/api/mysql -u me:abc123', 'curl https://x.test/api/mysql -u [REDACTED]'],
        ['curl -o zip -u me:abc123 https://x.test', 'curl -o zip -u [REDACTED] https://x.test'],
        ['curl https://x.test/mongo -p -u me:abc123', 'curl https://x.test/mongo -p [REDACTED] [REDACTED]'],
        ['docker login https://x.test/docker -p abc123', 'docker login https://x.test/docker -p [REDACTED]'],
        ['docker login --username docker -p abc123', 'docker login --username docker -p [REDACTED]'],
        ['curl -u me:abc123 https://x.test', 'curl -u [REDACTED] https://x.test'],
        ['curl -sSume:abc123 https://x.test', 'curl -sSu[REDACTED] https://x.test'],
        ['curl --proxy-user=me:abc123 https://x.test', 'curl --proxy-user=[REDACTED] https://x.test'],
        ['curl -b session=abc123 https://x.test', 'curl -b [REDACTED] https://x.test'],
        [String.raw`C:\tools\curl.exe -u me:abc123 https://x.test`, String.raw`C:\tools\curl.exe -u [REDACTED] https://x.test`],
    ])('hides the secret of %s as arguments, as text and inside a shell command', (command, shown) => {
        expect(redactProcessCommand(command.split(' '))).toBe(shown);
        expect(redactProcessCommand(command)).toBe(shown);
        expect(redactProcessCommand(['bash', '-lc', command])).toBe(`bash -lc ${JSON.stringify(shown)}`);
        expect(redactProcessCommand(`bash -lc '${command}'`)).toBe(`bash -lc '${shown}'`);
        expect(redactProcessCommand(`bash -lc "cd app && ${command} && echo done"`)).toBe(`bash -lc "cd app && ${shown} && echo done"`);
    });
    it.each([
        ['mysql.exe -pabc&abc123 shop', 'mysql.exe -p[REDACTED] shop'],
        ['mysql.exe -p&abc123 shop', 'mysql.exe -p[REDACTED] shop'],
        ['redis-cli.exe -a (abc123 ping', 'redis-cli.exe -a [REDACTED] ping'],
        ['curl.exe -u me:a(b;abc123 https://x.test', 'curl.exe -u [REDACTED] https://x.test'],
        ['curl.exe --user=me:a|b)abc123 https://x.test', 'curl.exe --user=[REDACTED] https://x.test'],
        ['curl.exe -u me:a;b -U me:abc123 https://x.test', 'curl.exe -u [REDACTED] -U [REDACTED] https://x.test'],
        ['curl.exe https://x.test/?a=1&b=(2) -u me:abc123', 'curl.exe https://x.test/?a=1&b=(2) -u [REDACTED]'],
    ])('reads &, ;, | and brackets as ordinary characters in the raw Windows text %s', (command, shown) => {
        expect(redactProcessCommand(command)).toBe(shown);
    });
    it.each([
        ['mysql -pabc123&&curl -u me:abc123 h', 'mysql -p[REDACTED] -u [REDACTED] h'],
        ['redis-cli -a abc123|docker login -p abc123', 'redis-cli -a [REDACTED] login -p [REDACTED]'],
    ])('hides the secret of a program that follows another secret without a space: %s', (command, shown) => {
        expect(redactProcessCommand(command)).toBe(shown);
        expect(redactProcessCommand(['bash', '-lc', command])).toBe(`bash -lc "${shown}"`);
    });
    it.each(['Authorization: Basic abc123', 'X-Api-Key: abc123', 'PRIVATE-TOKEN: abc123', 'Cookie: id=abc123'])('hides the value of the curl header %s and keeps its name', header => {
        const shown = `${header.slice(0, header.indexOf(':'))}: [REDACTED]`;
        expect(redactProcessCommand(['curl', '-H', header, 'https://x.test'])).toBe(`curl -H "${shown}" https://x.test`);
        expect(redactProcessCommand(['curl', '-sSH', header, 'https://x.test'])).toBe(`curl -sSH "${shown}" https://x.test`);
        expect(redactProcessCommand(`bash -lc 'curl -H "${header}" https://x.test'`)).toBe(`bash -lc 'curl -H "${shown}" https://x.test'`);
    });
    it('hides a quoted secret with spaces, also in quotes inside quotes', () => {
        expect(redactProcessCommand(`mysql -p'abc 123' shop`)).toBe('mysql -p[REDACTED] shop');
        expect(redactProcessCommand(`redis-cli -a "abc 123" ping`)).toBe('redis-cli -a [REDACTED] ping');
        expect(redactProcessCommand(String.raw`bash -lc "redis-cli -a \"abc 123\" ping"`)).toBe('bash -lc "redis-cli -a [REDACTED] ping"');
        expect(redactProcessCommand(String.raw`bash -lc 'redis-cli -a '\''abc 123'\'' ping'`)).toBe(`bash -lc 'redis-cli -a [REDACTED] ping'`);
    });
    it.each([
        'docker run -p 8080:80 nginx',
        'next dev -p 3000', 'vite --port 3000', 'psql -h db -p 5432 shop', 'redis-cli -h db -p 6379 ping', 'mysql -u root -p shop',
        'mysql -h db -P 3306 shop', 'ssh -p 2222 host', 'sshpass -e ssh -p 2222 host',
        'curl -sSL -XPUT -o out https://x.test', 'openssl req -key k.pem -out o', 'unzip a.zip -d dir', 'node server.js -u x -a y -P z',
    ])('keeps %s readable as arguments, as text and inside a shell command', command => {
        expect(redactProcessCommand(command.split(' '))).toBe(command);
        expect(redactProcessCommand(command)).toBe(command);
        expect(redactProcessCommand(['bash', '-lc', command])).toBe(`bash -lc "${command}"`);
        expect(redactProcessCommand(`bash -lc "${command}"`)).toBe(`bash -lc "${command}"`);
    });
    it('ends a program at the end of its command and keeps ordinary headers', () => {
        for (const command of ['curl https://x.test | node a.js -u me', 'mysql shop; ssh -p22 host', 'curl -H "Content-Type: application/json" https://x.test']) {
            expect(redactProcessCommand(command)).toBe(command);
            expect(redactProcessCommand(['bash', '-lc', command])).toBe(`bash -lc ${JSON.stringify(command)}`);
        }
        expect(redactProcessCommand('curl https://x.test 2>&1 -u me:abc123')).toBe('curl https://x.test 2>&1 -u [REDACTED]');
    });
});

describe('secrets in raw Windows text, addresses, assignments and whole shell commands', () => {
    it.each([
        [String.raw`curl.exe --output-dir C:\tmp\ -u me:abc123 h`, String.raw`curl.exe --output-dir C:\tmp\ -u [REDACTED] h`],
        [String.raw`docker.exe --config C:\d\ login -p abc123 h`, String.raw`docker.exe --config C:\d\ login -p [REDACTED] h`],
        [`curl.exe -o it's -u me:abc123 h`, `curl.exe -o it's -u [REDACTED] h`],
        [`mysqldump.exe -r it's.sql -pabc123 shop`, `mysqldump.exe -r it's.sql -p[REDACTED] shop`],
    ])('reads the option after a closing backslash or a single apostrophe in the raw Windows text %s', (command, shown) => {
        expect(redactProcessCommand(command)).toBe(shown);
    });
    it.each([String.raw`x\ abc123`, String.raw`x\ y\ abc123`, `'x abc123`, `x'y abc123`, `'x\n abc123`, String.raw`x\ 'y abc123`, `x;'y abc123`])('still hides the whole shell secret %s', secret => {
        for (const option of ['mysql -p', 'redis-cli -a ', 'curl -u me:']) expect(redactProcessCommand(option + secret)).not.toContain('abc123');
    });
    it.each([
        ['curl https://x.test/?token=abc123', 'curl https://x.test/?token=[REDACTED]'],
        ['curl https://x.test/?page=2&access_token=abc123&sort=name', 'curl https://x.test/?page=2&access_token=[REDACTED]&sort=name'],
        ['curl "https://x.test/?page=2&token=abc123" -o out', 'curl "https://x.test/?page=2&token=[REDACTED]" -o out'],
        ['psql postgres://db/shop?user=app&password=abc123', 'psql postgres://db/shop?user=app&password=[REDACTED]'],
        ['DB_PASS=abc123 node a.js', 'DB_PASS=[REDACTED] node a.js'],
        ['docker run -e SMTP_PASS=abc123 mail', 'docker run -e SMTP_PASS=[REDACTED] mail'],
        ['docker run --env=DB_PASSWORD=abc123 mail', 'docker run --env=DB_PASSWORD=[REDACTED] mail'],
        ['docker run --env=DB_PASS="abc 123" mail', 'docker run --env=DB_PASS=[REDACTED] mail'],
        ['docker.exe run "--env=DB_PASS=abc 123" mail', 'docker.exe run --env=DB_PASS=[REDACTED] mail'],
        ['open https://x.test/done#access_token=abc123&state=5', 'open https://x.test/done#access_token=[REDACTED]&state=5'],
        [`curl -H 'X-Api-Key: abc123'|tail -5`, `curl -H 'X-Api-Key: [REDACTED]'|tail -5`],
        ['GPG_PASSPHRASE=abc123 node a.js', 'GPG_PASSPHRASE=[REDACTED] node a.js'],
        ['node a.js --passphrase abc123 --port=3000', 'node a.js --passphrase [REDACTED] --port=3000'],
    ])('hides the secret of %s and keeps the rest', (command, shown) => {
        expect(redactProcessCommand(command)).toBe(shown);
        expect(redactProcessCommand(['bash', '-lc', command])).not.toContain('abc123');
    });
    it.each([
        `curl -H 'X-Api-Key: abc123`, String.raw`curl -H "X-Api-Key:"\ abc123`, String.raw`bash -c 'curl -H '\''X-Api-Key: abc123`, String.raw`bash -c 'mysql -p'\''x abc123`,
    ])('hides the secret in the next word of %s', command => {
        expect(redactProcessCommand(command)).not.toContain('abc123');
    });
    it.each([
        `curl -H 'X-Api-Key: abc123==' h`, `curl -H "X-Api-Key: abc123==" h`, `bash -c "curl -H 'X-Api-Key: abc123==' h"`, String.raw`bash -c 'curl -H '\''X-Api-Key: abc123=='\'' h'`,
    ])('hides the key that ends in = in the one argument %s', argument => {
        expect(redactProcessCommand(['sh', '-c', argument])).not.toContain('abc123');
    });
    it('reads the name of an address parameter only from the last # on', () => {
        expect(redactProcessCommand('open https://x.test/reset?password#page=2')).toBe('open https://x.test/reset?password#page=2');
    });
    // Work that grows with the square of the word takes far longer than a test may run.
    it('reads a very long word', () => {
        const word = 'a'.repeat(200_000);
        const shown = `node ${word} https://[REDACTED]@h`;
        expect(redactProcessCommand(`node ${word} https://me:abc123@h`) === shown).toBe(true);
        expect(redactProcessCommand(['node', word, 'https://me:abc123@h']) === shown).toBe(true);
    });
    it.each(['1https://', 'x_git+ssh://', '-a1.b://'])('hides the password behind a scheme that other signs touch: %s', scheme => {
        expect(redactProcessCommand(`open ${scheme}me:abc123@h`)).toBe(`open ${scheme}[REDACTED]@h`);
    });
    it('reads an argument with very many --env=', () => {
        expect(redactProcessCommand(['docker', `${'--env='.repeat(20_000)}DB_PASS=abc123`])).toMatch(/--env=DB_PASS=\[REDACTED\]$/u);
    });
    it('hides a secret address parameter and DB_PASS as arguments', () => {
        expect(redactProcessCommand(['curl', 'https://x.test/?page=2&token=abc123'])).toBe('curl https://x.test/?page=2&token=[REDACTED]');
        expect(redactProcessCommand(['env', 'DB_PASS=abc123', 'node'])).toBe('env DB_PASS=[REDACTED] node');
        for (const name of ['DB_PASSWORD', 'DB_PASS']) {
            expect(redactProcessCommand(['docker', 'run', `--env=${name}=abc 123`, 'mail'])).toBe(`docker run --env=${name}=[REDACTED] mail`);
            expect(redactProcessCommand(['docker', 'run', '--env', `${name}=abc 123`, 'mail'])).toBe(`docker run --env ${name}=[REDACTED] mail`);
        }
    });
    it.each([
        ['node a.js --password abc123 && A=1 make', 'node a.js --password [REDACTED] && A=[REDACTED]'],
        ['node a.js --passphrase abc123 && A=1 make', 'node a.js --passphrase [REDACTED] && A=[REDACTED]'],
        ['gpg --passphrase abc123 -d f --output=x', 'gpg --passphrase [REDACTED] -d f --output=[REDACTED]'],
        ['https://me:abc123@x.test/?token=x', 'https://[REDACTED]@x.test/?token=[REDACTED]'],
    ])('hides the secret before the first = of the one argument %s', (argument, shown) => {
        expect(redactProcessCommand(['bash', '-lc', argument])).toBe(`bash -lc ${/\s/u.test(shown) ? JSON.stringify(shown) : shown}`);
    });
    it.each([
        'curl https://x.test/?page=2&sort=name&key=size', 'curl https://x.test/?author=me&tokenCount=5', 'BYPASS=1 COMPASS=x PASSTHROUGH=1 make',
        'docker run --env=MODE=test --env=PORT=3000 mail', 'open https://x.test/docs#page=2', 'gpg --passphrase-fd 0 -d f', 'ffmpeg -i a.mp4 -pass 1 b.mp4', String.raw`cp my\ file.txt other\ file.txt`, String.raw`zip -r C:\out\ dir`, `echo don't | mysql shop -e x`,
    ])('keeps %s readable', command => {
        expect(redactProcessCommand(command)).toBe(command);
        expect(redactProcessCommand(['bash', '-lc', command])).toBe(`bash -lc ${JSON.stringify(command)}`);
    });
});

describe('redactProcessCommand', () => {
    it.each([
        '--key=fixture-key',
        String.raw`--reauth-proof-json={\"proof\":\"fixture proof\"}`,
        '--current-password=a b',
    ])('hides a whole quoted Windows argument %s and preserves following flags', argument => {
        for (const quote of ['"', "'"]) {
            for (const suffix of ['', 'fixture-suffix']) {
                expect(redactProcessCommand(`happier ${quote}${argument}${quote}${suffix} --port=5173`))
                    .toBe(`happier ${argument.slice(0, argument.indexOf('='))}=[REDACTED] --port=5173`);
            }
        }
    });
    it.each(['--access-token', '--credential', '--session-id', '--recovery', '--proof'])('preserves Doctor follow-on privacy for %s', flag => {
        for (const args of [[flag, 'fixture private words'], [`${flag}=fixture private words`]]) {
            const redacted = redactProcessCommand(['agent', ...args, '--port=5173']);
            expect(redacted).not.toContain('fixture private words');
            expect(redacted).toContain('--port=5173');
        }
    });
    it.each(['/usr/local/bin/codex', String.raw`C:\Program Files\Codex\codex.exe`])('hides relay bearer inline-table assignments in %s argv and native command strings', executable => {
        const bearer = 'b'.repeat(43);
        for (const prefix of ['', 'PUBLIC_MODE="development",']) {
            const override = `mcp_servers.happier.env={${prefix}HAPPIER_SESSION_MCP_BEARER="${bearer}"}`;
            const argv = [executable, '-c', override, '--port=5173'];
            const windows = executable.endsWith('.exe');
            const nativeCommand = windows
                ? `"${executable}" -c "${override.replaceAll('"', '\\"')}" --port=5173`
                : argv.join(' ');
            for (const command of [argv, nativeCommand]) {
                const redacted = redactProcessCommand(command);
                expect(redacted.includes(bearer)).toBe(false);
                expect(redacted).toContain('HAPPIER_SESSION_MCP_BEARER=[REDACTED]');
                expect(redacted).toContain('mcp_servers.happier.env={');
                if (Array.isArray(command) || !windows) expect(redacted).toContain('--port=5173');
                if (prefix) expect(redacted).toContain('PUBLIC_MODE=');
            }
        }
    });
    it.each(['TOKEN', 'PASSWORD', 'API_KEY', 'SECRET', 'MY_TOKEN', 'OPENAI_API_KEY'])('hides bare and prefixed %s assignments in argv and command strings', name => {
        const value = 'ordinary credential with spaces';
        expect(redactProcessCommand(['env', `${name}=${value}`, 'MODE=development', 'agent', '--port=5173']))
            .toBe(`env ${name}=[REDACTED] MODE=development agent --port=5173`);
        for (const quote of ['"', "'"]) {
            expect(redactProcessCommand(`env ${name}=${quote}${value}${quote} MODE=development agent --port=5173`))
                .toBe(`env ${name}=[REDACTED] MODE=development agent --port=5173`);
        }
        expect(redactProcessCommand(`env ${name}=ordinary-credential agent`)).toBe(`env ${name}=[REDACTED] agent`);
        expect(redactProcessCommand(['env', `${name}=`, 'agent'])).toBe(`env ${name}=[REDACTED] agent`);
        expect(redactProcessCommand(`env ${name}= agent`)).toBe(`env ${name}=[REDACTED] agent`);
    });
    it.each(['https://alice:ordinary-password@example.test/path', 'postgresql://alice:p%40ss@[::1]:5432/db', 'ssh://alice@example.test/repo'])
        ('hides URL userinfo in argv and command strings without losing the endpoint: %s', url => {
            const endpoint = url.slice(url.lastIndexOf('@') + 1);
            const redacted = url.slice(0, url.indexOf('://') + 3) + '[REDACTED]@' + endpoint;
            expect(redactProcessCommand(['agent', '--endpoint', url, '--port=5173'])).toBe(`agent --endpoint ${redacted} --port=5173`);
            expect(redactProcessCommand(`agent --endpoint="${url}" --port=5173`)).toBe(`agent --endpoint="${redacted}" --port=5173`);
        });
    it('preserves public URLs, paths containing an at-sign, and ordinary assignments', () => {
        const command = 'env MODE=development agent https://example.test/alice@public ./alice@local --port=5173';
        expect(redactProcessCommand(command)).toBe(command);
        expect(redactProcessCommand(command.split(' '))).toBe(command);
    });
    it('consumes escaped double quotes within credential values without leaking their suffix', () => {
        expect(redactProcessCommand('env TOKEN="ordinary\\"credential suffix" agent --port=5173'))
            .toBe('env TOKEN=[REDACTED] agent --port=5173');
        expect(redactProcessCommand('agent --password="ordinary\\"credential suffix" --port=5173'))
            .toBe('agent --password=[REDACTED] --port=5173');
    });
    it('consumes complete shell credential words, including joined quotes and escaped spaces', () => {
        for (const value of ['ordinary" credential suffix"', '"ordinary credential"suffix', 'ordinary\\ credential', "'ordinary'\\''credential suffix'"]) {
            expect(redactProcessCommand(`env TOKEN=${value} MODE=development agent --port=5173`))
                .toBe('env TOKEN=[REDACTED] MODE=development agent --port=5173');
            expect(redactProcessCommand(`agent --password=${value} --port=5173`))
                .toBe('agent --password=[REDACTED] --port=5173');
        }
    });
    it('hides credential assignments quoted as a whole argument in native command strings', () => {
        for (const quote of ['"', "'"]) {
            expect(redactProcessCommand(`env ${quote}TOKEN=ordinary credential${quote} MODE=development agent`))
                .toBe('env TOKEN=[REDACTED] MODE=development agent');
            expect(redactProcessCommand(`env ${quote}TOKEN=ordinary credential${quote}suffix MODE=development agent`))
                .toBe('env TOKEN=[REDACTED] MODE=development agent');
        }
    });
    it('hides the remaining credential in a native command with an unclosed quote', () => {
        expect(redactProcessCommand('env TOKEN="ordinary incomplete credential')).toBe('env TOKEN=[REDACTED]');
        expect(redactProcessCommand('env "TOKEN=ordinary incomplete credential')).toBe('env TOKEN=[REDACTED]');
    });
    it('retains userinfo-free URL queries and fragments containing at-signs', () => {
        const command = 'agent https://example.test?email=alice@example.org https://example.test#alice@example.org';
        expect(redactProcessCommand(command)).toBe(command);
        expect(redactProcessCommand(command.split(' '))).toBe(command);
    });
    it('hides canonical private scope and job transports without hiding ordinary service names', () => {
        const tag = 'v1.123456789abc.session.private-session';
        const unit = createHappierLinuxScopeName(tag)!;
        const job = createWindowsJobCustodyName(tag);
        expect(redactProcessCommand(['systemd-run', `--unit=${unit}`, 'agent'])).not.toContain('123456789abc');
        expect(redactProcessCommand(['runner', '--job', job])).not.toContain(job);
        expect(redactProcessCommand(`runner --job ${job}`)).not.toContain(job);
        expect(redactProcessCommand(['systemd-run', '--unit=ordinary-service', 'runner', '--job', 'ordinary-job'])).toContain('ordinary-service runner --job ordinary-job');
    });
    it('does not disclose private owner markers embedded by native launch wrappers', () => {
        const value = 'HAPPIER_PROCESS_OWNER=v1.123456789abc.session.private-session';
        expect(redactProcessCommand(['env', '-i', value, 'agent'])).not.toContain('private-session');
        expect(redactProcessCommand(`env -i ${value} agent`)).not.toContain('private-session');
    });
    it.each(['--api-token', '--recovery-key', '--key', '--verification-token', '--invitation-token', '--current-password', '--reauth-proof-json'])
        ('hides the value of Happier CLI secret flag %s in argv and command strings', flag => {
            const value = 'hap_v1_ordinarycredentialvalue';
            for (const command of [['happier', flag, value, 'daemon', 'status'], ['happier', `${flag}=${value}`, 'daemon', 'status'],
                `happier ${flag} ${value} daemon status`, `happier ${flag}=${value} daemon status`]) {
                const redacted = redactProcessCommand(command);
                expect(redacted).not.toContain(value);
                expect(redacted).toContain(flag);
                expect(redacted).toContain('daemon status');
            }
        });
    it('redacts the whole secret argv value, including whitespace, without dropping valid long arguments', () => {
        const long = 'x'.repeat(1500);
        const command = redactProcessCommand(['agent', '--token=alpha beta', '--password', 'secret words', long]);
        expect(command).toContain('--token=[REDACTED]');
        expect(command).not.toContain('alpha');
        expect(command).not.toContain('beta');
        expect(command).not.toContain('secret words');
        expect(command).toContain(long);
    });
    it('hides a private first prompt after a flag-shaped operand', () => {
        const prompt = 'Private first request\nwith a second line';
        for (const promptArgs of [['--prompt', prompt], [`--prompt=${prompt}`]]) {
            for (const precedingArgs of [[], ['--system-prompt', '--prompt']]) {
                const sanitized = redactProcessCommand(['happier', ...precedingArgs, ...promptArgs]);
                expect(sanitized.includes('Private first request')).toBe(false);
                expect(sanitized.includes('with a second line')).toBe(false);
            }
        }
    });
});
