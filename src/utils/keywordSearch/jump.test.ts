import { describe, expect, it, vi } from "vitest";

vi.mock("../../assets/lib/kookit-extra-browser.min", () => ({
  ConfigService: { getReaderConfig: () => "" },
  HighlightUtil: class {
    buildSearchHighlightStyle() {
      return "";
    }
  },
}));
vi.mock("../common", () => ({ isReadingRawPDF: () => false }));
import {
  parseKeywordJumpFromHash,
  pickBestSearchResult,
} from "./jump";

const result = (
  chapterTitle: string,
  chapterDocIndex: number,
  text: string,
  keyword: string
) => ({
  excerpt: text.slice(0, 60),
  cfi: JSON.stringify({
    text,
    chapterTitle,
    chapterDocIndex,
    chapterHref: `${chapterDocIndex}.html`,
    count: "search",
    percentage: 0,
    keyword,
  }),
});

describe("pickBestSearchResult", () => {
  it("prefers the block containing the clicked snippet over a chapter-name match", () => {
    const keyword = "黑雨";
    const target = {
      chapter: "正文",
      snippetText: "飞船穿过黑雨降落，舱门缓缓打开。",
    };
    const wrongChapter = result(
      "正文",
      0,
      "黑雨落在远处的山脊上，飞船还在轨道中等待。",
      keyword
    );
    const rightBlock = result(
      "第一章",
      3,
      "飞船穿过黑雨降落，舱门缓缓打开。",
      keyword
    );
    const picked = pickBestSearchResult([wrongChapter, rightBlock], target);
    expect(picked?.location.chapterDocIndex).toBe(3);
  });

  it("uses chapter as a tie-breaker for identical text", () => {
    const keyword = "黑雨";
    const text = "飞船穿过黑雨降落，舱门缓缓打开。";
    const target = { chapter: "第二章", snippetText: text };
    const picked = pickBestSearchResult(
      [
        result("第一章", 1, text, keyword),
        result("第二章", 2, text, keyword),
      ],
      target
    );
    expect(picked?.location.chapterDocIndex).toBe(2);
  });

  it("returns null for empty results", () => {
    expect(pickBestSearchResult([], { snippetText: "黑雨" })).toBeNull();
  });
});

describe("parseKeywordJumpFromHash", () => {
  it("round-trips keyword jump parameters from the hash", () => {
    const target = {
      bookKey: "book-1",
      keyword: "黑雨",
      chapter: "第一章",
      snippetText: "飞船穿过黑雨降落",
    };
    const hash = `#/txt/book-1?keywordSearch=1&keywordJump=${encodeURIComponent(
      JSON.stringify(target)
    )}`;
    expect(parseKeywordJumpFromHash(hash, "book-1")).toEqual(target);
    expect(parseKeywordJumpFromHash(hash, "another-book")).toBeNull();
  });
});
