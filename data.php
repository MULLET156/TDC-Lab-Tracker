<?php
/*
 * TDC Lab Tracker – all data access in one place.
 *
 * Every database call the app makes goes through this file: connecting, creating
 * the tables, and reading or writing them. api.php (the page), od-sync.php (Open
 * Dental sync) and tdc-tiles.php (Dashboard tiles) only call the functions here.
 * When the tracker moves off Hostinger (TDC-Office-Plan PLAN.md, phase 6), this is
 * the file to replace.
 *
 * What is stored, and why: README.md › "What this app stores, and why".
 *
 * This file is only included by the PHP files above; .htaccess blocks it from the web.
 */

declare(strict_types=1);

const TDC_MAX_DOC = 1048576;   // 1 MB per document

final class TdcTooLarge extends RuntimeException {}

/* ---------- connection and tables ---------- */

/**
 * Opens the database named in config.php. Shared hosting limits how many connections
 * can be open at once, so a busy moment is retried a few times.
 * Returns [PDO, driver]; throws the last error if it still can't connect.
 */
function tdc_connect(int $tries = 6): array {
    $last = null;
    for ($try = 0; $try < $tries; $try++) {
        if ($try > 0) usleep(random_int(150000, 350000) * $try);
        try {
            if (defined('DB_DRIVER') && DB_DRIVER === 'sqlite') {
                $pdo = new PDO('sqlite:' . DB_SQLITE_PATH); $driver = 'sqlite';
            } else {
                $pdo = new PDO('mysql:host=' . DB_HOST . ';dbname=' . DB_NAME . ';charset=utf8mb4', DB_USER, DB_PASS,
                    [PDO::ATTR_EMULATE_PREPARES => false]);
                $driver = 'mysql';
            }
            $pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
            $pdo->setAttribute(PDO::ATTR_DEFAULT_FETCH_MODE, PDO::FETCH_ASSOC);
            return [$pdo, $driver];
        } catch (Throwable $e) { $last = $e; }
    }
    throw $last ?? new RuntimeException('no database');
}
/* 1040 too many connections / 1203 max_user_connections: busy, not misconfigured */
function tdc_db_busy(Throwable $e): bool {
    return (bool)preg_match('/\b(1040|1203)\b|max_user_connections|Too many connections/i', $e->getMessage());
}

/** Creates every table the app uses, if missing. Safe to run on every request. */
function tdc_schema(PDO $pdo, string $driver): void {
    $cs = $driver === 'mysql' ? ' DEFAULT CHARSET=utf8mb4' : '';
    // Cases, labs, settings and photos, each stored as one JSON document.
    $pdo->exec("CREATE TABLE IF NOT EXISTS tdc_docs (
        col VARCHAR(32) NOT NULL,
        id VARCHAR(191) NOT NULL,
        data LONGTEXT NOT NULL,
        state_key VARCHAR(16) NULL,
        created_key BIGINT NULL,
        rev BIGINT NOT NULL DEFAULT 0,
        PRIMARY KEY (col, id)
    )$cs");
    // A counter that goes up on every change, so open pages know to refresh.
    $pdo->exec("CREATE TABLE IF NOT EXISTS tdc_meta (
        k VARCHAR(32) NOT NULL PRIMARY KEY,
        v BIGINT NOT NULL DEFAULT 0
    )$cs");
    // Sign-in cookies (only their hash is kept).
    $pdo->exec("CREATE TABLE IF NOT EXISTS tdc_tokens (
        token_hash CHAR(64) NOT NULL PRIMARY KEY,
        pw_fp CHAR(16) NOT NULL,
        expires BIGINT NOT NULL
    )$cs");
    // Codes made in Setup (the Dashboard tile code). The page's data calls can't read this table.
    $pdo->exec("CREATE TABLE IF NOT EXISTS tdc_secrets (
        name VARCHAR(32) NOT NULL PRIMARY KEY,
        value TEXT NOT NULL
    )$cs");
    // Wrong-password attempts per IP address, for 15 minutes.
    $pdo->exec("CREATE TABLE IF NOT EXISTS tdc_fails (
        ip VARCHAR(64) NOT NULL,
        ts BIGINT NOT NULL
    )$cs");
    // Open Dental sync: each signed request is accepted once.
    $pdo->exec("CREATE TABLE IF NOT EXISTS tdc_sync_seen (sig CHAR(64) NOT NULL PRIMARY KEY, ts BIGINT NOT NULL)$cs");
    // Dashboard tiles: request times, for the rate limit.
    $pdo->exec("CREATE TABLE IF NOT EXISTS tdc_tile_hits (ts BIGINT NOT NULL)$cs");
    // Indexes: ignore "already exists" so this stays safe to run every time.
    foreach (['CREATE INDEX tdc_docs_state ON tdc_docs (col, state_key)',
              'CREATE INDEX tdc_docs_created ON tdc_docs (col, created_key)',
              'CREATE INDEX tdc_fails_ip ON tdc_fails (ip, ts)'] as $sql) {
        try { $pdo->exec($sql); } catch (Throwable $e) { /* exists */ }
    }
    $has = $pdo->query("SELECT COUNT(*) AS n FROM tdc_meta WHERE k = 'rev'")->fetch();
    if ((int)$has['n'] === 0) $pdo->exec("INSERT INTO tdc_meta (k, v) VALUES ('rev', 0)");
}

