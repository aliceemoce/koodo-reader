import { describe, expect, it } from "vitest";
import {
  areKeywordQueriesRelated,
  findRelatedSavedSearch,
  normalizeKeywordSet,
} from "./identity";
import { SavedKeywordSearch } from "./types";

const makeRecord = (
  id: string,
  keywords: string[],
  createdAt: number,
  updatedAt?: number
): SavedKeywordSearch => ({
  id,
  query: keywords.join(" "),
  keywords,
  matchMode: "any",
  results: [],
  stats: {
    totalBooks: 0,
    scannedBooks: 0,
    matchedBooks: 0,
    totalHits: 0,
    skippedBooks: 0,
    skippedFormats: {},
  },
  createdAt,
  updatedAt,
});

describe("keyword query identity", () => {
  it("normalizes and deduplicates keyword sets", () => {
    expect(normalizeKeywordSet(["B", "a", "A", " b "])).toEqual(["a", "b"]);
  });

  it("treats queries sharing any keyword as one search by keyword identity", () => {
    expect(areKeywordQueriesRelated(["齁"], ["齁", "玉足"])).toBe(true);
    expect(areKeywordQueriesRelated(["齁", "玉足"], ["齁"])).toBe(true);
    expect(areKeywordQueriesRelated(["齁", "玉足"], ["齁", "玉足", "臀"])).toBe(
      true
    );
    expect(areKeywordQueriesRelated(["齁", "臀"], ["齁", "玉足"])).toBe(true);
    expect(areKeywordQueriesRelated(["齁"], ["玉足"])).toBe(false);
    expect(areKeywordQueriesRelated(["齁", "臀"], ["玉足", "啊啊"])).toBe(false);
  });

  it("reuses the extension base record instead of creating a second result", () => {
    const records = [
      makeRecord("a", ["齁"], 100),
      makeRecord("unrelated", ["臀"], 200),
    ];
    expect(findRelatedSavedSearch(["齁", "玉足"], records)?.id).toBe("a");
  });

  it("merges a later single-keyword search back into its multi-keyword family", () => {
    const records = [
      makeRecord("multi", ["齁", "玉足"], 100),
      makeRecord("other", ["臀"], 200),
    ];
    expect(findRelatedSavedSearch(["齁"], records)?.id).toBe("multi");
  });

  it("prefers exact keyword-set record and the latest copy", () => {
    const records = [
      makeRecord("old", ["齁"], 100, 100),
      makeRecord("new", ["齁"], 100, 300),
      makeRecord("multi", ["齁", "玉足"], 200, 400),
    ];
    expect(findRelatedSavedSearch(["齁"], records)?.id).toBe("new");
  });
});
