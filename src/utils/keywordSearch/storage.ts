import localforage from "localforage";
import {
  KeywordBookHit,
  KeywordSearchResultPayload,
  SavedKeywordSearch,
  SavedKeywordSearchSummary,
} from "./types";
import { normalizeKeywordSet } from "./identity";

const MAX_SAVED_SEARCHES = 500;

// 已保存结果使用独立数据库，避免与当前会话共用同一 IndexedDB 数据库时
// 第二个对象存储无法创建，导致保存与读取失败。
const savedStore = localforage.createInstance({
  name: "koodo-reader-keyword-search-saved",
  storeName: "saved_results",
});

// 列表用的轻量摘要单独存放：打开已保存列表只需读摘要，不用逐个读回完整结果。
const summaryStore = localforage.createInstance({
  name: "koodo-reader-keyword-search-summary",
  storeName: "saved_summaries",
});

const sessionStore = localforage.createInstance({
  name: "koodo-reader-keyword-search",
  storeName: "current_session",
});

export interface KeywordSearchSession {
  query: string;
  matchMode: "all" | "any";
  activeResult: KeywordSearchResultPayload | null;
  activeResultId?: string | null;
  tab: "results" | "saved";
  resultView: "cards" | "matrix";
  aiSummary: string;
  scrollTop: number;
  updatedAt: number;
}

export const toSavedKeywordSearchSummary = (
  record: SavedKeywordSearch
): SavedKeywordSearchSummary => {
  const { results, ...rest } = record;
  return { ...rest, resultCount: (results || []).length };
};

const writeSavedSummary = async (
  record: SavedKeywordSearch
): Promise<void> => {
  try {
    await summaryStore.setItem(record.id, toSavedKeywordSearchSummary(record));
  } catch (error) {
    console.warn("写入关键词搜索摘要失败:", error);
  }
};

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

const keywordIdentity = (keyword: string): string =>
  String(keyword || "").trim().toLocaleLowerCase();

const getPayloadKeyword = (payload: KeywordSearchResultPayload): string => {
  const first = (payload.keywords || [])[0];
  return String(first || payload.query || "").trim();
};

const getCombinationIdentityKey = (
  keywords: string[],
  matchMode: KeywordSearchResultPayload["matchMode"]
): string => {
  const normalized = normalizeKeywordSet(keywords);
  return `combo:${matchMode}:${normalized.join("|")}`;
};

/**
 * 把一次多关键词查询的结果拆成每个关键词自己的结果。
 * 引擎会直接提供每个关键词独立扫描出的完整结果；这里主要用于旧记录迁移
 * 或没有独立关键词快照时的兜底。
 */
export const splitPayloadByKeyword = (
  payload: KeywordSearchResultPayload
): KeywordSearchResultPayload[] => {
  const keywords = Array.from(
    new Set(
      (payload.keywords || [])
        .map((item) => String(item || "").trim())
        .filter(Boolean)
    )
  );
  if (keywords.length <= 1) {
    const keyword = keywords[0] || String(payload.query || "").trim();
    return [
      {
        ...payload,
        query: keyword,
        keywords: keyword ? [keyword] : [],
      },
    ];
  }
  return keywords.map((keyword) => {
    const results: KeywordBookHit[] = [];
    let totalHits = 0;
    for (const hit of payload.results || []) {
      const count = hit.keywordHits?.[keyword] || 0;
      if (!count) continue;
      const snippets = (hit.snippets || [])
        .filter((snippet) => snippet.keyword === keyword)
        .slice(0, 20);
      results.push({
        ...hit,
        totalHits: count,
        keywordHits: { [keyword]: count },
        matchedKeywords: [keyword],
        snippets,
      });
      totalHits += count;
    }
    return {
      query: keyword,
      keywords: [keyword],
      matchMode: payload.matchMode,
      results,
      stats: {
        ...payload.stats,
        matchedBooks: results.length,
        totalHits,
      },
    };
  });
};

