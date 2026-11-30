// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { expect, it } from "vitest";
import { openCloudAgentLocalStorage } from "./CloudAgentLocalStorage";
import { clearRetiredGatewayStorage } from "./RetiredGatewayStorage";

it("clears retired navigation pointers and retains pending drafts for all providers", async () => {
  const gateway = "ab".repeat(32);
  const personal = "personal-api-v1-openai";
  const keys = (binding: string) => [binding, `outbox-delivery-v1:${binding}`, `composer-v1:${binding}:new`];
  const db = await openCloudAgentLocalStorage();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("pending", "readwrite");
      for (const key of [...keys(gateway), ...keys(personal)]) tx.objectStore("pending").put("draft", key);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    for (const binding of [gateway, personal]) localStorage.setItem("hub-cloud-last:" + binding, "thread");
    localStorage.setItem("hub-handoff-selection:report", "selection");
    await clearRetiredGatewayStorage();
    await clearRetiredGatewayStorage();
    const remaining = await new Promise<IDBValidKey[]>((resolve, reject) => {
      const req = db.transaction("pending").objectStore("pending").getAllKeys();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    expect(remaining.sort()).toEqual([...keys(gateway), ...keys(personal)].sort());
    expect(localStorage.getItem("hub-cloud-last:" + personal)).toBe("thread");
    expect(localStorage.getItem("hub-cloud-last:" + gateway)).toBeNull();
    expect(localStorage.getItem("hub-handoff-selection:report")).toBeNull();
  } finally { db.close(); }
});
