import {
  BookChapterText,
  ChapterMatchResult,
  KeywordBookHit,
  KeywordMatchMode,
  KeywordSnippet,
} from "./types";

export const MAX_KEYWORDS = 20;
const SNIPPET_CONTEXT_BEFORE = 48;
const SNIPPET_CONTEXT_AFTER = 72;
export const DEFAULT_SNIPPET_LIMIT = 20;
const SAMPLE_MATCHES_PER_KEYWORD = 20;

export interface MatchSnippetOptions {
  sampleAll?: boolean;
  includeOverlapping?: boolean;
}

interface MatchPosition {
  index: number;
  length: number;
}

interface SnippetCandidate {
  chapterIndex: number;
  label: string;
  keyword: string;
  source: string;
  start: number;
  end: number;
  score: number;
  order: number;
}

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
  return collectMatches(text.toLocaleLowerCase(), keyword, 0).count;
};

const collectMatches = (
  lowerHaystack: string,
  keyword: string,
  sampleLimit: number
): { count: number; sample: MatchPosition[] } => {
  const needle = keyword.toLocaleLowerCase();
  const sample: MatchPosition[] = [];
  if (!lowerHaystack || !needle) return { count: 0, sample };
  const positions: number[] = [];
  let from = 0;
  while (from <= lowerHaystack.length - needle.length) {
    const index = lowerHaystack.indexOf(needle, from);
    if (index === -1) break;
    positions.push(index);
    from = index + needle.length;
  }
  const count = positions.length;
  if (sampleLimit <= 0 || count === 0) return { count, sample };
  if (count <= sampleLimit) {
    return {
      count,
      sample: positions.map((index) => ({ index, length: needle.length })),
    };
  }
  if (sampleLimit === 1) {
    return {
      count,
      sample: [{ index: positions[0], length: needle.length }],
    };
  }
  const step = (count - 1) / (sampleLimit - 1);
  const picked = new Set<number>();
  for (let i = 0; i < sampleLimit; i += 1) {
    const positionIndex = Math.min(count - 1, Math.round(i * step));
    if (picked.has(positionIndex)) continue;
    picked.add(positionIndex);
    sample.push({
      index: positions[positionIndex],
      length: needle.length,
    });
  }
  return { count, sample };
};

export const matchChaptersAgainstKeywords = (
  chapters: BookChapterText[],
  keywords: string[],
  mode: KeywordMatchMode,
  maxSnippets: number = DEFAULT_SNIPPET_LIMIT,
  options: MatchSnippetOptions = {}
): ChapterMatchResult => {
  const keywordHits: Record<string, number> = {};
  for (const keyword of keywords) {
    keywordHits[keyword] = 0;
  }

  let totalHits = 0;
  const candidates: SnippetCandidate[] = [];
  let candidateOrder = 0;

  chapters.forEach((chapter, chapterIndex) => {
    const normalized = normalizeSearchText(chapter.text);
    if (!normalized) return;
    const lowerNormalized = normalized.toLocaleLowerCase();
    const snippetSource =
      lowerNormalized.length === normalized.length
        ? normalized
        : lowerNormalized;
    const chapterLabel = chapter.label || "正文";
    const sampledByKeyword: Array<{
      keyword: string;
      positions: MatchPosition[];
    }> = [];

    for (const keyword of keywords) {
      const { count, sample } = collectMatches(
        lowerNormalized,
        keyword,
        options.sampleAll
          ? Number.MAX_SAFE_INTEGER
          : SAMPLE_MATCHES_PER_KEYWORD
      );
      if (count === 0) continue;
      keywordHits[keyword] = (keywordHits[keyword] || 0) + count;
      totalHits += count;
      sampledByKeyword.push({ keyword, positions: sample });
    }

    for (const group of sampledByKeyword) {
      // 在整章中均匀抽样，避免长章节只显示开头几处命中
      group.positions.forEach((position) => {
        const start = Math.max(0, position.index - SNIPPET_CONTEXT_BEFORE);
        const end = Math.min(
          snippetSource.length,
          position.index + position.length + SNIPPET_CONTEXT_AFTER
        );
        let score = 0;
        for (const other of sampledByKeyword) {
          if (
            other.positions.some(
              (item) => item.index < end && item.index + item.length > start
            )
          ) {
            score += 1;
          }
        }
        candidates.push({
          chapterIndex,
          label: chapterLabel,
          keyword: group.keyword,
          source: snippetSource,
          start,
          end,
          score,
          order: candidateOrder,
        });
        candidateOrder += 1;
      });
    }
  });

  const selectedCandidates: SnippetCandidate[] = [];
  const chosenRangesByChapter = new Map<number, Array<[number, number]>>();
  const sortedCandidates = [...candidates].sort(
    (a, b) => b.score - a.score || a.order - b.order
  );
  for (const candidate of sortedCandidates) {
    if (selectedCandidates.length >= maxSnippets) break;
    const ranges = chosenRangesByChapter.get(candidate.chapterIndex) || [];
    const overlaps = ranges.some(
      ([start, end]) => candidate.start < end && candidate.end > start
    );
    if (overlaps && !options.includeOverlapping) continue;
    const body = candidate.source
      .slice(candidate.start, candidate.end)
      .trim();
    if (!body) continue;
    ranges.push([candidate.start, candidate.end]);
    chosenRangesByChapter.set(candidate.chapterIndex, ranges);
    selectedCandidates.push(candidate);
  }
  selectedCandidates.sort((a, b) => a.order - b.order);
  const snippets: KeywordSnippet[] = selectedCandidates.map((candidate) => ({
    chapter: candidate.label,
    text:
      (candidate.start > 0 ? "…" : "") +
      candidate.source.slice(candidate.start, candidate.end).trim() +
      (candidate.end < candidate.source.length ? "…" : ""),
    keyword: candidate.keyword,
  }));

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

export const getMatchedKeywordCount = (hit: KeywordBookHit): number => {
  if (Array.isArray(hit.matchedKeywords)) {
    return hit.matchedKeywords.length;
  }
  return Object.values(hit.keywordHits || {}).filter((count) => count > 0)
    .length;
};

export const sortKeywordBookHits = (
  hits: KeywordBookHit[]
): KeywordBookHit[] => {
  return [...hits].sort((a, b) => {
    const matchedDiff = getMatchedKeywordCount(b) - getMatchedKeywordCount(a);
    if (matchedDiff !== 0) return matchedDiff;
    if (b.totalHits !== a.totalHits) return b.totalHits - a.totalHits;
    return a.bookName.localeCompare(b.bookName, "zh-CN");
  });
};