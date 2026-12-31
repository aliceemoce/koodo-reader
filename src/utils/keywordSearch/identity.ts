import { SavedKeywordSearch } from "./types";

export const normalizeKeywordSet = (keywords: string[]): string[] =>
  Array.from(
    new Set(
      (keywords || [])
        .map((item) => String(item || "").trim().toLocaleLowerCase())
        .filter(Boolean)
    )
  ).sort();

/**
 * 单个关键词与其扩展出的多关键词查询（如「A」与「A B」）属于同一组搜索，
 * 无论谁先谁后都归并到同一条保存结果，避免把两次搜索当成两个结果。
 */
export const areKeywordQueriesRelated = (
  first: string[],
  second: string[]
): boolean => {
  const a = normalizeKeywordSet(first);
  const b = normalizeKeywordSet(second);
  if (!a.length || !b.length) return false;
  const small = a.length <= b.length ? a : b;
  const large = a.length <= b.length ? b : a;
  const largeSet = new Set(large);
  return small.every((keyword) => largeSet.has(keyword));
};

export const findRelatedSavedSearch = (
  keywords: string[],
  records: SavedKeywordSearch[]
): SavedKeywordSearch | null => {
  const target = normalizeKeywordSet(keywords);
  if (!target.length) return null;
  const targetSet = new Set(target);
  const related = records.filter((item) =>
    areKeywordQueriesRelated(item.keywords, keywords)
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
  const subsets = related
    .filter((item) => normalizeKeywordSet(item.keywords).length < target.length)
    .sort((a, b) => {
      const sizeDiff =
        normalizeKeywordSet(b.keywords).length -
        normalizeKeywordSet(a.keywords).length;
      if (sizeDiff !== 0) return sizeDiff;
      return timeOf(b) - timeOf(a);
    });
  if (subsets.length) return subsets[0];
  return [...related].sort((a, b) => {
    const sizeDiff =
      normalizeKeywordSet(a.keywords).length -
      normalizeKeywordSet(b.keywords).length;
    if (sizeDiff !== 0) return sizeDiff;
    return timeOf(b) - timeOf(a);
  })[0];
};
