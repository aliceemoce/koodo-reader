import {
  BookChapterText,
  ChapterMatchResult,
  KeywordBookHit,
  KeywordMatchMode,
  KeywordSnippet,
} from "./types";

const MAX_KEYWORDS = 20;
const SNIPPET_CONTEXT_BEFORE = 48;
const SNIPPET_CONTEXT_AFTER = 72;
const MAX_SNIPPETS = 3;

export const parseKeywordQuery = (raw: string): string[] => {
  if (!raw) return [];
  const pieces = raw
    .split(/[\s,，、;；]+/u)
    .map((item) =>
      item
        .trim()
        .replace(/^["'“”‘’]+|["'“”‘’]+$/g, "")
        .trim()
    )
    .filter(Boolean);
  const seen = new Set<string>();
  const result: string[] = [];
  for (const piece of pieces) {
    const normalized = piece.toLocaleLowerCase();
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(piece);
    if (result.length >= MAX_KEYWORDS) break;
  }
  return result;
};

export const normalizeSearchText = (text: string): string =>
  (text || "").replace(/\s+/g, " ").trim();

export const countOccurrences = (text: string, keyword: string): number => {
  if (!text || !keyword) return 0;
  return findOccurrences(text, keyword).length;
};

const findOccurrences = (
  text: string,
  keyword: string
): Array<{ index: number; length: number }> => {
  const haystack = text.toLocaleLowerCase();
  const needle = keyword.toLocaleLowerCase();
  if (!haystack || !needle) return [];
  const positions: Array<{ index: number; length: number }> = [];
  let from = 0;
  while (from <= haystack.length - needle.length) {
    const index = haystack.indexOf(needle, from);
    if (index === -1) break;
    positions.push({ index, length: needle.length });
    from = index + needle.length;
  }
  return positions;
};

export const matchChaptersAgainstKeywords = (
  chapters: BookChapterText[],
  keywords: string[],
  mode: KeywordMatchMode,
  maxSnippets: number = MAX_SNIPPETS
): ChapterMatchResult => {
  const keywordHits: Record<string, number> = {};
  for (const keyword of keywords) {
    keywordHits[keyword] = 0;
  }

  const snippets: KeywordSnippet[] = [];
  let totalHits = 0;

  for (const chapter of chapters) {
    const normalized = normalizeSearchText(chapter.text);
    if (!normalized) continue;
    const chapterLabel = chapter.label || "正文";
    const positions: Array<{ index: number; length: number }> = [];

    for (const keyword of keywords) {
      const matches = findOccurrences(normalized, keyword);
      if (matches.length === 0) continue;
      keywordHits[keyword] = (keywordHits[keyword] || 0) + matches.length;
      totalHits += matches.length;
      positions.push(...matches);
    }

    if (positions.length === 0 || snippets.length >= maxSnippets) continue;
    positions.sort((a, b) => a.index - b.index);
    const usedRanges: Array<[number, number]> = [];
    for (const position of positions) {
      if (snippets.length >= maxSnippets) break;
      const rangeStart = Math.max(
        0,
        position.index - SNIPPET_CONTEXT_BEFORE
      );
      const rangeEnd = Math.min(
        normalized.length,
        position.index + position.length + SNIPPET_CONTEXT_AFTER
      );
      const overlaps = usedRanges.some(
        ([start, end]) => rangeStart < end && rangeEnd > start
      );
      if (overlaps) continue;
      usedRanges.push([rangeStart, rangeEnd]);
      const body = normalized.slice(rangeStart, rangeEnd).trim();
      if (!body) continue;
      snippets.push({
        chapter: chapterLabel,
        text:
          (rangeStart > 0 ? "…" : "") +
          body +
          (rangeEnd < normalized.length ? "…" : ""),
      });
    }
  }

  const matchedKeywords = keywords.filter(
    (keyword) => (keywordHits[keyword] || 0) > 0
  );
  const matched =
    keywords.length > 0 &&
    (mode === "all"
      ? matchedKeywords.length === keywords.length
      : matchedKeywords.length > 0);

  return {
    matched,
    totalHits,
    keywordHits,
    matchedKeywords,
    snippets,
  };
};

export const sortKeywordBookHits = (
  hits: KeywordBookHit[]
): KeywordBookHit[] => {
  return [...hits].sort((a, b) => {
    if (b.totalHits !== a.totalHits) return b.totalHits - a.totalHits;
    return a.bookName.localeCompare(b.bookName, "zh-CN");
  });
};