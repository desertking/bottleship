<?php
declare(strict_types=1);

ini_set('display_errors', '0');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

function finish(int $status): void {
    http_response_code($status);
    exit;
}

function uint_between($value, int $min, int $max): bool {
    return is_int($value) && $value >= $min && $value <= $max;
}

function valid_rows(array $rows): bool {
    if (count($rows) > 192) return false;
    foreach ($rows as $row) {
        if (!is_array($row) || count($row) !== 7) return false;
        [$module, $rva, $length, $ram, $traps, $known, $count] = $row;
        if (!is_string($module) || !preg_match('/\A[a-f0-9]{64}\z/', $module)
            || !uint_between($rva, 0, 0x7ffffff)
            || !uint_between($length, 1, 0x40000)
            || !in_array($ram, [64, 128, 256, 512, 768, 1024, 1536, 2048], true)
            || !uint_between($traps, 0, 1) || !is_array($known) || count($known) > 8
            || !uint_between($count, 1, 255)) return false;
        foreach ($known as $entry) {
            if (!uint_between($entry, $rva + 1, $rva + $length - 1)) return false;
        }
    }
    return true;
}

function valid_metrics($metrics): bool {
    if ($metrics === null) return true;
    return is_array($metrics) && count($metrics) === 5 && $metrics[0] === 'paket_genutzt'
        && uint_between($metrics[1], 0, 1000000) && uint_between($metrics[2], 0, 1000000)
        && uint_between($metrics[3], 0, 4 * 1024 ** 3) && uint_between($metrics[4], 0, 3600000);
}

function client_ip(string $spool): string|false {
    $peer = @inet_pton($_SERVER['REMOTE_ADDR'] ?? '');
    $visitor = @inet_pton($_SERVER['HTTP_CF_CONNECTING_IP'] ?? '');
    if ($peer === false || $visitor === false) return $peer;

    // Trust Cloudflare's header only when PHP is directly connected to an
    // operator-configured Cloudflare network. Direct clients can set the header.
    $json = @file_get_contents($spool . '/cloudflare.json', false, null, 0, 16384);
    $ranges = json_decode($json ?: '[]');
    if (!is_array($ranges) || count($ranges) > 128) return $peer;
    foreach ($ranges as $range) {
        if (!is_string($range) || !preg_match('/\A([0-9a-fA-F:.]+)\/([1-9][0-9]{0,2})\z/', $range, $match)) continue;
        $network = @inet_pton($match[1]);
        $prefix = (int) $match[2];
        if ($network === false || strlen($network) !== strlen($peer) || $prefix > strlen($peer) * 8) continue;
        $whole = intdiv($prefix, 8);
        $bits = $prefix % 8;
        if (substr($network, 0, $whole) !== substr($peer, 0, $whole)) continue;
        if (!$bits || ((ord($network[$whole]) ^ ord($peer[$whole])) >> (8 - $bits)) === 0) return $visitor;
    }
    return $peer;
}

// PHP and SFTP share the web volume. Apache must deny every request into the spool.
umask(0077);
$spool = __DIR__ . '/.wwt-player-hot';
$hosts = [
    'www.spiele-umsonst.de' => true,
    'www.izzygames.com' => true,
    'www.diegosjuegos.com' => true,
];
if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') finish(405);
$host = $_SERVER['HTTP_HOST'] ?? '';
if (!isset($hosts[$host]) || ($_SERVER['HTTP_ORIGIN'] ?? '') !== 'https://' . $host
    || ($_SERVER['HTTP_SEC_FETCH_SITE'] ?? 'same-origin') !== 'same-origin') finish(403);
if (@file_get_contents($spool . '/.htaccess') !== "Require all denied\n") finish(503);

$folder = $_GET['f'] ?? null;
if (!is_string($folder) || !preg_match('/\A[a-z0-9]{1,80}(?:-(de|es))?-bs-[0-9]{8}\z/', $folder)) finish(404);
$live = json_decode(@file_get_contents($spool . '/live.json') ?: '{}', true);
$topic = $live[$folder] ?? null;
if (!uint_between($topic, 1, PHP_INT_MAX)) finish(404);
$pins = json_decode(@file_get_contents(dirname(__DIR__) . '/_engine/current.json') ?: '{}', true);
$pin = $pins['pins'][$folder] ?? null;
if (!is_string($pin) || !preg_match('/\A[a-f0-9]{8}-wwt[a-z0-9]+\z/', $pin)) finish(404);

$ip = client_ip($spool);
$secret = @file_get_contents($spool . '/rate.key');
if ($ip === false || !is_string($secret) || strlen($secret) !== 32) finish(503);
if ((int) ($_SERVER['CONTENT_LENGTH'] ?? 0) > 61440) finish(413);
$compressed = file_get_contents('php://input', false, null, 0, 61441);
if (!is_string($compressed) || strlen($compressed) > 61440) finish(413);
$raw = @gzdecode($compressed, 49152);
if (!is_string($raw) || strlen($raw) > 49152) finish(400);
$report = json_decode($raw, false, 8);
if (!is_array($report) || count($report) !== 3 || $report[0] !== 1
    || !is_array($report[1]) || !valid_rows($report[1]) || !valid_metrics($report[2])
    || (!$report[1] && $report[2] === null)) finish(400);

$lock = @fopen($spool . '/inbox.lock', 'c');
if (!$lock || !flock($lock, LOCK_EX | LOCK_NB)) finish(429);

// The rate state is replaced each hour. Per-topic totals also bound a botnet's disk usage.
$slot = intdiv(time(), 3600);
$rateFile = $spool . '/rate.json';
$rate = json_decode(@file_get_contents($rateFile) ?: '{}', true);
if (($rate['slot'] ?? null) !== $slot) $rate = ['slot' => $slot, 'total' => 0, 'topics' => [], 'keys' => []];
$ipKey = hash_hmac('sha256', $slot . ':' . $topic . ':' . $ip, $secret);
if ($rate['total'] >= 1024 || ($rate['topics'][$topic] ?? 0) >= 48 || ($rate['keys'][$ipKey] ?? 0) >= 12) finish(429);
$dir = $spool . '/' . $folder;
if (!is_dir($dir) && !@mkdir($dir, 0700)) finish(503);
$now = time();
$pending = 0;
foreach (glob($dir . '/[0-9]*.json') ?: [] as $file) {
    if (@filemtime($file) < $now - 86400) @unlink($file);
    else ++$pending;
}
if ($pending >= 16) finish(429);

function put_json(string $name, array $data): bool {
    $json = json_encode($data);
    if (!is_string($json)) return false;
    // Writers are serialized by inbox.lock; the reader sees only renamed reports.
    $tmp = $name . '.tmp';
    if (@file_put_contents($tmp, $json) !== strlen($json) || !@rename($tmp, $name)) {
        @unlink($tmp);
        return false;
    }
    return true;
}

++$rate['total'];
$rate['topics'][$topic] = 1 + ($rate['topics'][$topic] ?? 0);
$rate['keys'][$ipKey] = 1 + ($rate['keys'][$ipKey] ?? 0);
if (!put_json($rateFile, $rate)) finish(503);
$name = sprintf('%010d-%s.json', $now, bin2hex(random_bytes(12)));
if (!put_json($dir . '/' . $name, $report)) finish(503);
finish(204);