/* ---------- documents (cases, labs, settings, photos) ---------- */

function enc(array $d): string {
    $j = json_encode((object)$d, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    if ($j === false || strlen($j) > TDC_MAX_DOC) throw new TdcTooLarge('Document too large.');
    return $j;
}
function state_key(array $d): ?string { return (isset($d['state']) && is_string($d['state'])) ? substr($d['state'], 0, 16) : null; }
function created_key(array $d): ?int { return (isset($d['createdAt']) && is_numeric($d['createdAt'])) ? (int)$d['createdAt'] : null; }

function bump(PDO $pdo): int {
    $pdo->exec("UPDATE tdc_meta SET v = v + 1 WHERE k = 'rev'");
    return (int)$pdo->query("SELECT v FROM tdc_meta WHERE k = 'rev'")->fetch()['v'];
}
function current_rev(PDO $pdo): int { return (int)$pdo->query("SELECT v FROM tdc_meta WHERE k = 'rev'")->fetch()['v']; }

function load(PDO $pdo, string $col, string $id): ?array {
    $st = $pdo->prepare('SELECT data FROM tdc_docs WHERE col = ? AND id = ?');
    $st->execute([$col, $id]);
    $r = $st->fetch();
    return $r ? (json_decode($r['data'], true) ?: []) : null;
}

/** Writes one document. $own = its own transaction (false when the caller already has one). */
function save(PDO $pdo, string $col, string $id, array $d, bool $own = true): int {
    $j = enc($d);
    $write = function () use ($pdo, $col, $id, $d, $j): int {
        $rev = bump($pdo);
        $st = $pdo->prepare('SELECT COUNT(*) AS n FROM tdc_docs WHERE col = ? AND id = ?');
        $st->execute([$col, $id]);
        if ((int)$st->fetch()['n'] > 0) {
            $pdo->prepare('UPDATE tdc_docs SET data = ?, state_key = ?, created_key = ?, rev = ? WHERE col = ? AND id = ?')
                ->execute([$j, state_key($d), created_key($d), $rev, $col, $id]);
        } else {
            $pdo->prepare('INSERT INTO tdc_docs (col, id, data, state_key, created_key, rev) VALUES (?, ?, ?, ?, ?, ?)')
                ->execute([$col, $id, $j, state_key($d), created_key($d), $rev]);
        }
        return $rev;
    };
    if (!$own) return $write();
    $pdo->beginTransaction();
    try { $rev = $write(); $pdo->commit(); return $rev; }
    catch (Throwable $e) { $pdo->rollBack(); throw $e; }
}

/** Deletes one document. $own = its own transaction. */
function delete_doc(PDO $pdo, string $col, string $id, bool $own = true): int {
    if ($own) $pdo->beginTransaction();
    try {
        $rev = bump($pdo);
        $pdo->prepare('DELETE FROM tdc_docs WHERE col = ? AND id = ?')->execute([$col, $id]);
        if ($own) $pdo->commit();
        return $rev;
    } catch (Throwable $e) { if ($own && $pdo->inTransaction()) $pdo->rollBack(); throw $e; }
}

/** Every document in a collection, optionally only ids starting with $prefix: [id => data]. */
function all_docs(PDO $pdo, string $col, string $prefix = ''): array {
    $sql = 'SELECT id, data FROM tdc_docs WHERE col = ?'; $args = [$col];
    if ($prefix !== '') { $sql .= ' AND id LIKE ?'; $args[] = $prefix . '%'; }
    $st = $pdo->prepare($sql); $st->execute($args);
    $docs = [];
    foreach ($st->fetchAll() as $r) $docs[$r['id']] = json_decode($r['data'], true) ?: [];
    return $docs;
}

/**
 * Filtered read, for the page's queries and the tiles. Callers validate their input first.
 *   $f['idPrefix']  ids starting with this (a case's photos: "<case id>~")
 *   $f['states']    only these case states;  $f['notStates']  all but these (no state counts as "all but")
 *   $f['order']     'asc' | 'desc' by createdAt, else by id;  $f['limit']  1–5000
 * Returns a list of [id, data].
 */
function query_docs(PDO $pdo, string $col, array $f = []): array {
    $sql = 'SELECT id, data FROM tdc_docs WHERE col = ?'; $args = [$col];
    if (isset($f['idPrefix'])) { $sql .= ' AND id LIKE ?'; $args[] = $f['idPrefix'] . '%'; }
    if (!empty($f['states'])) {
        $sql .= ' AND state_key IN (' . implode(',', array_fill(0, count($f['states']), '?')) . ')';
        array_push($args, ...array_values($f['states']));
    }
    if (!empty($f['notStates'])) {
        $sql .= ' AND (state_key IS NULL OR state_key NOT IN (' . implode(',', array_fill(0, count($f['notStates']), '?')) . '))';
        array_push($args, ...array_values($f['notStates']));
    }
    $o = $f['order'] ?? null;
    $sql .= ($o === 'asc' || $o === 'desc') ? ' ORDER BY created_key ' . strtoupper($o) . ', id' : ' ORDER BY id';
    $sql .= ' LIMIT ' . max(1, min(5000, (int)($f['limit'] ?? 5000)));
    $st = $pdo->prepare($sql); $st->execute($args);
    $out = [];
    foreach ($st->fetchAll() as $row) $out[] = ['id' => $row['id'], 'data' => json_decode($row['data'], true) ?: []];
    return $out;
}

/* ---------- sign-in ---------- */

function token_valid(PDO $pdo, string $hash, string $pwfp): bool {
    $st = $pdo->prepare('SELECT pw_fp, expires FROM tdc_tokens WHERE token_hash = ?');
    $st->execute([$hash]);
    $row = $st->fetch();
    return $row && $row['pw_fp'] === $pwfp && (int)$row['expires'] > time();
}
function token_add(PDO $pdo, string $hash, string $pwfp, int $expires): void {
    $pdo->prepare('DELETE FROM tdc_tokens WHERE expires < ?')->execute([time()]);
    $pdo->prepare('INSERT INTO tdc_tokens (token_hash, pw_fp, expires) VALUES (?, ?, ?)')->execute([$hash, $pwfp, $expires]);
}
function token_delete(PDO $pdo, string $hash): void {
    $pdo->prepare('DELETE FROM tdc_tokens WHERE token_hash = ?')->execute([$hash]);
}
/** Wrong passwords from this IP in the last $window seconds (older ones are cleared). */
function fails_count(PDO $pdo, string $ip, int $window): int {
    $pdo->prepare('DELETE FROM tdc_fails WHERE ts < ?')->execute([time() - $window]);
    $st = $pdo->prepare('SELECT COUNT(*) AS n FROM tdc_fails WHERE ip = ?');
    $st->execute([$ip]);
    return (int)$st->fetch()['n'];
}
function fail_add(PDO $pdo, string $ip): void {
    $pdo->prepare('INSERT INTO tdc_fails (ip, ts) VALUES (?, ?)')->execute([$ip, time()]);
}

/* ---------- codes kept on the server (Dashboard tile code) ---------- */

function secret_get(PDO $pdo, string $name): string {
    $st = $pdo->prepare('SELECT value FROM tdc_secrets WHERE name = ?');
    $st->execute([$name]);
    $r = $st->fetch();
    return $r ? (string)$r['value'] : '';
}
/** Sets a code, or removes it when $value is ''. */
function secret_set(PDO $pdo, string $name, string $value): void {
    $pdo->prepare('DELETE FROM tdc_secrets WHERE name = ?')->execute([$name]);
    if ($value !== '') $pdo->prepare('INSERT INTO tdc_secrets (name, value) VALUES (?, ?)')->execute([$name, $value]);
}

/* ---------- Open Dental sync: replay guard ---------- */

/** Records a signed request; throws if the same signature was already seen. */
function sync_seen_once(PDO $pdo, string $sig, int $window): void {
    $pdo->prepare('DELETE FROM tdc_sync_seen WHERE ts < ?')->execute([time() - 2 * $window]);
    $pdo->prepare('INSERT INTO tdc_sync_seen (sig, ts) VALUES (?, ?)')->execute([$sig, time()]);
}

/* ---------- Dashboard tiles: rate limit ---------- */

/** Counts requests in the last $window seconds and records this one. Returns the count before this one. */
function tile_hit(PDO $pdo, int $window): int {
    $now = time();
    $pdo->prepare('DELETE FROM tdc_tile_hits WHERE ts < ?')->execute([$now - $window]);
    $n = (int)$pdo->query('SELECT COUNT(*) AS n FROM tdc_tile_hits')->fetch()['n'];
    $pdo->prepare('INSERT INTO tdc_tile_hits (ts) VALUES (?)')->execute([$now]);
    return $n;
}
