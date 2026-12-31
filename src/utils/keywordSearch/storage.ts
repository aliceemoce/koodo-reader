import localforage from "localforage";
import {
  KeywordSearchResultPayload,
  SavedKeywordSearch,
} from "./types";
import {
  areKeywordQueriesRelated,
  findRelatedSavedSearch,
  getSavedSearchKeywords,
  mergeKeywordSets,
  savedSearchMatchesKeywords,
} from "./identity";

const MAX_SAVED_SEARCHES = 50;

// 已保存结果使用独立数据库，避免与当前会话共用同一 IndexedDB 数据库时
// 第二个对象存储无法创建，导致保存与读取失败。
const savedStore = localforage.createInstance({
  name: "koodo-reader-keyword-search-saved",
  storeName: "saved_results",
});

const sessionStore = localforage.createInstance({
  name: "koodo-reader-keyword-search",
  storeName: "current_session",
});

export interface KeywordSearchSession {
  query: string;
  matchMode: "all" | "any";
  activeResult: KeywordSearchResultPayload | null;
  tab: "results" | "saved";
  resultView: "cards" | "matrix";
  aiSummary: string;
  scrollTop: number;
  updatedAt: number;
}

export const saveKeywordSearchSession = async (
  session: Omit<KeywordSearchSession, "updatedAt">
): Promise<void> => {
  try {
    await sessionStore.setItem("current_session", {
      ...session,
      updatedAt: Date.now(),
    });
  } catch (error) {
    console.warn("保存当前搜索会话失败:", error);
  }
};

export const loadKeywordSearchSession = async (): Promise<
  KeywordSearchSession | null
> => {
  try {
    return await sessionStore.getItem<KeywordSearchSession>("current_session");
  } catch (error) {
    console.warn("读取当前搜索会话失败:", error);
    return null;
  }
};

export {
  areKeywordQueriesRelated,
  findRelatedSavedSearch,
  getSavedSearchKeywords,
  normalizeKeywordSet,
  savedSearchMatchesKeywords,
} from "./identity";

export const listSavedKeywordSearches = async (): Promise<
  SavedKeywordSearch[]
> => {
  const keys = await savedStore.keys();
  const records = await Promise.all(
    keys.map((key) => savedStore.getItem<SavedKeywordSearch>(key))
  );
  const sorted = records
    .filter((item): item is SavedKeywordSearch => Boolean(item?.id))
    .sort(
      (a, b) =>
        (b.updatedAt ?? b.createdAt ?? 0) -
        (a.updatedAt ?? a.createdAt ?? 0)
    );
  const kept: SavedKeywordSearch[] = [];
  const removedIds = new Set<string>();
  const changed = new Map<string, SavedKeywordSearch>();
  for (const item of sorted) {
    const itemKeywords = getSavedSearchKeywords(item);
    const matchedKept = kept.filter((existing) =>
      areKeywordQueriesRelated(getSavedSearchKeywords(existing), itemKeywords)
    );
    if (!matchedKept.length) {
      const normalizedItem: SavedKeywordSearch = {
        ...item,
        identityKeywords: itemKeywords,
      };
      kept.push(normalizedItem);
      changed.set(item.id, normalizedItem);
      continue;
    }
    const representative = matchedKept[0];
    const mergedKeywords = mergeKeywordSets(
      getSavedSearchKeywords(representative),
      itemKeywords,
      ...matchedKept.slice(1).map(getSavedSearchKeywords)
    );
    if (matchedKept.length > 1) {
      for (const extra of matchedKept.slice(1)) {
        const index = kept.indexOf(extra);
        if (index >= 0) kept.splice(index, 1);
        removedIds.add(extra.id);
      }
    }
    removedIds.add(item.id);
    representative.identityKeywords = mergedKeywords;
    changed.set(representative.id, representative);
  }
  try {
    await Promise.all(
      Array.from(removedIds).map((id) => savedStore.removeItem(id))
    );
    await Promise.all(
      Array.from(changed.values())
        .filter((item) => !removedIds.has(item.id))
        .map((item) => savedStore.setItem(item.id, item))
    );
  } catch (error) {
    console.warn("归并重叠搜索记录失败:", error);
  }
  return kept;
};

export interface SaveKeywordSearchMeta {
  id?: string;
  createdAt?: number;
  updatedAt?: number;
  completed?: boolean;
  cancelled?: boolean;
}

export const saveKeywordSearch = async (
  payload: KeywordSearchResultPayload,
  meta: SaveKeywordSearchMeta = {}
): Promise<SavedKeywordSearch> => {
  const now = Date.now();
  let targetId = meta.id;
  let targetCreatedAt = meta.createdAt;
  let targetKeywords = mergeKeywordSets(payload.keywords || []);
  if (!targetId) {
    try {
      const existing = await listSavedKeywordSearches();
      const related = findRelatedSavedSearch(payload.keywords || [], existing);
      if (related) {
        targetId = related.id;
        targetCreatedAt = related.createdAt;
        const matched = existing.filter((item) =>
          savedSearchMatchesKeywords(item, payload.keywords || [])
        );
        targetKeywords = mergeKeywordSets(
          targetKeywords,
          ...matched.map(getSavedSearchKeywords)
        );
        const others = matched.filter((item) => item.id !== related.id);
        await Promise.all(
          others.map((item) => savedStore.removeItem(item.id))
        );
      }
    } catch (error) {
      console.warn("查找可归并的搜索记录失败:", error);
    }
  }
  if (targetId) {
    try {
      const existing = await savedStore.getItem<SavedKeywordSearch>(targetId);
      if (existing) {
        targetKeywords = mergeKeywordSets(
          targetKeywords,
          getSavedSearchKeywords(existing)
        );
      }
    } catch (error) {
      console.warn("读取已有搜索记录失败:", error);
    }
  }
  const record: SavedKeywordSearch = {
    ...payload,
    id:
      targetId ||
      `kws-${now}-${Math.random().toString(36).slice(2, 8)}`,
    createdAt: targetCreatedAt ?? now,
    updatedAt: meta.updatedAt ?? now,
    completed: meta.completed ?? true,
    cancelled: meta.cancelled ?? false,
    identityKeywords: targetKeywords,
  };
  await savedStore.setItem(record.id, record);

  try {
    const keys = await savedStore.keys();
    if (keys.length > MAX_SAVED_SEARCHES) {
      const all = await listSavedKeywordSearches();
      const overflow = all.slice(MAX_SAVED_SEARCHES);
      await Promise.all(
        overflow.map((item) => savedStore.removeItem(item.id))
      );
    }
  } catch (error) {
    console.warn("清理旧搜索记录失败:", error);
  }
  return record;
};

export const deleteSavedKeywordSearch = async (
  id: string
): Promise<void> => {
  await savedStore.removeItem(id);
};