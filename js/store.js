// Saved pairs, kept locally in the browser's IndexedDB on this computer.
const DB = 'shade-scanner', STORE = 'pairs';

function open() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
function tx(mode, fn) {
  return open().then(db => new Promise((res, rej) => {
    const t = db.transaction(STORE, mode); const s = t.objectStore(STORE);
    const out = fn(s);
    t.oncomplete = () => res(out && 'result' in out ? out.result : out);
    t.onerror = () => rej(t.error);
  }));
}
export const savePair = pair => tx('readwrite', s => s.add({ ...pair, created: Date.now() }));
export const listPairs = () => tx('readonly', s => s.getAll());
export const deletePair = id => tx('readwrite', s => s.delete(id));
