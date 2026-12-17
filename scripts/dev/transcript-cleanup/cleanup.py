#!/usr/bin/env python3
"""Retain main sessions and clean up aged native subagent transcripts."""
import argparse
from collections import defaultdict
from contextlib import closing
from datetime import datetime, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import subprocess
import sys
import time
from uuid import UUID


def open_inodes():
    if os.geteuid() != 0:
        output = subprocess.check_output(['sudo', '-n', sys.executable, str(Path(__file__).resolve()), '--open-inodes'], text=True)
        return {tuple(pair) for pair in json.loads(output)}
    result = set()
    for process in Path('/proc').iterdir():
        if not process.name.isdigit():
            continue
        try:
            for fd in (process / 'fd').iterdir():
                try:
                    info = fd.stat()
                    result.add((info.st_dev, info.st_ino))
                except FileNotFoundError:
                    pass
        except (FileNotFoundError, ProcessLookupError):
            pass
        # Permission errors propagate: never delete with an incomplete own-user census.
    return result


def classify(path, provider):
    if provider == 'claude':
        return 'subagent'
    try:
        with path.open('rb') as source:
            first = json.loads(source.readline())
        if first.get('type') != 'session_meta':
            return 'unclassified'
        value = first.get('payload', {}).get('source')
        if value == 'subagent' or isinstance(value, dict) and 'subagent' in value:
            return 'subagent'
        if isinstance(value, str) and value in ('cli', 'exec', 'vscode'):
            return 'main'
    except (ValueError, AttributeError, OSError):
        pass
    return 'unclassified'


ANTIGRAVITY_ACCOUNTS = ('lb01', 'lbservers', 'leeroybrun', 'lifeoftheo', 'niftyfox')


def canonical_uuid(value):
    try:
        return str(UUID(value)) == value
    except (ValueError, AttributeError, TypeError):
        return False


def old_idle_summary(row, cutoff):
    _, parent, depth, status, busy, killed, modified, workspace_uris = row
    if not canonical_uuid(parent) or not isinstance(depth, int) or depth <= 0:
        return False
    if status != 'CASCADE_RUN_STATUS_IDLE' or busy != 0 or killed != 0:
        return False
    try:
        modified_at = datetime.fromisoformat(modified)
        return (
            modified_at.tzinfo is not None
            and modified_at.year > 1
            and modified_at.timestamp() < cutoff
            and isinstance(workspace_uris, str)
            and all(marker not in workspace_uris.casefold() for marker in ('scratch', 'worktree'))
        )
    except (TypeError, ValueError, OverflowError, OSError):
        return False


def has_artifacts(path):
    try:
        info = path.lstat()
    except FileNotFoundError:
        return False
    if not stat.S_ISDIR(info.st_mode):
        return True
    with os.scandir(path) as entries:
        return next(entries, None) is not None