/**
 * 已保存结果按“关键词本身”归属：一条保存记录只对应一个关键词。
 * 旧版本中一条记录里塞了多个关键词的，会在读取时拆成每个关键词各自的记录。
 */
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
  const kept = new Map<string, SavedKeywordSearch>();
  const removedIds = new Set<string>();
  const changed = new Map<string, SavedKeywordSearch>();

  for (const item of sorted) {
    const rawKeywords = (item.keywords || [])
      .map((keyword) => String(keyword || "").trim())
      .filter(Boolean);
    if (!rawKeywords.length) {
      removedIds.add(item.id);
      continue;
    }
    const hasAnyProgress =
      (item.results || []).length > 0 || (item.stats?.scannedBooks || 0) > 0;
    if (!hasAnyProgress) {
      // 从未开始扫描、也没有任何结果的空壳记录没有保留价值（旧版本停止在
      // 0/30525 的查询曾被错误拆成一堆“命中 0 次”的关键词记录）。
      removedIds.add(item.id);
      continue;
    }
    if (item.kind === "combination" && rawKeywords.length > 1) {
      const identityKey =
        item.identityKey ||
        getCombinationIdentityKey(rawKeywords, item.matchMode);
      if (kept.has(identityKey)) {
        removedIds.add(item.id);
        continue;
      }
      const normalizedRecord: SavedKeywordSearch = {
        ...item,
        query: rawKeywords.join(" "),
        keywords: rawKeywords,
        identityKeywords: normalizeKeywordSet(rawKeywords),
        kind: "combination",
        identityKey,
      };
      const needsRewrite =
        item.query !== normalizedRecord.query ||
        item.identityKey !== identityKey ||
        item.kind !== "combination" ||
        item.identityKeywords?.join("|") !==
          normalizedRecord.identityKeywords?.join("|");
      if (needsRewrite) changed.set(item.id, normalizedRecord);
      kept.set(identityKey, normalizedRecord);
      continue;
    }
    if (rawKeywords.length > 1) {
      removedIds.add(item.id);
      if (!(item.results || []).length) continue;
      const payloads = splitPayloadByKeyword(item);
      payloads.forEach((payload, index) => {
        const keyword = payload.keywords[0];
        const identity = keywordIdentity(keyword);
        if (!keyword || !identity || kept.has(identity)) return;
        if (!(payload.results || []).length) return;
        const id = `${item.id}-kw-${index}`;
        const splitRecord: SavedKeywordSearch = {
          ...item,
          ...payload,
          id,
          query: keyword,
          keywords: [keyword],
          identityKeywords: [identity],
          kind: "keyword",
          identityKey: identity,
        };
        kept.set(identity, splitRecord);
        changed.set(id, splitRecord);
      });
      continue;
    }
    const keyword = rawKeywords[0];
    const identity = keywordIdentity(keyword);
    if (!identity) {
      removedIds.add(item.id);
      continue;
    }
    if (kept.has(identity)) {
      // 同一个关键词的重复旧记录：保留更新时间最新的那条
      removedIds.add(item.id);
      continue;
    }
    const normalizedRecord: SavedKeywordSearch = {
      ...item,
      query: keyword,
      keywords: [keyword],
      identityKeywords: [identity],
      kind: "keyword",
      identityKey: identity,
    };
    const needsRewrite =
      item.query !== keyword ||
      (item.keywords || []).length !== 1 ||
      item.keywords?.[0] !== keyword ||
      item.identityKeywords?.length !== 1 ||
      item.identityKeywords?.[0] !== identity ||
      item.kind !== "keyword" ||
      item.identityKey !== identity;
    if (needsRewrite) changed.set(item.id, normalizedRecord);
    kept.set(identity, normalizedRecord);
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
    await Promise.all(
      Array.from(removedIds).map((id) => summaryStore.removeItem(id))
    );
    await Promise.all(
      Array.from(changed.values())
        .filter((item) => !removedIds.has(item.id))
        .map((item) => writeSavedSummary(item))
    );
  } catch (error) {
    console.warn("迁移保存的关键词结果失败:", error);
  }
  return Array.from(kept.values()).sort(
    (a, b) =>
      (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0)
  );
};

export const getSavedKeywordSearchRecord = async (
  id: string
): Promise<SavedKeywordSearch | null> => {
  if (!id) return null;
  try {
    return (await savedStore.getItem<SavedKeywordSearch>(id)) || null;
  } catch (error) {
    console.warn("读取已保存搜索结果失败:", error);
    return null;
  }
};

