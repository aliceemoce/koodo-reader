import {
  ConfigService,
  HighlightUtil,
} from "../../assets/lib/kookit-extra-browser.min";
import { isReadingRawPDF } from "../common";
import type { KeywordJumpTarget } from "./types";

const normalizeForCompare = (text: string): string =>
  (text || "")
    .replace(/^…+|…+$/g, "")
    .replace(/\s+/g, "")
    .toLocaleLowerCase();

const collectBigrams = (text: string): Map<string, number> => {
  const map = new Map<string, number>();
  for (let i = 0; i < text.length - 1; i += 1) {
    const key = text.slice(i, i + 2);
    map.set(key, (map.get(key) || 0) + 1);
  }
  return map;
};

const countSharedBigrams = (a: string, b: string): number => {
  if (a.length < 2 || b.length < 2) return 0;
  const aMap = collectBigrams(a);
  const bMap = collectBigrams(b);
  let shared = 0;
  aMap.forEach((count, key) => {
    shared += Math.min(count, bMap.get(key) || 0);
  });
  return shared;
};

interface ParsedSearchResult {
  item: any;
  location: any;
}

const parseCfi = (item: any): any => {
  try {
    if (typeof item?.cfi === "string") {
      return JSON.parse(item.cfi) || {};
    }
    if (item?.cfi && typeof item.cfi === "object") {
      return item.cfi;
    }
  } catch (error) {
    // 忽略单条异常 cfi，继续匹配其它结果
  }
  return {};
};

export const pickBestSearchResult = (
  searchResults: any[],
  target: { chapter?: string; snippetText?: string }
): ParsedSearchResult | null => {
  if (!Array.isArray(searchResults) || searchResults.length === 0) {
    return null;
  }
  const targetChapter = (target.chapter || "").trim().toLocaleLowerCase();
  const targetText = normalizeForCompare(target.snippetText || "");
  let best: ParsedSearchResult | null = null;
  let bestScore = -1;

  for (const item of searchResults) {
    const location = parseCfi(item);
    const chapter = String(location.chapterTitle || "")
      .trim()
      .toLocaleLowerCase();
    let score = 0;
    if (targetChapter && chapter) {
      if (chapter === targetChapter) {
        score += 1000;
      } else if (
        chapter.includes(targetChapter) ||
        targetChapter.includes(chapter)
      ) {
        score += 600;
      }
    }
    const paragraphText = normalizeForCompare(
      location.text || item?.excerpt || ""
    );
    if (targetText && paragraphText) {
      if (
        paragraphText.includes(targetText) ||
        targetText.includes(paragraphText)
      ) {
        score += 400 + Math.min(paragraphText.length, targetText.length);
      } else {
        score += countSharedBigrams(paragraphText, targetText) * 8;
      }
    } else if (!targetText) {
      score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      best = { item, location };
    }
  }

  return best;
};

export const resolveSnippetKeyword = (
  snippet: { keyword?: string; text?: string },
  keywords: string[] = []
): string => {
  if (snippet.keyword) return snippet.keyword;
  const lowerText = (snippet.text || "").toLocaleLowerCase();
  return (
    keywords.find((keyword) =>
      lowerText.includes(keyword.toLocaleLowerCase())
    ) ||
    keywords[0] ||
    ""
  );
};

export const jumpToKeywordInBook = async (options: {
  htmlBook: any;
  currentBook?: any;
  target: KeywordJumpTarget;
  keywords?: string[];
}): Promise<boolean> => {
  const { htmlBook, currentBook, target, keywords = [] } = options;
  const rendition = htmlBook?.rendition;
  if (!rendition || typeof rendition.doSearch !== "function") return false;
  const keyword =
    target.keyword ||
    resolveSnippetKeyword({ text: target.snippetText }, keywords) ||
    keywords[0] ||
    "";
  if (!keyword) return false;
  try {
    const searchResults = await rendition.doSearch(keyword);
    const matched = pickBestSearchResult(searchResults, target);
    if (!matched) return false;
    const bookLocation = matched.location;
    await rendition.goToPosition(
      JSON.stringify({
        text: bookLocation.text,
        chapterTitle: bookLocation.chapterTitle,
        chapterDocIndex: bookLocation.chapterDocIndex,
        chapterHref: bookLocation.chapterHref,
        count: Object.prototype.hasOwnProperty.call(bookLocation, "cfi")
          ? "ignore"
          : bookLocation.count,
        percentage: bookLocation.percentage,
        cfi: bookLocation.cfi,
        page: bookLocation.page,
      })
    );
    try {
      const highlightUtil = new HighlightUtil(ConfigService);
      const style = highlightUtil.buildSearchHighlightStyle(
        currentBook?.format ? isReadingRawPDF(currentBook) : false,
        ConfigService.getReaderConfig("textOrientation") === "vertical"
      );
      rendition.highlightSearchNode(bookLocation.keyword || keyword, style);
    } catch (highlightError) {
      console.warn("高亮全书搜索命中词失败:", highlightError);
    }
    return true;
  } catch (error) {
    console.warn("跳转到全书搜索关键词位置失败:", error);
    return false;
  }
};

export const parseKeywordJumpFromHash = (
  hash: string,
  bookKey?: string
): KeywordJumpTarget | null => {
  if (!hash) return null;
  const match = hash.match(/[?&]keywordJump=([^&#]*)/);
  if (!match?.[1]) return null;
  try {
    const parsed = JSON.parse(decodeURIComponent(match[1]));
    if (!parsed || typeof parsed !== "object") return null;
    if (bookKey && parsed.bookKey && parsed.bookKey !== bookKey) return null;
    return {
      bookKey: String(parsed.bookKey || bookKey || ""),
      keyword: String(parsed.keyword || ""),
      chapter: parsed.chapter ? String(parsed.chapter) : undefined,
      snippetText: parsed.snippetText
        ? String(parsed.snippetText)
        : undefined,
    };
  } catch (error) {
    console.warn("解析全书搜索跳转参数失败:", error);
    return null;
  }
};
