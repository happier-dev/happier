"""Select and score the same table of real-program cases."""
import argparse
from pathlib import Path
import re
import sys

PRIMARY = 'claude codex pi oc1 oc2 kimi copilot grok omp qwen gemini kilo'.split()
ROOT = Path(__file__).resolve().parent


def read_cases():
    known = {}
    rows = {}
    for number, line in enumerate((ROOT / 'expected.txt').read_text().splitlines(), 1):
        if not line.strip() or line.startswith('#'):
            continue
        fields = line.split(' | ')
        if fields[0] == 'known':
            _, keys, signature, reason = fields
            for key in keys.split(','):
                known.setdefault(key, []).append((re.compile(signature, re.M), reason))
            continue
        programs, scenario, required, forbidden, reason = fields
        positive = [re.compile(part, re.M) for part in required.split(' && ')]
        negative = None if forbidden == '-' else re.compile(forbidden, re.M)
        for program in PRIMARY if programs == '*' else programs.split(','):
            key = f'{program}/{scenario}'
            if key in rows:
                raise ValueError(f'expected.txt:{number}: duplicate case {key}')
            rows[key] = (positive, negative, reason)
    if unknown := set(known).difference(rows):
        raise ValueError(f'Known failures without cases: {", ".join(sorted(unknown))}')
    return rows, known


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--case', help='one exact program/scenario')
    parser.add_argument('--select', action='store_true')
    parser.add_argument('--out', type=Path)
    parser.add_argument('--runner-failed', action='store_true')
    args = parser.parse_args()
    rows, known = read_cases()
    if args.case and args.case not in rows:
        parser.error(f'unknown case: {args.case}')
    keys = [args.case] if args.case else list(rows)
    if args.select:
        print('\n'.join(keys))
        return 0
    if args.out is None:
        parser.error('--out is required for scoring')
    right = existing = new = missing = 0
    for key in keys:
        program, scenario = key.split('/')
        report = args.out / f'{program}-{scenario}.txt'
        content = report.read_text(errors='replace') if report.is_file() else ''
        if not re.search(r'^\[ *\d+\] PROBE COMPLETE model=[1-9]\d*$', content, re.M):
            print(f'NOT RUN {key} | no completed probe with a loopback model exchange')
            missing += 1
            continue
        positive, negative, purpose = rows[key]
        absent = next((p for p in positive if not p.search(content)), None)
        forbidden = negative.search(content) if negative else None
        probe_error = 'PROBE ERROR' in content
        if not absent and not forbidden and not probe_error:
            right += 1
        elif not probe_error and (reason := next(
            (reason for signature, reason in known.get(key, []) if signature.search(content)), None
        )):
            print(f'KNOWN WRONG {key} | {reason}')
            existing += 1
        else:
            detail = 'probe raised an error' if probe_error else (
                f'missing {absent.pattern}' if absent else f'unexpected {negative.pattern}'
            )
            print(f'NEW WRONG {key} | {purpose} | {detail}')
            new += 1
    print(f'{right} right, {existing} known wrong, {new} NEW wrong, {missing} not run')
    return int(bool(new or missing or args.runner_failed))


if __name__ == '__main__':
    sys.exit(main())
