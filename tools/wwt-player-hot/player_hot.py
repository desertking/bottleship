"""Validate the private HTTP inbox and extend the current WWT package."""
from collections import Counter
import errno
import json
from pathlib import Path
import re
import struct
import sys
import tempfile
import time

import einspielen as pack
import hot
import requests

SPOOL = pack.ROOT + '_messung/.wwt-player-hot/'
REPORT = re.compile(r'[0-9]{10}-[a-f0-9]{24}\.json')
MEMORY = {64, 128, 256, 512, 768, 1024, 1536, 2048}
MAX_REPORT = 49152
MAX_PLAYER_ROWS = 4096
MAX_PER_GAME = 4
MAX_GAMES = 4
RETENTION = 86400


def live_topics(sftp):
    return json.loads(pack.optional_read(sftp, SPOOL + 'live.json') or '{}')


def report_files(sftp, folder):
    prefix = SPOOL + folder + '/'
    try:
        return sorted((entry.filename, entry) for entry in sftp.listdir_attr(prefix)
                      if REPORT.fullmatch(entry.filename))
    except FileNotFoundError:
        return []


def report_entries(report):
    if (not isinstance(report, list) or len(report) != 3 or type(report[0]) is not int
            or report[0] != 1 or not isinstance(report[1], list) or len(report[1]) > 192):
        raise ValueError('Ungültige Hot-Meldung')
    for row in report[1]:
        if not isinstance(row, list) or len(row) != 7:
            continue
        module, rva, length, ram, traps, known, count = row
        if (not pack.is_hash(module) or not pack.uint(rva, 0x7ffffff)
                or not pack.uint(length, 0x40000) or not length or type(ram) is not int or ram not in MEMORY
                or not pack.uint(traps, 1) or not isinstance(known, list) or len(known) > 8
                or not all(pack.uint(entry) and rva < entry < rva + length for entry in known)
                or len(set(known)) != len(known)
                or not pack.uint(count, 255) or not count):
            continue
        yield (module, rva, length, ram, traps, tuple(known)), count


def collect_report(sftp, folder, previous, dry_run):
    reports = []
    keys = Counter()
    metrics = [0, 0, 0, 0]
    seen = set((previous or {}).get('playerBatches', ()))
    for name, info in report_files(sftp, folder):
        path = SPOOL + folder + '/' + name
        if pack.sha(name.encode()) in seen or info.st_mtime < time.time() - RETENTION or info.st_size > MAX_REPORT:
            if not dry_run:
                remove(sftp, path)
            continue
        if len(reports) == MAX_PER_GAME:
            break
        try:
            with sftp.open(path, 'rb') as file:
                raw = file.read(MAX_REPORT + 1)
            if len(raw) > MAX_REPORT:
                raise ValueError('Meldung zu groß')
            report = json.loads(raw)
            keys.update(dict(report_entries(report)))
        except (ValueError, RecursionError):
            if not dry_run:
                remove(sftp, path)
            continue
        except FileNotFoundError:
            continue
        reports.append(name)
        sample = report[2]
        if (isinstance(sample, list) and len(sample) == 5 and sample[0] == 'paket_genutzt'
                and all(pack.uint(value, limit) for value, limit in
                        zip(sample[1:], (1000000, 1000000, 4 * 1024 ** 3, 3600000)))):
            metrics = [a + b for a, b in zip(metrics, sample[1:])]
    return reports, keys, metrics


def remove(sftp, path):
    try:
        sftp.remove(path)
    except OSError as error:
        if error.errno != errno.ENOENT:
            raise


def recipe(key, modules):
    module, rva, length, ram, traps, known = key
    pe = modules.get(module)
    if pe is None or pe.base < 0x10000 or pe.base + pe.size > ram * pack.MIB:
        return None
    # Align with pe-loader's executable ranges. The entry must be backed by
    # actual file bytes, even when the compiler window reaches the zero tail.
    end = rva + length
    if not any(executable and source and start <= rva < start + raw
               and end <= min(start + max(virtual, raw), pe.size)
               for _, virtual, start, raw, source, executable in pe.sections):
        return None
    return {'kind': 'demand', 'module': module, 'base': pe.base, 'rva': rva, 'length': length,
            'flags': (ram << 16) | (traps << 4), 'opt': 0,
            'code': pack.sha(memoryview(pe.image)[rva:end]), 'known': list(known), 'player': True}


def demand_key(address, length, flags, opt, code, known):
    return address, length, flags & ~0x400, opt, code, known


def built_keys(trace):
    if trace is None:
        return set()
    return {demand_key(*pack.demand_context(header), pack.known_hash(header))
            for header, *_ in pack.records(trace, 74)}


