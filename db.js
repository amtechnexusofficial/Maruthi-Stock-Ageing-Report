// Local snapshot store (IndexedDB) — stands in for the Neon API until the
// app is deployed. Snapshots are keyed by date; uploading the same date
// again replaces it.

const DB = (() => {
  const NAME = "maruti-ageing";
  const STORE = "snapshots";
  let _db = null;

  function open() {
    if (_db) return Promise.resolve(_db);
    return new Promise((resolve, reject) => {
      const rq = indexedDB.open(NAME, 1);
      rq.onupgradeneeded = () => {
        if (!rq.result.objectStoreNames.contains(STORE))
          rq.result.createObjectStore(STORE, { keyPath: "date" });
      };
      rq.onsuccess = () => { _db = rq.result; resolve(_db); };
      rq.onerror = () => reject(rq.error);
    });
  }

  function wrap(rq) {
    return new Promise((resolve, reject) => {
      rq.onsuccess = () => resolve(rq.result);
      rq.onerror = () => reject(rq.error);
    });
  }

  function store(mode) {
    return open().then((db) => db.transaction(STORE, mode).objectStore(STORE));
  }

  return {
    // -> [{date, updatedAt, bands, rows, meta}, ...] oldest first
    async all() {
      const rows = await wrap((await store("readonly")).getAll());
      return (rows || []).sort((a, b) => (a.date < b.date ? -1 : 1));
    },
    // snap: {date, updatedAt, bands, rows, meta}
    async put(snap) { return wrap((await store("readwrite")).put(snap)); },
    async del(date) { return wrap((await store("readwrite")).delete(date)); },
  };
})();
