import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const stores = new Map<string, Map<string, any>>();
  return { stores };
});

vi.mock("localforage", () => ({
  default: {
    createInstance: ({ name, storeName }: { name: string; storeName: string }) => {
      const key = `${name}/${storeName}`;
      if (!mocks.stores.has(key)) mocks.stores.set(key, new Map());
      const store = mocks.stores.get(key)!;
      return {
        getItem: async (itemKey: string) =>
          store.has(itemKey) ? structuredClone(store.get(itemKey)) : null,
        setItem: async (itemKey: string, value: any) => {
          store.set(itemKey, structuredClone(value));
        },
        removeItem: async (itemKey: string) => {
          store.delete(itemKey);
        },
        keys: async () => Array.from(store.keys()),
        clear: async () => {
          store.clear();
        },
      };
    },
  },
}));

import {
  areKeywordQueriesRelated,
  listSavedKeywordSearches,
  saveKeywordSearch,
} from "./storage";
import { KeywordSearchResultPayload } from "./types";

const makePayload = (keywords: string[]): KeywordSearchResultPayload => ({
  query: keywords.join(" "),
  keywords,
  matchMode: "any",
  results: [],
  stats: {
    totalBooks: 1,
    scannedBooks: 1,
    matchedBooks: 0,
    totalHits: 0,
    skippedBooks: 0,
    skippedFormats: {},
  },
});

describe("saved keyword search identity merging", () => {
  beforeEach(() => {
    mocks.stores.forEach((store) => store.clear());
  });

  it("does not keep separate saved records for A and A+B", async () => {
    const single = await saveKeywordSearch(makePayload(["齁"]), {
      id: "record-a",
      createdAt: 100,
      updatedAt: 100,
      completed: true,
    });
    expect(single.id).toBe("record-a");
    const extended = await saveKeywordSearch(makePayload(["齁", "玉足"]), {
      completed: true,
    });
    expect(extended.id).toBe("record-a");
    const list = await listSavedKeywordSearches();
    expect(list).toHaveLength(1);
    expect(list[0].keywords).toEqual(["齁", "玉足"]);
  });

  it("merges a later single keyword search into the existing multi-keyword record", async () => {
    const multi = await saveKeywordSearch(makePayload(["齁", "玉足"]), {
      id: "record-multi",
      createdAt: 100,
      updatedAt: 100,
      completed: true,
    });
    expect(multi.id).toBe("record-multi");
    const single = await saveKeywordSearch(makePayload(["齁"]), {
      completed: true,
    });
    expect(single.id).toBe("record-multi");
    const list = await listSavedKeywordSearches();
    expect(list).toHaveLength(1);
    expect(list[0].keywords).toEqual(["齁"]);
  });

  it("collapses existing duplicate related records when listing", async () => {
    await saveKeywordSearch(makePayload(["齁"]), {
      id: "old-a",
      createdAt: 100,
      updatedAt: 100,
      completed: true,
    });
    // 绕过自动归并直接写入一条相关记录，模拟升级前已经保存的重复项
    const savedStore = mocks.stores.get("koodo-reader-keyword-search-saved/saved_results")!;
    savedStore.set("new-ab", {
      ...makePayload(["齁", "玉足"]),
      id: "new-ab",
      createdAt: 200,
      updatedAt: 200,
      completed: true,
    });
    const list = await listSavedKeywordSearches();
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe("new-ab");
    expect(areKeywordQueriesRelated(["齁"], ["齁", "玉足"])).toBe(true);
  });
});
