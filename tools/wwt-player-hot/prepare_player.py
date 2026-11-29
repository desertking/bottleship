#!/usr/bin/env python3
"""Prepare a local mirror of the DE, EN and ES players for WWT hot reports."""
import argparse
import json
from pathlib import Path
import re

MODULE = "/spieltests/_shared/play-hot-v1.mjs?v=1"
TELEMETRY = re.compile(r'(export function createTelemetry\(\s*\w+\s*,\s*(\w+)\s*\)\s*\{)')
PLAYER_IMPORT = re.compile(r"(['\"]\./play-telemetry-v1\.mjs)(?:\?[^'\"]*)?(['\"])")
PAGE_IMPORT = re.compile(r"(\bplayer\.mjs)(?:\?[^\s'\"<>]*)?(?=['\"])")
FOLDER = re.compile(r'[a-z0-9]{1,80}(?:-(?:de|es))?-bs-[0-9]{8}')


def prepare(folder):
    player_path = folder / 'player.mjs'
    telemetry_path = folder / 'play-telemetry-v1.mjs'
    deployment_path = folder / 'deployment.json'
    player, imports = PLAYER_IMPORT.subn(r'\g<1>?v=sp1\g<2>', player_path.read_text())
    if imports != 1:
        raise ValueError(f'{folder.name}: Telemetrie-Import fehlt')
    telemetry = telemetry_path.read_text()
    if MODULE not in telemetry:
        def add_reporter(match):
            return (match[1] + f"\n import('{MODULE}').then(m=>m.reportWwtActivity({match[2]})).catch(()=>{{}});")
        telemetry, calls = TELEMETRY.subn(add_reporter, telemetry)
        if calls != 1:
            raise ValueError(f'{folder.name}: Telemetrie-Einstieg fehlt')
    deployment = json.loads(deployment_path.read_text())
    deployment['wwtHot'] = True
    updates = {player_path: player, telemetry_path: telemetry,
               deployment_path: json.dumps(deployment, ensure_ascii=False, indent=2) + '\n'}
    pages = 0
    for filename in ('index.html', 'popup.html'):
        path = folder / filename
        if path.exists():
            html, uses_player = PAGE_IMPORT.subn(r'\1?v=sp1', path.read_text())
            if uses_player:
                pages += 1
                updates[path] = html
    if not pages:
        raise ValueError(f'{folder.name}: Player-Einstieg fehlt')
    return updates


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mirror', type=Path)
    parser.add_argument('folders', nargs='+')
    args = parser.parse_args()
    updates = {}
    for name in args.folders:
        if not FOLDER.fullmatch(name):
            parser.error(f'Ungültiger Ordner {name}')
        updates.update(prepare(args.mirror / name))
    for path, content in updates.items():
        path.write_text(content)


if __name__ == '__main__':
    main()
