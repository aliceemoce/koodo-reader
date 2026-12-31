import { describe, expect, it, vi } from "vitest";

vi.mock("localforage", () => ({
  default: {
    createInstance: () => ({
      getItem: async () => null,
      setItem: async () => undefined,
      clear: async () => undefined,
    }),
  },
}));
vi.mock("./extract", () => ({
  getBookIndexSignature: () => "sig",
  getIndexedBookChapters: async () => ({ chapters: [], fromIndex: false }),
  isUnsupportedKeywordSearchBook: () => false,
}));

import {
  packCorpusForTest,
  searchUnifiedCorpusShards,
} from "./corpus";
import { sortKeywordBookHits } from "./matcher";
import { KeywordSearchBook } from "./types";

const makeBook = (key: string, name: string): KeywordSearchBook => ({
  key,
  name,
  author: "测试作者",
  format: "TXT",
});

const units = Array.from({ length: 120 }, (_, index) => `第${index}段 齁 玉足 臀 淫水`);

describe("unified corpus search", () => {
  it("packs the same text identically whether in one book or many books", () => {
    const fullText = units.join("");
    const oneBook = makeBook("one", "一整本");
    const manyBooks = Array.from({ length: 40 }, (_, index) =>
      makeBook(`book-${index}`, `小书${index}`)
    );
    const generationMap = new Map<string, string>([
      ["one", "gen-one"],
      ...manyBooks.map((book) => [book.key, `gen-${book.key}`] as [string, string]),
    ]);

    const oneShards = packCorpusForTest(
      [{ book: oneBook, chapters: [{ label: "正文", text: fullText }] }],
      generationMap,
      1_000_000
    );
    const manyInputs = manyBooks.map((book, bookIndex) => ({
      book,
      chapters: [0, 1, 2].map((offset) => ({
        label: `第${bookIndex}-${offset}段`,
        text: units[bookIndex * 3 + offset],
      })),
    }));
    const manyShards = packCorpusForTest(
      manyInputs,
      generationMap,
      1_000_000
    );

    expect(oneShards.length).toBe(1);
    expect(manyShards.length).toBe(1);
    expect(manyShards[0].text).toBe(oneShards[0].text);
    const oneResult = searchUnifiedCorpusShards(
      oneShards,
      new Map([["one", "gen-one"]]),
      [oneBook],
      ["齁", "玉足"],
      "all"
    );
    const manyActive = new Map(
      manyBooks.map((book) => [book.key, `gen-${book.key}`] as [string, string])
    );
    const manyResult = searchUnifiedCorpusShards(
      manyShards,
      manyActive,
      manyBooks,
      ["齁", "玉足"],
      "all"
    );
    expect(manyResult.results.length).toBe(manyBooks.length);
    expect(manyResult.totalHits).toBe(oneResult.totalHits);
    expect(oneResult.results[0].keywordHits).toEqual({ 齁: 120, 玉足: 120 });
  });

  it("treats a text split across many books as one corpus with ranking", () => {
    const books = [
      makeBook("both", "双关键词书"),
      makeBook("single", "单关键词书"),
      makeBook("none", "无关键词书"),
    ];
    const gen = new Map([
      ["both", "g1"],
      ["single", "g2"],
      ["none", "g3"],
    ]);
    const shards = packCorpusForTest(
      [
        {
          book: books[0],
          chapters: [
            { label: "第一章", text: "齁 ".repeat(30) + "玉足 出现一次" },
          ],
        },
        {
          book: books[1],
          chapters: [{ label: "正文", text: "只有齁 ".repeat(5) }],
        },
        {
          book: books[2],
          chapters: [{ label: "正文", text: "完全无关的内容" }],
        },
      ],
      gen,
      1_000_000
    );
    const allResult = searchUnifiedCorpusShards(
      shards,
      gen,
      books,
      ["齁", "玉足"],
      "all"
    );
    expect(allResult.results.map((item) => item.bookKey)).toEqual(["both"]);
    expect(allResult.results[0].keywordHits).toEqual({ 齁: 30, 玉足: 1 });
    expect(allResult.results[0].matchedKeywords).toEqual(["齁", "玉足"]);
    expect(allResult.results[0].snippets.length).toBeGreaterThan(3);
    expect(allResult.results[0].snippets.length).toBeLessThanOrEqual(20);
    expect(allResult.results[0].snippets.every((s) => s.text.includes("齁"))).toBe(
      true
    );

    const anyResult = searchUnifiedCorpusShards(
      shards,
      gen,
      books,
      ["齁", "玉足"],
      "any"
    );
    const sorted = sortKeywordBookHits(anyResult.results);
    expect(sorted.map((item) => item.bookKey)).toEqual(["both", "single"]);
    expect(sorted[0].matchedKeywords.length).toBe(2);
    expect(sorted[1].totalHits).toBe(5);
  });

  it("ignores stale book generations in corpus shards", () => {
    const book = makeBook("b", "书");
    const gen = new Map([["b", "old"]]);
    const shards = packCorpusForTest(
      [{ book, chapters: [{ label: "正文", text: "齁齁齁" }] }],
      gen,
      1_000_000
    );
    const active = new Map([["b", "new"]]);
    const result = searchUnifiedCorpusShards(
      shards,
      active,
      [book],
      ["齁"],
      "any"
    );
    expect(result.results).toEqual([]);
    expect(result.totalHits).toBe(0);
  });

  it("scans multiple keywords independently and caps snippets for common words", () => {
    const book = makeBook("b", "书");
    const gen = new Map([["b", "g"]]);
    const text = `${"齁 ".repeat(200)}玉足 ${"臀 ".repeat(50)}`;
    const shards = packCorpusForTest(
      [{ book, chapters: [{ label: "正文", text }] }],
      gen,
      1_000_000
    );
    const result = searchUnifiedCorpusShards(
      shards,
      gen,
      [book],
      ["齁", "玉足", "臀"],
      "any"
    );
    expect(result.results[0].keywordHits).toEqual({ 齁: 200, 玉足: 1, 臀: 50 });
    expect(result.results[0].totalHits).toBe(251);
    expect(result.results[0].snippets.length).toBe(20);
  });
});
