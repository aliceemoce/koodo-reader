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
  listSavedKeywordSearches,
  saveKeywordSearch,
  saveKeywordSearchMany,
} from "./storage";
import { KeywordBookHit, KeywordSearchResultPayload } from "./types";

const makeHit = (
  bookKey: string,
  keywordHits: Record<string, number>,
  snippets: { keyword: string; text: string }[] = []
): KeywordBookHit => ({
  bookKey,
  bookName: `书-${bookKey}`,
  author: "",
  format: "TXT",
  totalHits: Object.values(keywordHits).reduce((sum, count) => sum + count, 0),
  keywordHits,
  matchedKeywords: Object.keys(keywordHits).filter((key) => keywordHits[key] > 0),
  snippets: snippets.map((snippet, index) => ({
    chapter: `第${index + 1}章`,
    text: snippet.text,
    keyword: snippet.keyword,
  })),
});

const makePayload = (
  keywords: string[],
  results: KeywordBookHit[] = []
): KeywordSearchResultPayload => ({
  query: keywords.join(" "),
  keywords,
  matchMode: "all",
  results,
  stats: {
    totalBooks: 3,
    scannedBooks: 3,
    matchedBooks: results.length,
    totalHits: results.reduce((sum, hit) => sum + hit.totalHits, 0),
    skippedBooks: 0,
    skippedFormats: {},
  },
});

describe("saved keyword search per-keyword records", () => {
  beforeEach(() => {
    mocks.stores.forEach((store) => store.clear());
  });

  it("saves multi-keyword search as one record per keyword itself", async () => {
    const records = await saveKeywordSearchMany([
      makePayload(["齁", "玉足"], [
        makeHit("b1", { 齁: 2, 玉足: 3 }),
        makeHit("b2", { 齁: 1, 玉足: 0 }),
      ]),
    ]);
    expect(records).toHaveLength(2);
    const list = await listSavedKeywordSearches();
    expect(list.map((item) => item.keywords[0]).sort()).toEqual(["玉足", "齁"].sort());
    const triple = list.find((item) => item.keywords[0] === "玉足")!;
    expect(triple.stats.matchedBooks).toBe(1);
    expect(triple.stats.totalHits).toBe(3);
    expect(triple.results[0].keywordHits).toEqual({ 玉足: 3 });
    const ho = list.find((item) => item.keywords[0] === "齁")!;
    expect(ho.stats.matchedBooks).toBe(2);
    expect(ho.stats.totalHits).toBe(3);
  });

  it("reuses the existing record for the same keyword instead of creating query records", async () => {
    const first = await saveKeywordSearch(makePayload(["齁"]), {
      id: "record-a",
      createdAt: 100,
      updatedAt: 100,
      completed: true,
    });
    expect(first.id).toBe("record-a");
    const records = await saveKeywordSearchMany([
      makePayload(["齁", "玉足"], [makeHit("b1", { 齁: 4, 玉足: 2 })]),
    ], { updatedAt: 200, completed: true });
    expect(records).toHaveLength(2);
    const list = await listSavedKeywordSearches();
    expect(list).toHaveLength(2);
    const ho = list.find((item) => item.keywords[0] === "齁")!;
    expect(ho.id).toBe("record-a");
    expect(ho.createdAt).toBe(100);
    expect(ho.stats.totalHits).toBe(4);
    expect(list.find((item) => item.keywords[0] === "玉足")?.stats.totalHits).toBe(2);
  });

  it("splits legacy multi-keyword records into per-keyword records on listing", async () => {
    const savedStore = mocks.stores.get(
      "koodo-reader-keyword-search-saved/saved_results"
    )!;
    savedStore.set("legacy-multi", {
      ...makePayload(["齁", "玉足"], [
        makeHit("b1", { 齁: 2, 玉足: 3 }, [
          { keyword: "齁", text: "齁 text" },
          { keyword: "玉足", text: "玉足 text" },
        ]),
      ]),
      id: "legacy-multi",
      createdAt: 100,
      updatedAt: 100,
      completed: true,
      identityKeywords: ["齁", "玉足"],
    });
    const list = await listSavedKeywordSearches();
    expect(list).toHaveLength(2);
    expect(Array.from(savedStore.keys()).sort()).toEqual(
      ["legacy-multi-kw-0", "legacy-multi-kw-1"].sort()
    );
    const ho = list.find((item) => item.keywords[0] === "齁")!;
    expect(ho.stats.totalHits).toBe(2);
    expect(ho.results[0].snippets.map((snippet) => snippet.text)).toEqual([
      "齁 text",
    ]);
    const jade = list.find((item) => item.keywords[0] === "玉足")!;
    expect(jade.stats.totalHits).toBe(3);
    expect(jade.results[0].snippets.map((snippet) => snippet.text)).toEqual([
      "玉足 text",
    ]);
  });

  it("collapses duplicate records of the same keyword keeping the newest", async () => {
    const savedStore = mocks.stores.get(
      "koodo-reader-keyword-search-saved/saved_results"
    )!;
    savedStore.set("old-a", {
      ...makePayload(["齁"]),
      id: "old-a",
      createdAt: 100,
      updatedAt: 100,
      completed: true,
    });
    savedStore.set("new-a", {
      ...makePayload(["齁"], [makeHit("b1", { 齁: 9 })]),
      id: "new-a",
      createdAt: 200,
      updatedAt: 200,
      completed: true,
    });
    const list = await listSavedKeywordSearches();
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe("new-a");
    expect(list[0].stats.totalHits).toBe(9);
    expect(Array.from(savedStore.keys())).toEqual(["new-a"]);
  });
});