/**
 * 列出已保存搜索的摘要。优先只读摘要库；若摘要缺失（旧版本记录）
 * 则按完整记录重建一次摘要。
 */
export const listSavedKeywordSearchSummaries = async (): Promise<
  SavedKeywordSearchSummary[]
> => {
  try {
    const savedKeys = await savedStore.keys();
    const summaryKeys = await summaryStore.keys();
    const savedKeySet = new Set(savedKeys);
    const staleSummaryKeys = summaryKeys.filter((key) => !savedKeySet.has(key));
    if (staleSummaryKeys.length) {
      await Promise.all(
        staleSummaryKeys.map((key) => summaryStore.removeItem(key))
      );
    }
    const loaded = await Promise.all(
      savedKeys.map((key) =>
        summaryStore.getItem<SavedKeywordSearchSummary>(key)
      )
    );
    const complete =
      loaded.length === savedKeys.length &&
      loaded.every((item) => Boolean(item?.id));
    if (complete) {
      return (loaded as SavedKeywordSearchSummary[]).sort(
        (a, b) =>
          (b.updatedAt ?? b.createdAt ?? 0) -
          (a.updatedAt ?? a.createdAt ?? 0)
      );
    }
    // 摘要缺失：用完整记录（含旧记录迁移/清理）重建摘要
    const records = await listSavedKeywordSearches();
    const summaries = records.map(toSavedKeywordSearchSummary);
    await Promise.all(
      summaries.map((summary) => summaryStore.setItem(summary.id, summary))
    );
    const recordIds = new Set(records.map((item) => item.id));
    const allSummaryKeys = await summaryStore.keys();
    await Promise.all(
      allSummaryKeys
        .filter((key) => !recordIds.has(key))
        .map((key) => summaryStore.removeItem(key))
    );
    return summaries.sort(
      (a, b) =>
        (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0)
    );
  } catch (error) {
    console.warn("读取已保存搜索摘要失败:", error);
    return [];
  }
};

export interface SaveKeywordSearchMeta {
  id?: string;
  createdAt?: number;
  updatedAt?: number;
  completed?: boolean;
  cancelled?: boolean;
}

export const saveKeywordSearchMany = async (
  payloads: KeywordSearchResultPayload[],
  meta: SaveKeywordSearchMeta = {}
): Promise<SavedKeywordSearch[]> => {
  const expanded = payloads.flatMap((payload) =>
    (payload.keywords || []).length > 1
      ? splitPayloadByKeyword(payload)
      : [payload]
  );
  const byIdentity = new Map<string, KeywordSearchResultPayload>();
  expanded.forEach((payload) => {
    const keyword = getPayloadKeyword(payload);
    const identity = keywordIdentity(keyword);
    if (!keyword || !identity) return;
    const hasAnyProgress =
      (payload.results || []).length > 0 ||
      (payload.stats?.scannedBooks || 0) > 0;
    if (!hasAnyProgress) return;
    byIdentity.set(identity, {
      ...payload,
      query: keyword,
      keywords: [keyword],
    });
  });
  if (!byIdentity.size) return [];

  const now = Date.now();
  let existingByKey = new Map<string, SavedKeywordSearchSummary>();
  try {
    const existing = await listSavedKeywordSearchSummaries();
    existingByKey = new Map(
      existing
        .filter((item) => item.kind !== "combination")
        .map((item) => [
          keywordIdentity(item.keywords?.[0] || item.query),
          item,
        ])
    );
  } catch (error) {
    console.warn("查找已有搜索记录失败:", error);
  }

  const singleEntry = byIdentity.size === 1;
  const saved: SavedKeywordSearch[] = [];
  for (const [identity, payload] of byIdentity.entries()) {
    const existing = existingByKey.get(identity);
    // 新搜索刚开始/扫描途中暂时还没命中这个词时，不能把该关键词之前已经
    // 保存下来的命中结果清成 0 次；等有结果或本次搜索完成后再覆盖。
    if (
      existing &&
      (existing.resultCount || 0) > 0 &&
      (payload.results || []).length === 0 &&
      !meta.completed
    ) {
      continue;
    }
    const keyword = payload.keywords[0];
    const id =
      existing?.id ||
      (singleEntry && meta.id
        ? meta.id
        : `kws-${now}-${Math.random().toString(36).slice(2, 8)}`);
    const record: SavedKeywordSearch = {
      ...payload,
      id,
      createdAt:
        existing?.createdAt ??
        (singleEntry ? meta.createdAt : undefined) ??
        now,
      updatedAt: meta.updatedAt ?? now,
      completed: meta.completed ?? true,
      cancelled: meta.cancelled ?? false,
      query: keyword,
      keywords: [keyword],
      identityKeywords: [identity],
      kind: "keyword",
      identityKey: identity,
    };
    await savedStore.setItem(record.id, record);
    await writeSavedSummary(record);
    existingByKey.set(identity, toSavedKeywordSearchSummary(record));
    saved.push(record);
  }

  try {
    const keys = await savedStore.keys();
    if (keys.length > MAX_SAVED_SEARCHES) {
      const all = await listSavedKeywordSearches();
      const overflow = all.slice(MAX_SAVED_SEARCHES);
      await Promise.all(
        overflow.map((item) => savedStore.removeItem(item.id))
      );
      await Promise.all(
        overflow.map((item) => summaryStore.removeItem(item.id))
      );
    }
  } catch (error) {
    console.warn("清理旧搜索记录失败:", error);
  }
  return saved;
};