def preview_antigravity(home, account_root, cutoff, opened):
    native = home / '.gemini/antigravity-cli'
    storage = (native / 'conversations').resolve(strict=True)
    profiles = [native, *(account_root / alias / 'agy/antigravity-cli' for alias in ANTIGRAVITY_ACCOUNTS)]
    summaries = defaultdict(list)
    parent_ids = set()
    index_ids = set()
    for profile in profiles:
        if (profile / 'conversations').resolve(strict=True) != storage:
            raise OSError('Antigravity account points at different conversation storage')
        index = (profile / 'conversation_summaries.db').resolve(strict=True)
        index_info = index.stat()
        identity = (index_info.st_dev, index_info.st_ino)
        if not stat.S_ISREG(index_info.st_mode) or identity in index_ids:
            raise OSError('Antigravity preview requires a distinct summary index for each profile')
        index_ids.add(identity)
        with closing(sqlite3.connect(index.as_uri() + '?mode=ro', uri=True)) as db:
            for row in db.execute(
                'SELECT conversation_id, parent_conversation_id, nesting_depth, status, '
                'not_fully_idle, killed, last_modified_time, workspace_uris FROM conversation_summaries'
            ):
                summaries[row[0]].append(row)
                parent_ids.add(row[1])

    eligible = {'count': 0, 'allocated_bytes': 0}
    skipped = defaultdict(int)
    scratch_roots = {(profile / 'scratch').resolve() for profile in profiles}
    brain_roots = {(profile / 'brain').resolve() for profile in profiles}
    for path in storage.glob('*.db'):
        identity = path.stem
        rows = summaries.get(identity, [])
        lineage = {(row[1], row[2]) for row in rows}
        if (
            not canonical_uuid(identity) or identity in parent_ids or len(lineage) != 1
            or not all(old_idle_summary(row, cutoff) for row in rows)
            or rows[0][1] not in summaries
        ):
            skipped['summary'] += 1
            continue
        if (
            any(os.path.lexists(root / identity) for root in scratch_roots)
            or any(has_artifacts(root / identity / folder) for root in brain_roots
                   for folder in ('scratch', '.user_uploaded'))
        ):
            skipped['artifacts'] += 1
            continue
        files = []
        for candidate in (path, Path(str(path) + '-wal'), Path(str(path) + '-shm')):
            try:
                info = candidate.lstat()
            except FileNotFoundError:
                if candidate == path:
                    break
                continue
            if (
                not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_nlink != 1
                or info.st_mtime >= cutoff or (info.st_dev, info.st_ino) in opened
            ):
                break
            files.append(info)
        else:
            eligible['count'] += 1
            eligible['allocated_bytes'] += sum(info.st_blocks * 512 for info in files)
            continue
        skipped['file'] += 1
    return {'indexes': len(index_ids), 'aged_idle_databases': eligible, 'skipped': dict(skipped)}


