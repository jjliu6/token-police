// A small in-memory stand-in for IndexedDB, just large enough to exercise
// analytics-store.js in Node without adding a dependency.
//
// What it models faithfully, because the store relies on it:
// - values are structured-cloned in and out (no shared references);
// - keys are numbers, strings or arrays, ordered the way IndexedDB orders them;
// - transactions run one at a time in the order they were opened, and a
//   transaction commits once its requests have settled and none are pending;
// - abort() (and an unhandled request error) rolls the transaction back;
// - opening with a lower version than the stored one is a VersionError.
//
// Test hooks on the factory:
//   idb.failNext = { op: 'put', name: 'QuotaExceededError' }   one-shot failure
//   idb.hang = true                                            requests never settle
//   idb.openError = 'UnknownError'                             open() fails

function typeRank(k) {
  if (typeof k === 'number') return 1;
  if (typeof k === 'string') return 3;
  if (Array.isArray(k)) return 4;
  throw new Error('fake-idb: unsupported key ' + String(k));
}

export function cmpKeys(a, b) {
  const ra = typeRank(a);
  const rb = typeRank(b);
  if (ra !== rb) return ra < rb ? -1 : 1;
  if (ra === 4) {
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) {
      const c = cmpKeys(a[i], b[i]);
      if (c) return c;
    }
    return a.length === b.length ? 0 : (a.length < b.length ? -1 : 1);
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

export class FakeKeyRange {
  constructor(lower, upper, lowerOpen, upperOpen) {
    this.lower = lower; this.upper = upper; this.lowerOpen = !!lowerOpen; this.upperOpen = !!upperOpen;
  }
  static bound(lower, upper, lowerOpen, upperOpen) { return new FakeKeyRange(lower, upper, lowerOpen, upperOpen); }
  static upperBound(upper, open) { return new FakeKeyRange(undefined, upper, false, open); }
  static lowerBound(lower, open) { return new FakeKeyRange(lower, undefined, open, false); }
  static only(key) { return new FakeKeyRange(key, key, false, false); }
  includes(key) {
    if (this.lower !== undefined) {
      const c = cmpKeys(key, this.lower);
      if (c < 0 || (c === 0 && this.lowerOpen)) return false;
    }
    if (this.upper !== undefined) {
      const c = cmpKeys(key, this.upper);
      if (c > 0 || (c === 0 && this.upperOpen)) return false;
    }
    return true;
  }
}

function named(name, message) {
  const e = new Error(message || name);
  e.name = name;
  return e;
}

const keyString = (k) => JSON.stringify(k);

export function createFakeIndexedDB() {
  const databases = new Map(); // name → { version, stores: Map(name → { keyPath, rows: Map(keyString → {key, value}) }) }
  const queues = new Map(); // name → transactions waiting their turn
  const factory = { failNext: null, hang: false, openError: null, IDBKeyRange: FakeKeyRange, stats: { puts: 0, gets: 0, getAlls: 0, deletes: 0 } };

  function pump(name) {
    const q = queues.get(name) || [];
    while (q.length && q[0].finished) q.shift();
    if (q.length && !q[0].active) q[0].activate();
  }

  function makeTx(dbRec, name, storeNames, mode) {
    const tx = {
      mode, error: null, oncomplete: null, onabort: null, onerror: null,
      active: false, finished: false, pending: 0, waiting: [], snapshots: new Map(), checkScheduled: false,
      activate() {
        tx.active = true;
        const w = tx.waiting; tx.waiting = [];
        w.forEach((fn) => fn());
        tx.scheduleCheck();
      },
      scheduleCheck() {
        if (tx.checkScheduled || tx.finished) return;
        tx.checkScheduled = true;
        setImmediate(() => {
          tx.checkScheduled = false;
          if (tx.finished || !tx.active || factory.hang) return;
          if (tx.pending === 0 && tx.waiting.length === 0) tx.finish(true);
        });
      },
      finish(ok) {
        if (tx.finished) return;
        tx.finished = true;
        if (!ok) tx.snapshots.forEach((rows, storeName) => { dbRec.stores.get(storeName).rows = rows; });
        setImmediate(() => {
          if (ok) { if (tx.oncomplete) tx.oncomplete(); } else if (tx.onabort) tx.onabort();
          pump(name);
        });
      },
      abort() {
        if (tx.finished) return;
        if (!tx.error) tx.error = named('AbortError');
        tx.finish(false);
      },
      objectStore(storeName) {
        if (storeNames.indexOf(storeName) < 0) throw named('NotFoundError', 'store not in transaction: ' + storeName);
        const store = dbRec.stores.get(storeName);
        if (!store) throw named('NotFoundError', 'no such store: ' + storeName);
        const touch = () => {
          if (mode !== 'readwrite') throw named('ReadOnlyError');
          if (!tx.snapshots.has(storeName)) tx.snapshots.set(storeName, new Map(store.rows));
        };
        const keyOf = (value) => (Array.isArray(store.keyPath) ? store.keyPath.map((p) => value[p]) : value[store.keyPath]);
        const request = (op, work) => {
          const req = { result: undefined, error: null, onsuccess: null, onerror: null };
          if (tx.finished) throw named('TransactionInactiveError');
          tx.pending += 1;
          const run = () => {
            setImmediate(() => {
              if (factory.hang) return;
              if (tx.finished) return;
              const fail = factory.failNext && factory.failNext.op === op ? factory.failNext : null;
              if (fail) factory.failNext = null;
              try {
                if (fail) throw named(fail.name || 'UnknownError');
                req.result = work();
                tx.pending -= 1;
                if (req.onsuccess) req.onsuccess({ target: req });
              } catch (err) {
                req.error = err;
                tx.pending -= 1;
                tx.error = err;
                if (req.onerror) req.onerror({ target: req });
                tx.finish(false);
                return;
              }
              tx.scheduleCheck();
            });
          };
          if (tx.active) run(); else tx.waiting.push(run);
          return req;
        };
        return {
          get(key) {
            return request('get', () => {
              factory.stats.gets += 1;
              const row = store.rows.get(keyString(key));
              return row ? structuredClone(row.value) : undefined;
            });
          },
          put(value) {
            const copy = structuredClone(value);
            const key = keyOf(copy);
            typeRank(key);
            return request('put', () => {
              factory.stats.puts += 1;
              touch();
              store.rows.set(keyString(key), { key, value: copy });
              return key;
            });
          },
          delete(keyOrRange) {
            return request('delete', () => {
              factory.stats.deletes += 1;
              touch();
              if (keyOrRange instanceof FakeKeyRange) {
                Array.from(store.rows.entries()).forEach(([ks, row]) => { if (keyOrRange.includes(row.key)) store.rows.delete(ks); });
              } else store.rows.delete(keyString(keyOrRange));
              return undefined;
            });
          },
          clear() {
            return request('clear', () => { touch(); store.rows = new Map(); return undefined; });
          },
          getAll(range) {
            return request('getAll', () => {
              factory.stats.getAlls += 1;
              const rows = Array.from(store.rows.values()).filter((row) => !range || range.includes(row.key));
              rows.sort((a, b) => cmpKeys(a.key, b.key));
              return rows.map((row) => structuredClone(row.value));
            });
          },
          getAllKeys(range) {
            return request('getAllKeys', () => {
              const rows = Array.from(store.rows.values()).filter((row) => !range || range.includes(row.key));
              rows.sort((a, b) => cmpKeys(a.key, b.key));
              return rows.map((row) => structuredClone(row.key));
            });
          },
          count() { return request('count', () => store.rows.size); },
        };
      },
    };
    return tx;
  }

  factory.open = (name, version) => {
    const req = { result: null, error: null, onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null };
    setImmediate(() => {
      if (factory.hang) return;
      if (factory.openError) {
        req.error = named(factory.openError);
        if (req.onerror) req.onerror({ target: req });
        return;
      }
      let rec = databases.get(name);
      const oldVersion = rec ? rec.version : 0;
      if (rec && version < rec.version) {
        req.error = named('VersionError');
        if (req.onerror) req.onerror({ target: req });
        return;
      }
      if (!rec) { rec = { version: 0, stores: new Map() }; databases.set(name, rec); }
      if (!queues.has(name)) queues.set(name, []);
      const db = {
        name,
        get version() { return rec.version; },
        onversionchange: null, onclose: null, closed: false,
        objectStoreNames: { contains: (n) => rec.stores.has(n) },
        createObjectStore(storeName, opts) {
          rec.stores.set(storeName, { keyPath: opts.keyPath, rows: new Map() });
          return {};
        },
        transaction(storeNames, mode) {
          if (db.closed) throw named('InvalidStateError', 'database connection is closed');
          const list = Array.isArray(storeNames) ? storeNames : [storeNames];
          const tx = makeTx(rec, name, list, mode || 'readonly');
          queues.get(name).push(tx);
          pump(name);
          return tx;
        },
        close() { db.closed = true; },
      };
      rec.connections = (rec.connections || []).filter((c) => !c.closed);
      rec.connections.push(db);
      if (version > oldVersion) {
        rec.version = version;
        req.result = db;
        if (req.onupgradeneeded) req.onupgradeneeded({ oldVersion, newVersion: version, target: req });
      }
      req.result = db;
      if (req.onsuccess) req.onsuccess({ target: req });
    });
    return req;
  };

  factory.deleteDatabase = (name) => {
    const req = { result: undefined, error: null, onsuccess: null, onerror: null, onblocked: null };
    setImmediate(() => {
      const rec = databases.get(name);
      if (rec) (rec.connections || []).forEach((c) => { if (!c.closed && c.onversionchange) c.onversionchange({}); });
      databases.delete(name);
      queues.delete(name);
      if (req.onsuccess) req.onsuccess({ target: req });
    });
    return req;
  };

  // Test helpers (not part of IndexedDB).
  factory.rawStore = (name, storeName) => {
    const rec = databases.get(name);
    return rec && rec.stores.get(storeName) ? rec.stores.get(storeName).rows : null;
  };
  factory.setVersion = (name, version) => { const rec = databases.get(name); if (rec) rec.version = version; };
  return factory;
}