def scan_game(sftp, folder, engine, compilers, dry_run, *, pin_file=pack.ENGINE_ROOT + 'current.json'):
    if not report_files(sftp, folder):
        return
    _, previous = hot.read_hot(sftp, folder)
    reports, keys, metrics = collect_report(sftp, folder, previous, dry_run)
    if not reports:
        return
    accepted = []
    counts = {}
    if keys:
        compiler = pack.compiler_hash(sftp, engine, compilers)
        modules = hot.read_wgb(sftp, folder)
        old_rows = {hot.row_key(row): row for row in (previous or {}).get('rows', [])}
        remaining = min(MAX_PLAYER_ROWS - sum(row.get('player') is True for row in old_rows.values()),
                        pack.MAX_RECORDS - len(old_rows))
        rows = []
        for key, count in keys.most_common():
            row = recipe(key, modules)
            if row is None:
                continue
            old = old_rows.get(hot.row_key(row))
            if old is None:
                if remaining <= 0:
                    continue
                remaining -= 1
            elif old.get('player') is not True:
                row.pop('player')
            # Untrusted frequency can influence future ordering only within the
            # player budget. A match to a trusted row remains a trusted recipe.
            row['sightings'] = min(0xffffffff, (old or {}).get('sightings', 0) + count)
            rows.append(row)
        with tempfile.TemporaryDirectory(prefix='spieler-', dir=pack.STATE) as directory:
            work = Path(directory)
            document = {'version': 1, 'modules': {}, 'rows': rows, 'profile': {}}
            if rows:
                # Apply the player budget to this entire inbox build even for
                # matching archive recipes which may be absent in this package.
                work_document = {**document, 'rows': [dict(row, player=True) for row in rows]}
                trace, _, _ = hot.build(work_document, modules, compiler,
                                        hot.compiler_input(sftp, engine, compiler, work), work,
                                        max_trace=8 * pack.MIB, timeout=120)
                compiled = built_keys(trace)
                for row in rows:
                    token = demand_key(row['base'] + row['rva'], row['length'], row['flags'], row['opt'],
                                       row['code'], hot.known_digest(row['base'] + entry for entry in row['known']))
                    if token in compiled:
                        accepted.append(row)
                if accepted and not dry_run:
                    def install_package():
                        nonlocal counts
                        current = json.loads(pack.portal.read(sftp, pin_file))
                        if current['pins'].get(folder) != engine or not live_topics(sftp).get(folder):
                            raise ValueError('Live-Freigabe wurde während der Prüfung geändert')
                        counts = hot.install(sftp, folder, compiler, trace, {}, work, player_only=True)

                    document['rows'] = accepted
                    # Module paths are informational. The allowlist identity is
                    # always the full hash of the actual WGB member.
                    document['modules'] = {row['module']: {'path': modules[row['module']].path} for row in accepted}
                    try:
                        hot.publish_hot(sftp, folder, document, work,
                                        player_batches=[pack.sha(name.encode()) for name in reports],
                                        before_publish=install_package)
                    except hot.PlayerHotLimit:
                        counts = {'limit': len(accepted)}
                        accepted = []
    if not dry_run:
        for name in reports:
            remove(sftp, SPOOL + folder + '/' + name)
    print(folder, 'Spieler', f'{len(accepted)}/{len(keys)} Schlüssel', counts, flush=True)
    if any(metrics):
        print(folder, 'paket_genutzt', f'pe={metrics[0]} demand={metrics[1]} bytes={metrics[2]} ms={metrics[3]}',
              flush=True)


def drain(sftp, pins, folders, compilers, dry_run):
    live = live_topics(sftp)
    candidates = sorted(folder for folder in folders if pack.uint(live.get(folder)) and live[folder])
    if not candidates:
        return
    cursor = pack.STATE / 'player-cursor'
    after = cursor.read_text() if cursor.exists() else ''
    selected = [folder for folder in candidates if folder > after] + [folder for folder in candidates if folder <= after]
    attempted = 0
    had_error = False
    for folder in selected:
        if not report_files(sftp, folder):
            continue
        try:
            scan_game(sftp, folder, pins[folder], compilers, dry_run)
        except (OSError, ValueError, KeyError, TypeError, RuntimeError, struct.error, requests.RequestException) as error:
            print(folder, 'Spielermeldungen:', str(error), file=sys.stderr, flush=True)
            had_error = True
        if not dry_run:
            cursor.write_text(folder)
        attempted += 1
        if attempted == MAX_GAMES:
            break
    if had_error:
        raise ValueError('Spielermeldungen werden beim nächsten Lauf erneut geprüft')
