// Shared by DE/EN/ES. Only the current game's bounded WWT keys and package totals leave the page.
export function reportWwtActivity(isPlaying) {
    if (typeof CompressionStream !== 'function' || !navigator.sendBeacon) return;
    const folder = location.pathname.match(/^\/spieltests\/([a-z0-9-]+-bs-[0-9]{8})(?:\/|$)/)?.[1];
    if (!folder) return;
    const endpoint = '/spieltests/_messung/hotmelden.php?f=' + folder;
    const rows = new Map();
    let metrics = null;
    let ready = null;
    let preparing = false;
    let dirty = false;
    let generation = 0;

    async function prepare() {
        if (preparing || !dirty) return;
        preparing = true;
        const version = generation;
        dirty = false;
        const blocks = [...rows].map(([key, row]) => [key, row.slice()]);
        const sample = metrics;
        try {
            const json = JSON.stringify([1, blocks.map(([, row]) => row), sample]);
            const gzip = new Blob([json]).stream().pipeThrough(new CompressionStream('gzip'));
            const blob = await new Response(gzip).blob();
            if (version === generation && blob.size <= 61440) ready = { blob, blocks, sample };
        } catch {
            // Telemetry is best effort and never blocks play.
        } finally {
            preparing = false;
            if (dirty) void prepare();
        }
    }

    function flush() {
        if (!ready || !navigator.sendBeacon(endpoint, ready.blob)) return;
        for (const [key, row] of ready.blocks) {
            if (rows.get(key)[6] === row[6]) rows.delete(key);
            else rows.get(key)[6] -= row[6];
        }
        if (ready.sample) {
            const remaining = metrics.slice(1).map((value, i) => value - ready.sample[i + 1]);
            metrics = remaining.some(Boolean) ? ['paket_genutzt', ...remaining] : null;
        }
        generation++;
        ready = null;
        dirty = rows.size > 0 || metrics !== null;
        void prepare();
    }

    // A completed snapshot can be sent synchronously during pagehide. New keys
    // arriving while a snapshot is being compressed remain pending afterwards.
    window.addEventListener('bs-wwt-hot-blocks', ({ detail }) => {
        for (const row of detail) {
            const key = JSON.stringify(row.slice(0, 6));
            const previous = rows.get(key);
            if (previous) previous[6] = Math.min(255, previous[6] + row[6]);
            else if (rows.size < 192) rows.set(key, row.slice());
            else continue;
            dirty = true;
        }
        void prepare();
    });
    let previous = [0, 0, 0, 0];
    const limits = [1_000_000, 1_000_000, 4 * 1024 ** 3, 3_600_000];
    window.addEventListener('bs-wwt-package', ({ detail }) => {
        const { peHits, demandHits, downloadBytes, downloadMs } = detail;
        const values = [peHits, demandHits, downloadBytes, Math.round(downloadMs)];
        const delta = values.map((value, i) => value >= previous[i] ? value - previous[i] : value);
        previous = values;
        if (!delta.some(Boolean)) return;
        metrics = ['paket_genutzt', ...delta.map((value, i) => Math.min(limits[i], value + (metrics?.[i + 1] ?? 0)))];
        dirty = true;
        void prepare();
    });
    setInterval(() => { if (isPlaying()) flush(); }, 120000);
    window.addEventListener('pagehide', flush);
}
