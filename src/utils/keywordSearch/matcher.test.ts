import { describe, expect, it } from "vitest";
import {
  countOccurrences,
  matchChaptersAgainstKeywords,
  parseKeywordQuery,
  sortKeywordBookHits,
} from "./matcher";
import { KeywordBookHit } from "./types";

describe("parseKeywordQuery", () => {
  it("splits by spaces and Chinese/English punctuation, trims quotes and dedupes", () => {
    expect(
      parseKeywordQuery('  黑雨  “飞船”,黑雨、Alice；alice  ')
    ).toEqual(["黑雨", "飞船", "Alice"]);
  });

  it("returns empty for blank input", () => {
    expect(parseKeywordQuery("   ")).toEqual([]);
  });
});

describe("countOccurrences", () => {
  it("counts case-insensitively and non-overlapping", () => {
    expect(countOccurrences("Alice and ALICE and alice", "alice")).toBe(3);
    expect(countOccurrences("aaaa", "aa")).toBe(2);
    expect(countOccurrences("没有命中", "xyz")).toBe(0);
  });
});

describe("matchChaptersAgainstKeywords", () => {
  const chapters = [
    { label: "第一章", text: "黑雨落下，飞船升空。黑雨再次落下。" },
    { label: "第二章", text: "只有黑雨，没有别的。" },
    { label: "第三章", text: "飞船零件散落一地。" },
  ];

  it("all mode requires every keyword and counts each keyword", () => {
    const result = matchChaptersAgainstKeywords(
      chapters,
      ["黑雨", "飞船"],
      "all"
    );
    expect(result.matched).toBe(true);
    expect(result.totalHits).toBe(5);
    expect(result.keywordHits).toEqual({ 黑雨: 3, 飞船: 2 });
    expect(result.matchedKeywords).toEqual(["黑雨", "飞船"]);
    expect(result.snippets.length).toBeGreaterThan(0);
    expect(result.snippets[0].chapter).toBe("第一章");
    expect(result.snippets[0].text).toContain("黑雨");
  });

  it("any mode matches a book containing only one keyword", () => {
    const onlyRain = matchChaptersAgainstKeywords(
      [{ label: "第二章", text: chapters[1].text }],
      ["黑雨", "飞船"],
      "any"
    );
    expect(onlyRain.matched).toBe(true);
    expect(onlyRain.totalHits).toBe(1);
    expect(onlyRain.keywordHits).toEqual({ 黑雨: 1, 飞船: 0 });
    expect(onlyRain.matchedKeywords).toEqual(["黑雨"]);
  });

  it("all mode rejects a book missing one keyword", () => {
    const result = matchChaptersAgainstKeywords(
      [chapters[2]],
      ["黑雨", "飞船"],
      "all"
    );
    expect(result.matched).toBe(false);
    expect(result.totalHits).toBe(1);
  });

  it("caps snippets and keeps ellipsis for truncated windows", () => {
    const long = "前".repeat(100) + "目标词" + "后".repeat(100);
    const result = matchChaptersAgainstKeywords(
      [{ label: "长章节", text: long }],
      ["目标词"],
      "any",
      1
    );
    expect(result.snippets).toHaveLength(1);
    expect(result.snippets[0].text.startsWith("…")).toBe(true);
    expect(result.snippets[0].text.endsWith("…")).toBe(true);
    expect(result.snippets[0].text).toContain("目标词");
  });

  it("returns more than 3 spaced snippets when a chapter has many hits", () => {
    const longChapter = Array.from(
      { length: 30 },
      (_, index) => `第${index + 1}段 目标词 ${"内容".repeat(60)}`
    ).join("\n");
    const result = matchChaptersAgainstKeywords(
      [{ label: "正文", text: longChapter }],
      ["目标词"],
      "any",
      20
    );
    expect(result.totalHits).toBe(30);
    expect(result.snippets.length).toBeGreaterThan(3);
    expect(result.snippets.length).toBeLessThanOrEqual(20);

    const all = matchChaptersAgainstKeywords(
      [{ label: "正文", text: longChapter }],
      ["目标词"],
      "any",
      Number.POSITIVE_INFINITY,
      { sampleAll: true, includeOverlapping: true }
    );
    expect(all.snippets).toHaveLength(30);
  });
});

describe("sortKeywordBookHits", () => {
  it("sorts by matched keyword kinds desc, then total hits desc, then book name", () => {
    const make = (
      bookName: string,
      totalHits: number,
      matchedKeywords: string[]
    ): KeywordBookHit => ({
      bookKey: bookName,
      bookName,
      author: "",
      format: "TXT",
      totalHits,
      keywordHits: Object.fromEntries(
        matchedKeywords.map((keyword) => [keyword, totalHits])
      ),
      matchedKeywords,
      snippets: [],
    });
    const sorted = sortKeywordBookHits([
      make("乙", 900, ["齁", "啊啊"]),
      make("甲", 10, ["齁", "玉足", "啊啊"]),
      make("丙", 500, ["齁", "啊啊"]),
      make("丁", 100, ["齁", "玉足", "啊啊"]),
    ]);
    expect(sorted.map((item) => item.bookName)).toEqual([
      "丁",
      "甲",
      "乙",
      "丙",
    ]);
  });
});