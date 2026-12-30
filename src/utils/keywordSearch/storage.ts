import localforage from "localforage";
import {
  KeywordSearchResultPayload,
  SavedKeywordSearch,
} from "./types";

const MAX_SAVED_SEARCHES = 50;

const savedStore = localforage.createInstance({
  name: "koodo-reader-keyword-search",
  storeName: "saved_results",
});

export const listSavedKeywordSearches = async (): Promise<
  SavedKeywordSearch[]
> => {
  const keys = await savedStore.keys();
  const records = await Promise.all(
    keys.map((key) => savedStore.getItem<SavedKeywordSearch>(key))
  );
  return records
    .filter((item): item is SavedKeywordSearch => Boolean(item?.id))
    .sort((a, b) => b.createdAt - a.createdAt);
};

export const saveKeywordSearch = async (
  payload: KeywordSearchResultPayload
): Promise<SavedKeywordSearch> => {
  const now = Date.now();
  const record: SavedKeywordSearch = {
    ...payload,
    id: `kws-${now}-${Math.random().toString(36).slice(2, 8)}`,
    createdAt: now,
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