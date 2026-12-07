<?php
/*
 * TDC Lab Tracker – data API
 *
 * A small JSON document store on top of MySQL (or SQLite for local testing),
 * protected by one shared office password. The page (index.html) talks to it
 * with POST requests; every request except "login" and "status" needs the
 * sign-in cookie this file hands out.
 *
 * Settings live in config.php (copy config.sample.php). Tables are created
 * automatically on first use.
 */

declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
header('Referrer-Policy: same-origin');

const COLLECTIONS = ['cases', 'labs', 'settings', 'photos'];
const COOKIE      = 'tdc_auth';
const TOKEN_DAYS  = 90;
const MAX_FAILS   = 10;      // failed sign-ins per IP …
const FAIL_WINDOW = 900;     // … per 15 minutes

function out(int $code, array $body): void {
    http_response_code($code);
    echo json_encode($body, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}
function fail(int $code, string $error, string $message): void {
    out($code, ['ok' => false, 'error' => $error, 'message' => $message]);
}

/* ---------- configuration ---------- */
$cfgFile = __DIR__ . '/config.php';
if (!is_file($cfgFile)) {
    fail(500, 'not_configured', 'The tracker is not set up yet: create config.php from config.sample.php.');
}
require $cfgFile;
foreach (['OFFICE_PASSWORD'] as $c) {
    if (!defined($c) || (string)constant($c) === '' || constant($c) === 'change-me') {
        fail(500, 'not_configured', 'Set OFFICE_PASSWORD in config.php.');
    }
}

/* ---------- request guard ---------- */
if ($_SERVER['REQUEST_METHOD'] !== 'POST') fail(405, 'method', 'Use POST.');
// Only the tracker page sends this header; a form on another site cannot.
if (($_SERVER['HTTP_X_TDC'] ?? '') !== '1') fail(400, 'bad_request', 'Missing request header.');
$raw = file_get_contents('php://input');
if ($raw === false || strlen($raw) > 2 * 1024 * 1024) fail(413, 'too_large', 'Request too large.');
$req = json_decode($raw, true);
if (!is_array($req) || !isset($req['op']) || !is_string($req['op'])) fail(400, 'bad_request', 'Bad request.');
$op = $req['op'];

/* ---------- database (all data access is in data.php) ---------- */
require __DIR__ . '/data.php';
try { [$pdo, $driver] = tdc_connect(); }
catch (Throwable $e) {
    if (tdc_db_busy($e)) fail(503, 'db_busy', 'The database is busy. Try again in a moment.');
    fail(500, 'db_connect', 'Could not connect to the database. Check the DB_ settings in config.php.');
}
try { tdc_schema($pdo, $driver); }
catch (Throwable $e) { fail(500, 'db_schema', 'Could not set up the database tables.'); }

/* ---------- sign-in ---------- */
function pw_fp(): string { return substr(hash('sha256', 'tdc|' . OFFICE_PASSWORD), 0, 16); }
function client_ip(): string { return substr((string)($_SERVER['REMOTE_ADDR'] ?? ''), 0, 64); }
function is_https(): bool {
    return (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
        || (($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https');
}
function set_cookie(string $value, int $expires): void {
    setcookie(COOKIE, $value, [
        'expires' => $expires, 'path' => '/', 'secure' => is_https(),
        'httponly' => true, 'samesite' => 'Strict',
    ]);
}
function signed_in(PDO $pdo): bool {
    $t = $_COOKIE[COOKIE] ?? '';
    if (!is_string($t) || !preg_match('/^[a-f0-9]{64}$/', $t)) return false;
    // A changed office password signs every device out (pw_fp no longer matches).
    return token_valid($pdo, hash('sha256', $t), pw_fp());
}

if ($op === 'status') {
    out(200, ['ok' => true, 'signedIn' => signed_in($pdo)]);
}

if ($op === 'logo') {
    // The uploaded logo is the one thing shown before sign-in.
    $logo = [];
    foreach (['l' => 'logo-light', 'd' => 'logo-dark'] as $k => $id) {
        $d = load($pdo, 'settings', $id);
        $s = $d['src'] ?? null;
        if (is_string($s) && strlen($s) < 240000 && preg_match('#^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$#', $s)) $logo[$k] = $s;
    }
    out(200, ['ok' => true, 'logo' => $logo]);
}

if ($op === 'login') {
    $ip = client_ip(); $now = time();
    if (fails_count($pdo, $ip, FAIL_WINDOW) >= MAX_FAILS) {
        fail(429, 'too_many', 'Too many wrong passwords. Wait 15 minutes and try again.');
    }
    $pw = $req['password'] ?? '';
    if (!is_string($pw) || !hash_equals((string)OFFICE_PASSWORD, $pw)) {
        fail_add($pdo, $ip);
        usleep(600000);
        fail(401, 'wrong_password', 'That password isn\'t right.');
    }
    $token = bin2hex(random_bytes(32));
    $exp = $now + TOKEN_DAYS * 86400;
    token_add($pdo, hash('sha256', $token), pw_fp(), $exp);
    set_cookie($token, $exp);
    out(200, ['ok' => true]);
}

if ($op === 'logout') {
    $t = $_COOKIE[COOKIE] ?? '';
    if (is_string($t) && $t !== '') {
        token_delete($pdo, hash('sha256', $t));
    }
    set_cookie('', 1);
    out(200, ['ok' => true]);
}

if (!signed_in($pdo)) fail(401, 'signed_out', 'Please sign in again.');

/* ---------- documents ---------- */
function col_ok($c): string {
    if (!is_string($c) || !in_array($c, COLLECTIONS, true)) fail(400, 'invalid_argument', 'Unknown collection.');
    return $c;
}
function id_ok($id): string {
    if (!is_string($id) || !preg_match('/^[A-Za-z0-9_\-.~:@+]{1,191}$/', $id) || $id === '.' || $id === '..') {
        fail(400, 'invalid_argument', 'Bad document id.');
    }
    return $id;
}
function data_ok($d): array {
    if (!is_array($d) || (count($d) > 0 && array_is_list($d))) fail(400, 'invalid_argument', 'Document must be an object.');
    return $d;
}
function read_get(PDO $pdo, array $r): array {
    $col = col_ok($r['col'] ?? null); $id = id_ok($r['id'] ?? null);
    $d = load($pdo, $col, $id);
    return ['exists' => $d !== null, 'data' => $d === null ? null : (object)$d];
}
function read_query(PDO $pdo, array $r): array {
    $col = col_ok($r['col'] ?? null);
    $f = [];
    foreach (($r['where'] ?? []) as $w) {
        // A photo's case: photo ids start with the case id and "~".
        if (is_array($w) && count($w) === 3 && $w[0] === 'caseId' && $w[1] === '==' && is_string($w[2]) && preg_match('/^[A-Za-z0-9\-]{1,100}$/', $w[2])) {
            $f['idPrefix'] = $w[2] . '~';
            continue;
        }
        // Otherwise only a case's status can be filtered on; it has its own column.
        if (!is_array($w) || count($w) !== 3 || $w[0] !== 'state') fail(400, 'invalid_argument', 'Unsupported filter.');
        $vals = $w[1] === 'in' ? $w[2] : ($w[1] === '==' ? [$w[2]] : null);
        if (!is_array($vals) || count($vals) === 0 || count($vals) > 10) fail(400, 'invalid_argument', 'Unsupported filter.');
        foreach ($vals as $v) if (!is_string($v)) fail(400, 'invalid_argument', 'Unsupported filter.');
        $f['states'] = array_merge($f['states'] ?? [], $vals);
    }
    $ob = $r['orderBy'] ?? null;
    if ($ob !== null) {
        if (!is_array($ob) || ($ob[0] ?? '') !== 'createdAt') fail(400, 'invalid_argument', 'Unsupported order.');
        $f['order'] = (($ob[1] ?? 'asc') === 'desc') ? 'desc' : 'asc';
    }
    $f['limit'] = (int)($r['limit'] ?? 5000);
    $docs = [];
    foreach (query_docs($pdo, $col, $f) as $row) $docs[] = ['id' => $row['id'], 'data' => (object)$row['data']];
    return ['docs' => $docs];
}

try {
    switch ($op) {
        case 'rev':
            out(200, ['ok' => true, 'rev' => current_rev($pdo)]);

        case 'tiletoken': {
            // The Dental Dashboard's tile code (TDC-Office-Plan CONTRACT §5b): status, show (to copy), new, or off.
            // A TILE_TOKEN in config.php wins and can't be changed from Setup.
            $do = (string)($req['do'] ?? 'status');
            $inCfg = defined('TILE_TOKEN') && strlen((string)TILE_TOKEN) >= 32;
            if ($do === 'new' || $do === 'off') {
                if ($inCfg) fail(409, 'in_config', 'The tile code is set in config.php on the server, so change it there.');
                secret_set($pdo, 'TILE_TOKEN', $do === 'new' ? bin2hex(random_bytes(32)) : '');
            } elseif ($do !== 'status' && $do !== 'show') fail(400, 'invalid_argument', 'Bad request.');
            $k = $inCfg ? (string)TILE_TOKEN : secret_get($pdo, 'TILE_TOKEN');
            $o = ['ok' => true, 'set' => $k !== '', 'source' => $inCfg ? 'config' : ($k !== '' ? 'setup' : '')];
            if ($do !== 'status' && $k !== '') $o['key'] = $k;
            out(200, $o);
        }

        case 'get':
            out(200, ['ok' => true] + read_get($pdo, $req) + ['rev' => current_rev($pdo)]);

        case 'query':
            out(200, ['ok' => true] + read_query($pdo, $req) + ['rev' => current_rev($pdo)]);

        case 'multi': {
            // Several reads in one request (one database connection instead of many).
            $reads = $req['reads'] ?? null;
            if (!is_array($reads) || count($reads) > 20) fail(400, 'invalid_argument', 'Bad read list.');
            $res = [];
            foreach ($reads as $r) {
                if (!is_array($r)) fail(400, 'invalid_argument', 'Bad read.');
                $res[] = (($r['kind'] ?? '') === 'get') ? read_get($pdo, $r) : read_query($pdo, $r);
            }
            out(200, ['ok' => true, 'results' => $res, 'rev' => current_rev($pdo)]);
        }

        case 'batch': {
            // Many writes in one request and one transaction (used by Import).
            $writes = $req['writes'] ?? null;
            if (!is_array($writes) || count($writes) === 0 || count($writes) > 200) fail(400, 'invalid_argument', 'Bad write list.');
            $pdo->beginTransaction();
            $rev = 0;
            foreach ($writes as $w) {
                if (!is_array($w)) fail(400, 'invalid_argument', 'Bad write.');
                $col = col_ok($w['col'] ?? null); $id = id_ok($w['id'] ?? null);
                switch ($w['op'] ?? '') {
                    case 'set':    $rev = save($pdo, $col, $id, data_ok($w['data'] ?? null), false); break;
                    case 'update': $cur = load($pdo, $col, $id);
                                   if ($cur === null) break;
                                   foreach (data_ok($w['data'] ?? null) as $k => $v) $cur[$k] = $v;
                                   $rev = save($pdo, $col, $id, $cur, false); break;
                    case 'delete': $rev = delete_doc($pdo, $col, $id, false); break;
                    default: fail(400, 'invalid_argument', 'Bad write.');
                }
            }
            $pdo->commit();
            out(200, ['ok' => true, 'count' => count($writes), 'rev' => $rev]);
        }

        case 'set': {
            $col = col_ok($req['col'] ?? null); $id = id_ok($req['id'] ?? null); $d = data_ok($req['data'] ?? null);
            out(200, ['ok' => true, 'rev' => save($pdo, $col, $id, $d)]);
        }

        case 'add': {
            $col = col_ok($req['col'] ?? null); $d = data_ok($req['data'] ?? null);
            $id = substr(bin2hex(random_bytes(10)), 0, 20);
            out(200, ['ok' => true, 'id' => $id, 'rev' => save($pdo, $col, $id, $d)]);
        }

        case 'update': {
            $col = col_ok($req['col'] ?? null); $id = id_ok($req['id'] ?? null); $patch = data_ok($req['data'] ?? null);
            $cur = load($pdo, $col, $id);
            if ($cur === null) fail(400, 'invalid_argument', 'That item no longer exists.');
            foreach ($patch as $k => $v) $cur[$k] = $v;   // top-level fields replace
            out(200, ['ok' => true, 'rev' => save($pdo, $col, $id, $cur)]);
        }

        case 'delete': {
            $col = col_ok($req['col'] ?? null); $id = id_ok($req['id'] ?? null);
            out(200, ['ok' => true, 'rev' => delete_doc($pdo, $col, $id)]);
        }

        default:
            fail(400, 'bad_request', 'Unknown operation.');
    }
} catch (Throwable $e) {
    if ($pdo->inTransaction()) $pdo->rollBack();
    if ($e instanceof TdcTooLarge) fail(400, 'invalid_argument', 'Document too large.');
    error_log('tdc api: ' . $e->getMessage());
    fail(503, 'unavailable', 'The server had a problem saving or loading. Try again.');
}
