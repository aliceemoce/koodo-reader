import { SavedKeywordSearch } from "./types";

export const normalizeKeywordSet = (keywords: string[]): string[] =>
  Array.from(
    new Set(
      (keywords || [])
        .map((item) => String(item || "").trim().toLocaleLowerCase())
        .filter(Boolean)
    )
  ).sort();

export const mergeKeywordSets = (...groups: string[][]): string[] =>
  normalizeKeywordSet(groups.flat());

/**
 * 保存记录的归属按关键词本身判断，而不是按某一次查询的完整关键词组合判断：
 * 只要两次搜索使用了同一个关键词，就属于同一条保存结果。
 */
export const areKeywordQueriesRelated = (
  first: string[],
  second: string[]
): boolean => {
  const a = normalizeKeywordSet(first);
  const b = normalizeKeywordSet(second);
  if (!a.length || !b.length) return false;
  const bSet = new Set(b);
  return a.some((keyword) => bSet.has(keyword));
};

/**
 * 记录里保留所有曾用于这条保存结果的关键词，避免后续换一种组合搜索时
 * 丢失它与旧关键词之间的归属关系。
 */
export const getSavedSearchKeywords = (
  record: SavedKeywordSearch
): string[] =>
  mergeKeywordSets(record.identityKeywords || [], record.keywords || []);

export const savedSearchMatchesKeywords = (
  record: SavedKeywordSearch,
  keywords: string[]
): boolean =>
  areKeywordQueriesRelated(getSavedSearchKeywords(record), keywords);

export const findRelatedSavedSearch = (
  keywords: string[],
  records: SavedKeywordSearch[]
): SavedKeywordSearch | null => {
  const target = normalizeKeywordSet(keywords);
  if (!target.length) return null;
  const targetSet = new Set(target);
  const related = records.filter((item) =>
    savedSearchMatchesKeywords(item, keywords)
  );
  if (!related.length) return null;
  const timeOf = (item: SavedKeywordSearch) =>
    item.updatedAt ?? item.createdAt ?? 0;
  const exact = related
    .filter((item) => {
      const set = normalizeKeywordSet(item.keywords);
      return set.length === target.length && set.every((k) => targetSet.has(k));
    })
    .sort((a, b) => timeOf(b) - timeOf(a));
  if (exact.length) return exact[0];
  return [...related].sort((a, b) => timeOf(b) - timeOf(a))[0];
};