def run(home, apply):
    cutoff = time.time() - 7 * 86400
    opened = open_inodes()
    totals = {p: {'count': 0, 'bytes': 0, 'allocated_bytes': 0} for p in ('codex', 'claude')}
    months = defaultdict(lambda: {'count': 0, 'bytes': 0})
    samples = defaultdict(list)
    providers = {p: {'deleted': 0, 'reclaimed_bytes': 0, 'reclaimed_allocated_bytes': 0, 'failed': 0, 'skipped': 0} for p in totals}
    candidates = []
    audit = None
    scan_errors = []
    for provider, paths in (
        ('codex', (home / '.codex/sessions').glob('**/*.jsonl')),
        ('claude', (home / '.claude/projects').glob('*/*/subagents/*.jsonl')),
    ):
        for path in paths:
            try:
                info = path.lstat()
                if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_nlink != 1:
                    providers[provider]['skipped'] += 1
                    continue
                kind = classify(path, provider)
                key = provider + '/' + kind
                if len(samples[key]) < 3:
                    samples[key].append(str(path))
                if kind != 'subagent' or info.st_mtime >= cutoff:
                    providers[provider]['skipped'] += 1
                    continue
                if (info.st_dev, info.st_ino) in opened:
                    providers[provider]['skipped'] += 1
                    continue
                totals[provider]['count'] += 1
                totals[provider]['bytes'] += info.st_size
                totals[provider]['allocated_bytes'] += info.st_blocks * 512
                month = provider + '/' + datetime.fromtimestamp(info.st_mtime, timezone.utc).strftime('%Y-%m')
                months[month]['count'] += 1
                months[month]['bytes'] += info.st_size
                candidates.append((provider, path, info))
            except OSError as error:
                providers[provider]['failed'] += 1
                scan_errors.append((provider, path, error.errno))
    if apply:
        print(json.dumps({'expected_savings': {
            'allocated_bytes': sum(p['allocated_bytes'] for p in totals.values()),
            'providers': totals,
        }}), flush=True)
        folder = home / '.codex/cleanup_audits'
        folder.mkdir(parents=True, exist_ok=True)
        audit = folder / ('subagents-' + datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S.%fZ') + '.jsonl')
        log = audit.open('x')
        os.chmod(audit, 0o600)
        def emit(event, **fields):
            log.write(json.dumps({'event': event, 'timestamp': datetime.now(timezone.utc).isoformat(), **fields}) + '\n')
            log.flush()
        emit('run_started', cutoff_epoch=cutoff)
        for provider, path, errno in scan_errors:
            emit('scan_failed', provider=provider, path=str(path), errno=errno)
        # Classification can take minutes on cold storage: census open files again now.
        opened = open_inodes()
        for provider, path, preview in candidates:
            try:
                current = path.lstat()
                if (
                    (current.st_dev, current.st_ino) != (preview.st_dev, preview.st_ino)
                    or current.st_mtime_ns != preview.st_mtime_ns
                    or current.st_ctime_ns != preview.st_ctime_ns
                    or (current.st_dev, current.st_ino) in opened
                ):
                    providers[provider]['skipped'] += 1
                    continue
                path.unlink()
                providers[provider]['deleted'] += 1
                providers[provider]['reclaimed_bytes'] += current.st_size
                providers[provider]['reclaimed_allocated_bytes'] += current.st_blocks * 512
                emit('deleted', provider=provider, path=str(path), reclaimed_bytes=current.st_size,
                     reclaimed_allocated_bytes=current.st_blocks * 512)
            except OSError as error:
                providers[provider]['failed'] += 1
                emit('delete_failed', provider=provider, path=str(path), errno=error.errno)
    result = {field: sum(p[field] for p in providers.values()) for field in ('deleted', 'reclaimed_bytes', 'reclaimed_allocated_bytes', 'failed', 'skipped')}
    result.update(providers=providers, eligible=totals, months=dict(months), samples=dict(samples), cutoff_epoch=cutoff, audit=str(audit) if audit else None)
    if apply:
        emit('run_completed', **{k: result[k] for k in ('deleted', 'reclaimed_bytes', 'reclaimed_allocated_bytes', 'failed', 'skipped', 'providers')})
        log.close()
    return result

def preview_run_reconcile(snapshot):
    try:
        flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
        with os.fdopen(os.open(snapshot, flags), encoding='utf-8') as source:
            info = os.fstat(source.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
                raise ValueError('reconcile snapshot must be a private regular file owned by the caller')
            report = json.load(source)
        if (
            not isinstance(report, dict) or type(report.get('version')) is not int
            or report['version'] != 1 or not isinstance(report.get('eligible'), list)
            or not isinstance(report.get('filenameMatches'), list)
        ):
            raise ValueError('invalid version 1 reconcile snapshot')
    except (OSError, ValueError):
        return {'status': 'invalid_reconcile_snapshot'}

    # The 0.2 reconciler cannot establish native ownership and main-session exclusion.
    return {
        'status': 'positive_ownership_required' if report['eligible'] else 'no_eligible_runs',
        'eligible_count': 0,
        'filename_match_count': len(report['filenameMatches']),
        'expected_savings': {'allocated_bytes': 0},
    }


RUN_TRANSCRIPT_ROOTS = {
    'codex': ('codex', ('.codex/sessions', '.codex/archived_sessions')),
    'claude': ('claude', ('.claude/projects',)),
    'agy': ('antigravity', ('.gemini/antigravity-cli/conversations', '.gemini/antigravity-acp/conversations')),
}
RUN_MAP_ENTRY = re.compile(r'[0-9a-f]{64}\.json')
CODEX_ROLLOUT = re.compile(r'rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-(.+)\.jsonl(?:\.zst)?')
RUN_MAP_FIELDS = {'parentSessionId', 'runId', 'backend', 'vendorSessionId', 'completedAt', 'retained'}


def read_run_transcript_rows(directory):
    flags = os.O_RDONLY | os.O_NOFOLLOW
    fd = os.open(directory, flags | os.O_DIRECTORY)
    try:
        info = os.fstat(fd)
        if info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise ValueError('Run transcript map directory must be private and owned by the caller')
        rows = defaultdict(list)
        for name in os.listdir(fd):
            # Atomic publication keeps incidental temporary names out of the contract.
            if not RUN_MAP_ENTRY.fullmatch(name):
                continue
            with os.fdopen(os.open(name, flags | os.O_NONBLOCK, dir_fd=fd), encoding='utf-8') as source:
                info = os.fstat(source.fileno())
                if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
                    raise ValueError('Run transcript map row must be a private regular file owned by the caller')
                row = json.load(source)
            if (
                not isinstance(row, dict) or row.keys() != RUN_MAP_FIELDS
                or any(not isinstance(row[key], str) or not row[key]
                       for key in ('parentSessionId', 'runId', 'backend', 'vendorSessionId'))
                or type(row['completedAt']) is not int or not 0 <= row['completedAt'] <= 2**53 - 1
                or type(row['retained']) is not bool
            ):
                raise ValueError('Invalid Run transcript map row')
            identity = json.dumps([row['runId'], row['backend'], row['vendorSessionId']],
                                  ensure_ascii=False, separators=(',', ':'))
            if name != sha256(identity.encode()).hexdigest() + '.json':
                raise ValueError('Run transcript map row identity does not match the filename')
            rows[(row['backend'], row['vendorSessionId'])].append(row)
        return rows
    finally:
        os.close(fd)


def run_transcript_file_metadata(home, provider, roots, errors):
    for relative_root in roots:
        root = home
        try:
            for component in Path(relative_root).parts:
                root = root / component
                if not stat.S_ISDIR(root.lstat().st_mode):
                    raise ValueError('Provider transcript directory is not a real directory')
        except FileNotFoundError:
            continue
        except (OSError, ValueError) as error:
            errors.append(error)
            continue
        for folder, subdirs, names in os.walk(root, followlinks=False, onerror=errors.append):
            depth = len(Path(folder).relative_to(root).parts)
            if provider == 'agy' or provider == 'claude' and depth >= 3:
                subdirs.clear()
            if provider == 'claude':
                if depth == 2:
                    subdirs[:] = [name for name in subdirs if name == 'subagents']
                if depth not in (1, 3):
                    continue
            for name in names:
                if provider == 'codex':
                    if not name.startswith('rollout-') or not name.endswith(('.jsonl', '.jsonl.zst')):
                        continue
                    match = CODEX_ROLLOUT.fullmatch(name)
                    vendor_id = match[1] if match else None
                else:
                    suffix = '.jsonl' if provider == 'claude' else '.db'
                    if not name.endswith(suffix):
                        continue
                    vendor_id = name[:-len(suffix)]
                try:
                    info = (Path(folder) / name).lstat()
                except OSError as error:
                    errors.append(error)
                    continue
                yield vendor_id, info


def preview_run_transcript_map(home, directory, cutoff_ms):
    result = {'eligible_count': 0, 'expected_savings': {'bytes': 0, 'allocated_bytes': 0}}
    try:
        rows = read_run_transcript_rows(directory)
    except FileNotFoundError:
        # A map can be absent before the first terminal ownership publication.
        if not os.path.lexists(directory):
            return {**result, 'status': 'run_transcript_map_unavailable', 'ownership_rows': 0}
        return {**result, 'status': 'invalid_run_transcript_map'}
    except (OSError, ValueError):
        return {**result, 'status': 'invalid_run_transcript_map'}

    run_counts = defaultdict(int)
    ownership_rows = 0
    for entries in rows.values():
        ownership_rows += len(entries)
        for entry in entries:
            run_counts[entry['runId']] += 1
    result['ownership_rows'] = ownership_rows
    if not rows:
        return {**result, 'status': 'no_eligible_runs', 'providers': {}}

    backends = {backend for backend, _ in rows}
    providers = {}
    for provider, (backend, roots) in RUN_TRANSCRIPT_ROOTS.items():
        if backend not in backends:
            continue
        counts = {kind: {'count': 0, 'bytes': 0, 'allocated_bytes': 0}
                  for kind in ('kept_unproven', 'kept_protected', 'kept_recent',
                               'pending_main_session_exclusion')}
        matches = defaultdict(list)
        errors = []
        for vendor_id, info in run_transcript_file_metadata(home, provider, roots, errors):
            if (backend, vendor_id) in rows:
                matches[vendor_id].append(info)
            elif stat.S_ISREG(info.st_mode):
                counts['kept_unproven']['count'] += 1
                counts['kept_unproven']['bytes'] += info.st_size
                counts['kept_unproven']['allocated_bytes'] += info.st_blocks * 512
        ambiguous = 0
        for vendor_id, files in matches.items():
            entries = rows[(backend, vendor_id)]
            if len(entries) != 1 or run_counts[entries[0]['runId']] != 1 or len(files) != 1:
                ambiguous += len(files)
                kind = 'kept_unproven'
            elif entries[0]['retained']:
                kind = 'kept_protected'
            elif not stat.S_ISREG(files[0].st_mode) or files[0].st_uid != os.getuid() or files[0].st_nlink != 1:
                kind = 'kept_unproven'
            elif entries[0]['completedAt'] >= cutoff_ms or files[0].st_mtime_ns >= cutoff_ms * 1_000_000:
                kind = 'kept_recent'
            else:
                # This is an upper bound until the Session owner can exclude links and adoption.
                kind = 'pending_main_session_exclusion'
            counts[kind]['count'] += len(files)
            counts[kind]['bytes'] += sum(info.st_size for info in files)
            counts[kind]['allocated_bytes'] += sum(info.st_blocks * 512 for info in files)
        providers[provider] = {**counts, 'ambiguous_filename_count': ambiguous, 'scan_errors': len(errors)}
    if any(provider['scan_errors'] for provider in providers.values()):
        status = 'provider_transcript_scan_incomplete'
    elif any(provider['pending_main_session_exclusion']['count'] for provider in providers.values()):
        status = 'main_session_exclusion_unavailable'
    else:
        status = 'no_eligible_runs'
    return {**result, 'status': status, 'providers': providers}


if __name__ == '__main__':
    if sys.argv[1:] == ['--open-inodes']:
        print(json.dumps(list(open_inodes())))
        raise SystemExit(0)
    parser = argparse.ArgumentParser()
    actions = parser.add_mutually_exclusive_group()
    actions.add_argument('--apply', action='store_true')
    actions.add_argument('--antigravity-preview', type=Path, metavar='ACCOUNT_ROOT')
    actions.add_argument('--run-reconcile', type=Path, metavar='SNAPSHOT',
                         help='Read a private 0.2 Run-to-transcript reconcile snapshot without applying cleanup')
    actions.add_argument('--run-transcript-map', type=Path, metavar='MAP_DIRECTORY',
                         help='Report on the durable 0.3 Run transcript map without applying cleanup')
    options = parser.parse_args()
    if options.run_transcript_map is not None:
        cutoff_ms = time.time_ns() // 1_000_000 - 7 * 86400 * 1000
        preview = preview_run_transcript_map(Path.home(), options.run_transcript_map, cutoff_ms)
        print(json.dumps(preview, indent=2))
        raise SystemExit(0 if preview['status'] in ('no_eligible_runs', 'main_session_exclusion_unavailable') else 1)
    if options.run_reconcile is not None:
        preview = preview_run_reconcile(options.run_reconcile)
        print(json.dumps(preview, indent=2))
        raise SystemExit(0 if preview['status'] == 'no_eligible_runs' else 1)
    if options.antigravity_preview is not None:
        preview = preview_antigravity(
            Path.home(), options.antigravity_preview, time.time() - 7 * 86400, open_inodes()
        )
        print(json.dumps(preview, indent=2))
        raise SystemExit(0)
    result = run(Path.home(), options.apply)
    print(json.dumps(result, indent=2))
    raise SystemExit(1 if result['failed'] else 0)
