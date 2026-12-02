import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startDraftSession, type DraftSession } from "./drafts";
import type { WorkingDocument } from "./document";

const sessions: DraftSession[] = [];
beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  const held = new Set<string>();
  Object.defineProperty(navigator, "locks", { configurable: true, value: {
    async request(name: string, options: object | ((lock: object) => unknown), callback?: (lock: object | null) => unknown) {
      const handle = typeof options === "function" ? options : callback!;
      if (held.has(name)) return callback!(null);
      held.add(name);
      try { return await handle({ name }); } finally { held.delete(name); }
    },
  } });
});
afterEach(() => {
  for (const session of sessions.splice(0)) session.close();
  Reflect.deleteProperty(navigator, "locks");
  vi.unstubAllGlobals();
});
async function windowSession() {
  const session = await startDraftSession();
  sessions.push(session);
  return session;
}
const doc = (content: string): WorkingDocument => ({ file: null, body: { mode: "source", content } });

it("protects a live window, atomically transfers an abandoned draft once and isolates the other window", async () => {
  const original = await windowSession(), left = await windowSession(), right = await windowSession();
  await original.change(doc("尚未保存的正文"));
  await right.change(doc("另一个窗口"));
  expect(await left.list()).toEqual([]);
  original.close();
  const [item] = await left.list();
  expect(await right.list()).toEqual([item]);
  const recovered = await Promise.all([left.recover(item.owner), right.recover(item.owner)]);
  expect(recovered).toEqual([doc("尚未保存的正文"), null]);
  await left.change(null);
  right.close();
  const [other] = await left.list();
  expect(await left.recover(other.owner)).toEqual(doc("另一个窗口"));
});

it("persists the latest edit in write order and deletes only the selected abandoned draft", async () => {
  const a = await windowSession(), b = await windowSession();
  await Promise.all([a.change(doc("甲")), a.change(doc("乙"))]);
  a.close();
  const [item] = await b.list();
  expect(await b.recover(item.owner, true)).toEqual(doc("乙"));
  expect(await b.list()).toEqual([]);
});
