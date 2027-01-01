import { getStorageLocation } from "../common";

declare var window: any;

export type NetworkChapter = {
  title: string;
  url: string;
  isVolume?: boolean;
  isVip?: boolean;
  isPay?: boolean;
  tag?: string;
};

export type NetworkBookMeta = {
  key: string;
  sourceUrl: string;
  sourceName: string;
  bookUrl: string;
  tocUrl?: string;
  name: string;
  author: string;
  intro: string;
  kind: string;
  wordCount?: string;
  lastChapter?: string;
  coverUrl?: string;
  coverSourceUrl?: string;
  variable?: Record<string, string>;
  infoHtml?: string;
  infoUrl?: string;
  tocHtml?: string;
  chapters?: NetworkChapter[];
  chaptersFetchedAt?: number;
  chapterIndex?: number;
  updatedAt?: number;
};

export type BookSourceItem = {
  bookSourceUrl: string;
  bookSourceName: string;
  bookSourceGroup?: string;
  enabled: boolean;
  bookSourceType: number;
  lastUpdateTime: number;
  hasSearchUrl: boolean;
  hasExploreUrl: boolean;
};

export type NetworkSearchItem = {
  id: string;
  name: string;
  author: string;
  kind?: string;
  wordCount?: string;
  intro?: string;
  lastChapter?: string;
  coverUrl?: string;
  coverSourceUrl?: string;
  bookUrl: string;
  origin: string;
  originName: string;
  variable?: Record<string, string>;
  infoHtml?: string;
  infoUrl?: string;
  tocUrl?: string;
  origins?: string[];
  originNames?: string[];
  originCount?: number;
};

export type NetworkSearchProgress = {
  searchId: string;
  completed: number;
  total: number;
  foundCount: number;
  failedCount: number;
};

export type NetworkSearchStat = {
  url: string;
  name: string;
  count: number;
  failed: boolean;
  error?: string;
};

export async function invokeBookSource<T = any>(
  action: string,
  payload: Record<string, any> = {},
  storagePath?: string
): Promise<T> {
  if (!window?.electronAPI?.invoke) {
    throw new Error("仅桌面版支持网络书源");
  }
  const response = await window.electronAPI.invoke("book-source-command", {
    action,
    payload,
    storagePath: storagePath || getStorageLocation(),
  });
  if (!response || response.ok === false) {
    throw new Error((response && response.error) || "书源操作失败");
  }
  return response.data as T;
}

export const listBookSources = () =>
  invokeBookSource<BookSourceItem[]>("listSources");

export const importBookSources = (input: { text?: string; url?: string }) =>
  invokeBookSource<{
    imported: number;
    updated: number;
    total: number;
    invalid: number;
    error?: string;
  }>("importSources", input);

export const deleteBookSources = (urls: string[]) =>
  invokeBookSource<{ deleted: number }>("deleteSources", { urls });

export const toggleBookSource = (url: string, enabled: boolean) =>
  invokeBookSource<{ ok: boolean }>("toggleSource", { url, enabled });

export const toggleAllBookSources = (enabled: boolean) =>
  invokeBookSource<{ changed: number; enabled: boolean }>("toggleAllSources", {
    enabled,
  });

export const searchNetworkBooks = (
  key: string,
  sourceUrls?: string[],
  searchId?: string
) =>
  invokeBookSource<{
    items: NetworkSearchItem[];
    stats: NetworkSearchStat[];
    cancelled?: boolean;
    foundCount?: number;
    totalSources?: number;
    searchId?: string;
  }>("search", {
    key,
    ...(sourceUrls && sourceUrls.length ? { sourceUrls } : {}),
    ...(searchId ? { searchId } : {}),
  });

export const cancelNetworkSearch = (searchId: string) =>
  invokeBookSource<{ cancelled: boolean }>("cancelSearch", { searchId });

export const onNetworkSearchProgress = (
  listener: (progress: NetworkSearchProgress) => void
): (() => void) => {
  if (!window?.electronAPI?.on) return () => {};
  return window.electronAPI.on("book-source-search-progress", listener);
};

export const addNetworkBook = (meta: Partial<NetworkBookMeta>) =>
  invokeBookSource<{ meta: NetworkBookMeta }>("addNetworkBook", { meta });

export const updateNetworkBook = (
  key: string,
  patch: Partial<NetworkBookMeta>
) =>
  invokeBookSource<{ meta: NetworkBookMeta }>("updateNetworkBook", {
    key,
    patch,
  });

export const getNetworkBook = (key: string) =>
  invokeBookSource<NetworkBookMeta | null>("getNetworkBook", { key });

export type NetworkChapterContent = {
  content: string;
  displayTitle: string;
  fromCache: boolean;
  fallbackSourceUrl?: string;
  fallbackSourceName?: string;
};

export const listNetworkBooks = () =>
  invokeBookSource<NetworkBookMeta[]>("listNetworkBooks");

export const deleteNetworkBook = (key: string) =>
  invokeBookSource<{ deleted: boolean }>("deleteNetworkBook", { key });