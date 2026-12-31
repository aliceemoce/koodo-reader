import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const stores = new Map<string, Map<string, any>>();
  const chaptersByBook = new Map<string, { label: string; text: string }[]>();
  const getCalls: string[] = [];
  return { stores, chaptersByBook, getCalls };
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

vi.mock("./extract", () => ({
  getBookIndexSignature: (book: any) =>
    `sig:${book.key}:${book.size || 0}:${book.format}`,
  getIndexedBookChapters: async (book: any) => {
    mocks.getCalls.push(book.key);
    return {
      chapters: mocks.chaptersByBook.get(book.key) || [],
      fromIndex: false,
    };
  },
  isUnsupportedKeywordSearchBook: (book: any) =>
    String(book.format || "").toUpperCase() === "CBZ",
}));

import { ensureUnifiedCorpus, loadCorpusManifest } from "./corpus";
import { runKeywordSearch } from "./engine";
import { KeywordSearchBook } from "./types";

const makeBook = (key: string, name: string, format = "TXT"): KeywordSearchBook => ({
  key,
  name,
  author: "作者",
  format,
  size: 100,
});

describe("unified corpus engine", () => {
  beforeEach(() => {
    mocks.stores.forEach((store) => store.clear());
    mocks.chaptersByBook.clear();
    mocks.getCalls.length = 0;
  });

  it("builds corpus once and reuses it across searches without per-book reads", async () => {
    const books = [
      makeBook("b1", "双关键词书"),
      makeBook("b2", "单关键词书"),
      makeBook("b3", "无关书"),
    ];
    mocks.chaptersByBook.set("b1", [
      { label: "第一章", text: "齁 ".repeat(30) + "玉足出现" },
    ]);
    mocks.chaptersByBook.set("b2", [{ label: "正文", text: "只有齁 ".repeat(5) }]);
    mocks.chaptersByBook.set("b3", [{ label: "正文", text: "完全无关" }]);

    const first = await runKeywordSearch({
      books,
      keywords: ["齁", "玉足"],
      matchMode: "any",
    });
    expect(first.cancelled).toBe(false);
    expect(first.results.map((item) => item.bookKey)).toEqual(["b1", "b2"]);
    expect(first.results[0].keywordHits).toEqual({ 齁: 30, 玉足: 1 });
    expect(first.results[0].snippets.length).toBeGreaterThan(3);
    expect(first.stats.scannedBooks).toBe(3);
    expect(first.stats.matchedBooks).toBe(2);
    expect(new Set(mocks.getCalls)).toEqual(new Set(["b1", "b2", "b3"]));

    const callsAfterFirst = mocks.getCalls.length;
    const second = await runKeywordSearch({
      books,
      keywords: ["齁"],
      matchMode: "any",
    });
    expect(second.results.map((item) => item.bookKey)).toEqual(["b1", "b2"]);
    expect(second.results[0].totalHits).toBe(30);
    // 第二次搜索只读统一语料分片，不再逐本读取/解析书籍索引
    expect(mocks.getCalls.length).toBe(callsAfterFirst);

    const allMode = await runKeywordSearch({
      books,
      keywords: ["齁", "玉足"],
      matchMode: "all",
    });
    expect(allMode.results.map((item) => item.bookKey)).toEqual(["b1"]);
    // 保存结果按关键词本身归属：即使组合搜索是全部命中，每个关键词仍拿到
    // 自己独立命中的全部书籍，而不是只保留同时命中的那本。
    const ho = allMode.keywordResults.find((item) => item.keywords[0] === "齁")!;
    const jade = allMode.keywordResults.find((item) => item.keywords[0] === "玉足")!;
    expect(ho.results.map((item) => item.bookKey)).toEqual(["b1", "b2"]);
    expect(ho.stats.totalHits).toBe(35);
    expect(jade.results.map((item) => item.bookKey)).toEqual(["b1"]);
    expect(jade.stats.totalHits).toBe(1);
  });

  it("skips unsupported formats without reading them and counts them", async () => {
    const books = [makeBook("b1", "正常书"), makeBook("b2", "漫画", "CBZ")];
    mocks.chaptersByBook.set("b1", [{ label: "正文", text: "齁" }]);
    const result = await runKeywordSearch({
      books,
      keywords: ["齁"],
      matchMode: "any",
    });
    expect(result.results.map((item) => item.bookKey)).toEqual(["b1"]);
    expect(result.stats.skippedBooks).toBe(1);
    expect(result.stats.skippedFormats.CBZ).toBe(1);
    expect(mocks.getCalls).toEqual(["b1"]);
  });

  it("resumes an interrupted corpus build from completed books", async () => {
    const books = [makeBook("b1", "书1"), makeBook("b2", "书2"), makeBook("b3", "书3")];
    ["b1", "b2", "b3"].forEach((key) => {
      mocks.chaptersByBook.set(key, [{ label: "正文", text: `${key} 齁 齁` }]);
    });
    let cancel = false;
    const interrupted = await ensureUnifiedCorpus({
      books,
      onProgress: (progress) => {
        if (progress.current >= 1) cancel = true;
      },
      shouldCancel: () => cancel,
    });
    expect(interrupted.cancelled).toBe(true);
    const manifestAfterInterrupt = await loadCorpusManifest();
    expect(Object.keys(manifestAfterInterrupt?.books || {})).toEqual(["b1"]);
    expect(manifestAfterInterrupt?.shardCount).toBe(1);

    const resumed = await runKeywordSearch({
      books,
      keywords: ["齁"],
      matchMode: "any",
    });
    expect(resumed.cancelled).toBe(false);
    expect(resumed.results.map((item) => item.bookKey)).toEqual(["b1", "b2", "b3"]);
    expect(resumed.results.every((item) => item.totalHits === 2)).toBe(true);
    const finalManifest = await loadCorpusManifest();
    expect(Object.keys(finalManifest?.books || {}).sort()).toEqual(["b1", "b2", "b3"]);
  });

  it("counts books missing from the corpus manifest as unindexed instead of skipped", async () => {
    const books = [makeBook("b1", "书1"), makeBook("b2", "书2"), makeBook("b3", "书3")];
    ["b1", "b2", "b3"].forEach((key) => {
      mocks.chaptersByBook.set(key, [{ label: "正文", text: `${key} 齁 齁` }]);
    });
    let cancel = false;
    const interrupted = await ensureUnifiedCorpus({
      books,
      onProgress: (progress) => {
        if (progress.current >= 1) cancel = true;
      },
      shouldCancel: () => cancel,
    });
    expect(interrupted.cancelled).toBe(true);

    const stopped = await runKeywordSearch({
      books,
      keywords: ["齁"],
      matchMode: "any",
      shouldCancel: () => true,
    });
    expect(stopped.cancelled).toBe(true);
    expect(stopped.results).toEqual([]);
    expect(stopped.stats.scannedBooks).toBe(1);
    expect(stopped.stats.unindexedBooks).toBe(2);
    expect(stopped.stats.skippedBooks).toBe(0);
  });
});
