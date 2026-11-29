import os
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import Mock, patch

import einspielen as pack
import hot
import player_hot
from test_hot import fixture, record


class PlayerHotTests(unittest.TestCase):
    def test_validate_module_section_window_and_known_entries(self):
        pe = fixture()
        row = [pe.hash, 4096, 6, 1536, 0, [4101], 2]
        invalid_known = [*row[:5], [4096], 1]
        outside_code = [pe.hash, 9000, 6, 1536, 0, [], 2]
        beyond_section = [pe.hash, 4096, 4097, *row[3:]]
        unknown_module = ['f' * 64, *row[1:]]
        keys = list(player_hot.report_entries([1, [row, invalid_known, outside_code, beyond_section, unknown_module], None]))
        self.assertEqual(len(keys), 4)
        recipes = [player_hot.recipe(key, {pe.hash: pe}) for key, _ in keys]
        self.assertEqual(recipes[0]['code'], pack.sha(pe.image[4096:4102]))
        self.assertEqual(recipes[0]['known'], [4101])
        self.assertEqual(recipes[1:], [None, None, None])

    def test_replayed_report_preserves_exactly_once_counts(self):
        name = '0000000000-' + '1' * 24 + '.json'
        sftp = Mock()
        info = Mock(st_mtime=time.time(), st_size=0)
        with patch.object(player_hot, 'report_files', return_value=[(name, info)]):
            self.assertEqual(player_hot.collect_report(
                sftp, 'sample', {'playerBatches': [pack.sha(name.encode())]}, False), ([], {}, [0, 0, 0, 0]))
        sftp.remove.assert_called_once_with(player_hot.SPOOL + 'sample/' + name)

    def test_verified_archive_recipe_keeps_player_count_without_charging_growth_budget(self):
        pe = fixture()
        row = player_hot.recipe((pe.hash, 4096, 6, 1536, 0, ()), {pe.hash: pe})
        old = dict(version=1, modules={}, rows=[dict(row, sightings=21)], profile={},
                   playerBatches=['expired-inbox-id'])
        new = dict(version=1, modules={}, rows=[dict(row, player=False)], profile={})
        merged = hot.merge_hot(old, new)
        self.assertFalse(merged['rows'][0]['player'])
        self.assertEqual(merged['rows'][0]['sightings'], 21)
        self.assertEqual(merged['playerBatches'], old['playerBatches'])

    def test_player_budget_counts_only_added_records(self):
        wasm = b'\0asm\1\0\0\0'
        header = dict(kind='demand', address=0x401000, length=6, flags=1536 << 16, opt=0,
                      code='1' * 64, knownHash=pack.sha(b''), sha256=pack.sha(wasm), player=True)
        with tempfile.TemporaryDirectory() as tmp:
            work = Path(tmp)
            trace = work / 'input'
            trace.write_bytes(b'x' * 74 + record(header, wasm))
            manifest = {'version': 1, 'compiler': '0' * 64, 'pe': {}}
            with patch.object(pack, 'MAX_PLAYER_PACKAGE', 32):
                files, counts = pack.merge(manifest, None, [trace], work)
            self.assertEqual(files, [])
            self.assertEqual(counts['limit'], 1)
            files, counts = pack.merge(manifest, None, [trace], work)
            self.assertEqual(counts['demand'], 1)
            self.assertEqual(manifest['playerBytes'], manifest['demand']['size'])
            self.assertEqual(len(files), 1)

    @unittest.skipUnless(os.environ.get('WWT_TEST_COMPILER'), 'set WWT_TEST_COMPILER for Node integration')
    def test_offline_acceptance_matches_the_runtime_cache_key(self):
        pe = fixture()
        key = (pe.hash, 4096, 6, 1536, 0, ())
        row = player_hot.recipe(key, {pe.hash: pe})
        compiler_file = Path(os.environ['WWT_TEST_COMPILER'])
        compiler = pack.sha(compiler_file.read_bytes())
        document = dict(version=1, rows=[row], profile={})
        with tempfile.TemporaryDirectory() as tmp:
            trace, _, result = hot.build(document, {pe.hash: pe}, compiler, compiler_file, Path(tmp),
                                         max_trace=8 * pack.MIB, timeout=30)
            self.assertEqual(result['demand'], 1)
            cache_key = (0x401000, 6, 1536 << 16, 0, row['code'], pack.sha(b''))
            self.assertEqual(player_hot.built_keys(trace), {cache_key})
            self.assertTrue(next(pack.records(trace, 74))[0]['player'])


if __name__ == '__main__':
    unittest.main()
