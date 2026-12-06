import { describe, expect, test } from 'bun:test';
import { isGameSaveFile } from '../../src/worker/savestate/host';

describe('start image: only real game saves force a normal boot', () => {
    test('save files and save folders count', () => {
        for (const p of ['C:\\Game\\save\\slot1.dat', 'C:\\Game\\SAVES\\a.bin', 'C:\\Game\\game.sav', 'C:\\Game\\savegame.dat', 'C:\\Game\\Spielstand1.dat', 'C:\\Game\\slot3.bin', 'C:\\Game\\quick.sv0']) {
            expect(isGameSaveFile(p)).toBe(true);
        }
    });
    test('settings, logs and temp files do not', () => {
        for (const p of ['C:\\Game\\config.ini', 'C:\\Game\\options.cfg', 'C:\\Game\\log.txt', 'C:\\Game\\temp\\x.tmp', 'C:\\Game\\settings.dat', 'C:\\Game\\highscore.dat']) {
            expect(isGameSaveFile(p)).toBe(false);
        }
    });
});
