import type { WorkingDocument } from "./document";

const storeName = "drafts";
type Draft = { owner: string; updated: number; doc: WorkingDocument };
export type Recoverable = { owner: string; name: string; updated: number };
const lockName = (owner: string) => "axis-editor-draft:" + owner;

function done(tx: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error ?? Error("草稿存储事务失败"));
  });
}

// Each window holds its own Web Lock until teardown. The browser releases
// it on process death. An atomic transfer makes a crashed draft belong to
// exactly one restoring window even when two recovery lists were open.
export async function startDraftSession() {
  const owner = crypto.randomUUID();
  let release!: () => void;
  const lifetime = new Promise<void>(resolve => { release = resolve; });
  await new Promise<void>((resolve, reject) => {
    navigator.locks.request(lockName(owner), async () => { resolve(); await lifetime; }).catch(reject);
  });
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("axis-editor-recovery", 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName, { keyPath: "owner" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).catch(error => { release(); throw error; });

  function change(record: WorkingDocument | null) {
    const tx = db.transaction(storeName, "readwrite", { durability: "strict" });
    const store = tx.objectStore(storeName);
    if (record) store.put({ owner, doc: record, updated: Date.now() } satisfies Draft);
    else store.delete(owner);
    return done(tx);
  }
  async function list(): Promise<Recoverable[]> {
    const tx = db.transaction(storeName);
    const all = tx.objectStore(storeName).getAll() as IDBRequest<Draft[]>;
    await done(tx);
    const items: Recoverable[] = [];
    for (const record of all.result) {
      if (record.owner === owner) continue;
      await navigator.locks.request(lockName(record.owner), { ifAvailable: true }, lock => {
        if (lock) items.push({ owner: record.owner, updated: record.updated, name: record.doc.file?.name ?? "未命名.md" });
      });
    }
    return items.sort((a, b) => b.updated - a.updated);
  }
  function recover(id: string, discard = false) {
    if (id === owner) return Promise.resolve(null);
    return navigator.locks.request(lockName(id), { ifAvailable: true }, async lock => {
      if (!lock) return null;
      const tx = db.transaction(storeName, "readwrite", { durability: "strict" });
      const store = tx.objectStore(storeName);
      const request = store.get(id) as IDBRequest<Draft | undefined>;
      request.onsuccess = () => {
        const record = request.result;
        if (!record) return;
        if (!discard) store.put({ ...record, owner });
        store.delete(id);
      };
      await done(tx);
      return request.result?.doc ?? null;
    });
  }
  return { change, list, recover, close() { db.close(); release(); } };
}
export type DraftSession = Awaited<ReturnType<typeof startDraftSession>>;