export const saveCombinedKeywordSearch = async (
  payload: KeywordSearchResultPayload,
  meta: SaveKeywordSearchMeta = {}
): Promise<SavedKeywordSearch | null> => {
  const keywords = Array.from(
    new Set(
      (payload.keywords || [])
        .map((keyword) => String(keyword || "").trim())
        .filter(Boolean)
    )
  );
  if (keywords.length <= 1) return null;
  const hasAnyProgress =
    (payload.results || []).length > 0 ||
    (payload.stats?.scannedBooks || 0) > 0;
  if (!hasAnyProgress) return null;
  const matchMode = payload.matchMode;
  const identityKey = getCombinationIdentityKey(keywords, matchMode);
  const now = Date.now();
  let existing: SavedKeywordSearchSummary | null = null;
  try {
    const all = await listSavedKeywordSearchSummaries();
    existing =
      all.find(
        (item) =>
          item.kind === "combination" && item.identityKey === identityKey
      ) || null;
  } catch (error) {
    console.warn("查找已有组合搜索记录失败:", error);
  }
  if (
    existing &&
    (existing.resultCount || 0) > 0 &&
    (payload.results || []).length === 0 &&
    !meta.completed
  ) {
    return null;
  }
  const id =
    existing?.id || `kws-${now}-${Math.random().toString(36).slice(2, 8)}`;
  const record: SavedKeywordSearch = {
    ...payload,
    id,
    query: keywords.join(" "),
    keywords,
    matchMode,
    createdAt: existing?.createdAt ?? meta.createdAt ?? now,
    updatedAt: meta.updatedAt ?? now,
    completed: meta.completed ?? true,
    cancelled: meta.cancelled ?? false,
    identityKeywords: normalizeKeywordSet(keywords),
    kind: "combination",
    identityKey,
  };
  await savedStore.setItem(record.id, record);
  await writeSavedSummary(record);
  try {
    const keys = await savedStore.keys();
    if (keys.length > MAX_SAVED_SEARCHES) {
      const all = await listSavedKeywordSearches();
      const overflow = all.slice(MAX_SAVED_SEARCHES);
      await Promise.all(
        overflow.map((item) => savedStore.removeItem(item.id))
      );
      await Promise.all(
        overflow.map((item) => summaryStore.removeItem(item.id))
      );
    }
  } catch (error) {
    console.warn("清理旧搜索记录失败:", error);
  }
  return record;
};

export const saveKeywordSearch = async (
  payload: KeywordSearchResultPayload,
  meta: SaveKeywordSearchMeta = {}
): Promise<SavedKeywordSearch> => {
  const records = await saveKeywordSearchMany([payload], meta);
  if (!records.length) {
    throw new Error("无法保存没有关键词的搜索结果");
  }
  return records[0];
};

export const deleteSavedKeywordSearch = async (
  id: string
): Promise<void> => {
  await savedStore.removeItem(id);
  try {
    await summaryStore.removeItem(id);
  } catch (error) {
    console.warn("删除关键词搜索摘要失败:", error);
  }
};
