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
  saveCombinedKeywordSearch,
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

  it("drops empty ghost records that never scanned anything", async () => {
    const savedStore = mocks.stores.get(
      "koodo-reader-keyword-search-saved/saved_results"
    )!;
    for (const keyword of ["齁齁", "玉足", "嫩足"]) {
      savedStore.set(`ghost-${keyword}`, {
        ...makePayload([keyword]),
        id: `ghost-${keyword}`,
        createdAt: 100,
        updatedAt: 100,
        completed: false,
        stats: {
          totalBooks: 30525,
          scannedBooks: 0,
          matchedBooks: 0,
          totalHits: 0,
          skippedBooks: 0,
          skippedFormats: {},
        },
      });
    }
    savedStore.set("good", {
      ...makePayload(["齁"], [makeHit("b1", { 齁: 9 })]),
      id: "good",
      createdAt: 200,
      updatedAt: 200,
      completed: true,
    });
    const list = await listSavedKeywordSearches();
    expect(list.map((item) => item.id)).toEqual(["good"]);
    expect(Array.from(savedStore.keys())).toEqual(["good"]);
  });

  it("does not overwrite existing hits with an empty initial search snapshot", async () => {
    await saveKeywordSearchMany([
      makePayload(["齁"], [makeHit("b1", { 齁: 9 })]),
    ], { updatedAt: 100, completed: true });
    const initial = await saveKeywordSearchMany([
      {
        ...makePayload(["齁", "玉足"]),
        stats: {
          totalBooks: 3,
          scannedBooks: 0,
          matchedBooks: 0,
          totalHits: 0,
          skippedBooks: 0,
          skippedFormats: {},
        },
      },
    ], { updatedAt: 200, completed: false });
    expect(initial).toEqual([]);
    const list = await listSavedKeywordSearches();
    expect(list).toHaveLength(1);
    expect(list[0].keywords).toEqual(["齁"]);
    expect(list[0].stats.totalHits).toBe(9);
  });

  it("keeps a saved multi-keyword combination alongside per-keyword records", async () => {
    const combined = makePayload(["齁", "玉足"], [
      makeHit("b1", { 齁: 2, 玉足: 3 }, [
        { keyword: "齁", text: "齁 text" },
        { keyword: "玉足", text: "玉足 text" },
      ]),
    ]);
    const combo = await saveCombinedKeywordSearch(combined, {
      updatedAt: 150,
      completed: true,
    });
    expect(combo?.kind).toBe("combination");
    expect(combo?.keywords).toEqual(["齁", "玉足"]);
    await saveKeywordSearchMany(
      [makePayload(["齁"], [makeHit("b1", { 齁: 2 })]), makePayload(["玉足"], [makeHit("b1", { 玉足: 3 })])],
      { updatedAt: 100, completed: true }
    );
    const list = await listSavedKeywordSearches();
    expect(list).toHaveLength(3);
    const savedCombo = list.find((item) => item.kind === "combination")!;
    expect(savedCombo.matchMode).toBe("all");
    expect(savedCombo.stats.matchedBooks).toBe(1);
    expect(savedCombo.stats.totalHits).toBe(5);
    expect(savedCombo.results[0].matchedKeywords.sort()).toEqual(["玉足", "齁"].sort());
    expect(list.filter((item) => item.kind === "keyword")).toHaveLength(2);
  });

  it("reuses the same combination record and separates all/any modes", async () => {
    const allPayload = makePayload(["齁", "玉足"], [makeHit("b1", { 齁: 2, 玉足: 3 })]);
    const first = await saveCombinedKeywordSearch(allPayload, {
      updatedAt: 100,
      completed: true,
    });
    const again = await saveCombinedKeywordSearch(allPayload, {
      updatedAt: 200,
      completed: true,
    });
    expect(again?.id).toBe(first?.id);
    const anyPayload = { ...allPayload, matchMode: "any" as const };
    await saveCombinedKeywordSearch(anyPayload, {
      updatedAt: 300,
      completed: true,
    });
    const list = await listSavedKeywordSearches();
    const combos = list.filter((item) => item.kind === "combination");
    expect(combos).toHaveLength(2);
    expect(combos.map((item) => item.matchMode).sort()).toEqual(["all", "any"]);
    expect(combos.find((item) => item.matchMode === "all")?.id).toBe(first?.id);
  });

  it("does not clear a saved combination with an empty partial snapshot", async () => {
    const payload = makePayload(["齁", "玉足"], [makeHit("b1", { 齁: 2, 玉足: 3 })]);
    const saved = await saveCombinedKeywordSearch(payload, {
      updatedAt: 100,
      completed: true,
    });
    const empty = await saveCombinedKeywordSearch(
      {
        ...payload,
        results: [],
        stats: {
          ...payload.stats,
          scannedBooks: 1,
          matchedBooks: 0,
          totalHits: 0,
        },
      },
      { updatedAt: 200, completed: false }
    );
    expect(empty).toBeNull();
    const list = await listSavedKeywordSearches();
    const combo = list.find((item) => item.id === saved?.id)!;
    expect(combo.stats.totalHits).toBe(5);
    expect(combo.results).toHaveLength(1);
  });
});
