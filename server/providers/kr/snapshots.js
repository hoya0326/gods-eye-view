/**
 * Snapshot store (plan v0.3 sections 4.2 and 7.6): every refresh the shared
 * cache poller makes is kept as one row in a single SQLite file, so the
 * timeline replay (P1-4) has history to play once it is built.
 *
 *   snapshots(layer, fetched_at, status, count, items_json)
 *
 * A refresh whose status and items equal the layer's previous row is not
 * saved again. Rows older than the layer's retention are pruned once a day,
 * and the file size is checked then too (warning above 5 GB).
 *
 * Uses Node's built-in `node:sqlite`, so there is no new dependency.
 * Settings (server-only, .env):
 *   KR_SNAPSHOT_DB   file path, default .cache/kr/snapshots.db
 *   KR_SNAPSHOTS=off turns saving off
 */

import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const DAY_MS = 86_400_000;

/** Days kept per layer (plan 7.6); layers not listed keep DEFAULT_RETENTION_DAYS. */
export const KR_RETENTION_DAYS = Object.freeze({
  'kr-gwangju-bus': 7,
  'kr-lightning': 365,
  'kr-earthquake': 365,
  'kr-disaster': 365,
  'kr-honeypot': Infinity,
});
export const DEFAULT_RETENTION_DAYS = 90;
export const SNAPSHOT_WARN_BYTES = 5 * 1024 ** 3;
export const DEFAULT_SNAPSHOT_DB = '.cache/kr/snapshots.db';

/**
 * @param {object} [options]
 * @param {string} [options.path] SQLite file, or ':memory:'.
 * @param {Record<string, number>} [options.retentionDays]
 * @param {number} [options.warnBytes]
 * @param {() => number} [options.now]
 */
export function createSnapshotStore({
  path = DEFAULT_SNAPSHOT_DB,
  retentionDays = KR_RETENTION_DAYS,
  warnBytes = SNAPSHOT_WARN_BYTES,
  now = Date.now,
} = {}) {
  // Loaded only here, so the experimental-module warning appears only when saving is on.
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  if (path !== ':memory:')
    mkdirSync(dirname(resolve(path)), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE IF NOT EXISTS snapshots (
      layer TEXT NOT NULL,
      fetched_at INTEGER NOT NULL,
      status TEXT NOT NULL,
      count INTEGER NOT NULL,
      items_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS snapshots_layer_time ON snapshots (layer, fetched_at);
  `);
  const lastRow = db.prepare(
    'SELECT fetched_at, status, items_json FROM snapshots WHERE layer = ? ORDER BY fetched_at DESC LIMIT 1',
  );
  const insert = db.prepare(
    'INSERT INTO snapshots (layer, fetched_at, status, count, items_json) VALUES (?, ?, ?, ?, ?)',
  );
  const rowAt = db.prepare(
    'SELECT layer, fetched_at, status, count, items_json FROM snapshots WHERE layer = ? AND fetched_at <= ? ORDER BY fetched_at DESC LIMIT 1',
  );
  const layers = db.prepare('SELECT DISTINCT layer FROM snapshots');
  const deleteBefore = db.prepare(
    'DELETE FROM snapshots WHERE layer = ? AND fetched_at < ?',
  );
  const daysFor = (layer) => retentionDays[layer] ?? DEFAULT_RETENTION_DAYS;

  return {
    /**
     * Save one standard cache entry. False when it was never fetched, is
     * already saved, or equals the layer's previous row.
     */
    save(entry) {
      const fetchedAt = Date.parse(entry?.fetchedAt);
      if (!entry?.layer || !Number.isFinite(fetchedAt)) return false;
      const itemsJson = JSON.stringify(entry.items ?? []);
      const last = lastRow.get(entry.layer);
      if (
        last &&
        (last.fetched_at >= fetchedAt ||
          (last.status === entry.status && last.items_json === itemsJson))
      )
        return false;
      insert.run(
        entry.layer,
        fetchedAt,
        entry.status,
        entry.count ?? 0,
        itemsJson,
      );
      return true;
    },
    /** The layer's entry as it stood at `timeMs` (latest row at or before it), or null. */
    at(layer, timeMs) {
      const row = rowAt.get(layer, timeMs);
      if (!row) return null;
      return {
        layer: row.layer,
        status: row.status,
        fetchedAt: new Date(row.fetched_at).toISOString(),
        count: row.count,
        items: JSON.parse(row.items_json),
      };
    },
    /** Delete rows past each layer's retention; returns how many were deleted. */
    prune() {
      let deleted = 0;
      for (const { layer } of layers.all()) {
        const days = daysFor(layer);
        if (!Number.isFinite(days)) continue;
        deleted += Number(
          deleteBefore.run(layer, now() - days * DAY_MS).changes,
        );
      }
      const { page_count: pages } = db.prepare('PRAGMA page_count').get();
      const { page_size: pageSize } = db.prepare('PRAGMA page_size').get();
      if (pages * pageSize > warnBytes) {
        console.warn(
          `[kr-snapshots] ${path} is ${Math.round((pages * pageSize) / 1024 ** 2)} MB, over the ${Math.round(warnBytes / 1024 ** 2)} MB warning size`,
        );
      }
      return deleted;
    },
    close: () => db.close(),
  };
}

let shared;

/**
 * The one store every Korean poller saves to, opened on its first save (so a
 * server with no Korean source configured creates no file) and pruned daily.
 * Null when KR_SNAPSHOTS=off or the file cannot be opened: the live layers
 * then keep working without history.
 */
export function sharedSnapshotStore(env = process.env) {
  if (shared !== undefined) return shared;
  if (
    String(env.KR_SNAPSHOTS || '')
      .trim()
      .toLowerCase() === 'off'
  ) {
    return (shared = null);
  }
  try {
    shared = createSnapshotStore({
      path: String(env.KR_SNAPSHOT_DB || '').trim() || DEFAULT_SNAPSHOT_DB,
    });
    shared.prune();
    setInterval(() => {
      try {
        shared.prune();
      } catch (error) {
        console.warn(`[kr-snapshots] prune failed: ${error?.message || error}`);
      }
    }, DAY_MS).unref();
  } catch (error) {
    console.warn(`[kr-snapshots] saving off: ${error?.message || error}`);
    shared = null;
  }
  return shared;
}

/** Pass as a poller's `store`: saves into the shared store, opening it lazily. */
export const sharedSnapshots = Object.freeze({
  save: (entry) => sharedSnapshotStore()?.save(entry) ?? false,
});
