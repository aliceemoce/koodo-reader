/**
 * Koodo Reader 网络书：接入开源阅读（Legado）书源。
 *
 * 书源规则执行引擎来自 ColorTxt 的 TypeScript 实现（与 Koodo 同为 Electron + TS），
 * 本文件负责：
 *  - 书源导入 / 列表 / 启停 / 删除
 *  - 跨书源搜索
 *  - 书籍详情、目录、章节正文（走本地章节缓存）
 *  - 网络书元数据持久化（<storagePath>/book-source/network-books.json）
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  parseBookSourceJson,
  type Book,
  type BookChapter,
  type BookSourceRecord,
  type SearchBookItem,
} from "@shared/bookSource/types";
import {
  searchMatchTier,
  searchResultRelevance,
} from "@shared/bookSource/url";

import { registerColortxtLocalProtocol } from "./main/colortxtLocalProtocol";
import {
  deleteBookSources,
  getBookSource,
  listBookSources,
  listEnabledTextSources,
  saveBookSource,
  toggleBookSource,
} from "./main/bookSource/store/bookSourceStore";
import {
  getBookInfo,
  getChapterList,
  searchBook,
} from "./main/bookSource/engine/webBook";
import { getChapterContentWithCache } from "./main/bookSource/engine/getChapterContentWithCache";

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
  chapters?: BookChapter[];
  chaptersFetchedAt?: number;
  chapterIndex?: number;
  updatedAt?: number;
};

type NetworkBookFile = {
  books: Record<string, NetworkBookMeta>;
};

let protocolRegistered = false;
function ensureProtocol(): void {
  if (protocolRegistered) return;
  protocolRegistered = true;
  try {
    registerColortxtLocalProtocol();
  } catch (error) {
    console.error("[book-source] register protocol failed:", error);
  }
}

function bookSourceDir(storagePath: string): string {
  return path.join(storagePath, "book-source");
}

function networkBookFilePath(storagePath: string): string {
  return path.join(bookSourceDir(storagePath), "network-books.json");
}

function chapterCacheDir(storagePath: string): string {
  return path.join(bookSourceDir(storagePath), "cache");
}

function readNetworkBooks(storagePath: string): NetworkBookFile {
  const file = networkBookFilePath(storagePath);
  try {
    if (!fs.existsSync(file)) return { books: {} };
    const raw = fs.readFileSync(file, "utf-8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && parsed.books) {
      return parsed as NetworkBookFile;
    }
  } catch (error) {
    console.error("[book-source] read network-books.json failed:", error);
  }
  return { books: {} };
}

function writeNetworkBooks(storagePath: string, data: NetworkBookFile): void {
  const dir = bookSourceDir(storagePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const file = networkBookFilePath(storagePath);
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf-8");
  fs.renameSync(tmp, file);
}

function networkBookKey(sourceUrl: string, bookUrl: string): string {
  const hash = createHash("md5")
    .update(sourceUrl + "\n" + bookUrl)
    .digest("hex")
    .slice(0, 16);
  return "nb_" + hash;
}

function metaToEngineBook(meta: NetworkBookMeta): Book {
  return {
    name: meta.name,
    author: meta.author,
    intro: meta.intro || "",
    coverUrl: meta.coverUrl || "",
    coverSourceUrl: meta.coverSourceUrl,
    kind: meta.kind || "",
    wordCount: meta.wordCount,
    lastChapter: meta.lastChapter,
    tocUrl: meta.tocUrl || meta.bookUrl,
    bookUrl: meta.bookUrl,
    origin: meta.sourceUrl,
    originName: meta.sourceName,
    variable: meta.variable,
    infoHtml: meta.infoHtml,
    infoUrl: meta.infoUrl,
    tocHtml: meta.tocHtml,
  };
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message || String(error);
  return String(error);
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(label + " 超时"));
    }, ms);
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

type Payload = Record<string, any>;

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

async function importSources(payload: Payload): Promise<any> {
  let text = asString(payload.text);
  const url = asString(payload.url).trim();
  if (!text && url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    try {
      const response = await fetch(url, {
        signal: controller.signal,
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        },
      });
      if (!response.ok) {
        throw new Error("下载书源失败: HTTP " + response.status);
      }
      text = await response.text();
    } finally {
      clearTimeout(timer);
    }
  }
  const sources = parseBookSourceJson(text);
  if (!sources.length) {
    return {
      imported: 0,
      updated: 0,
      total: 0,
      invalid: 1,
      error: "没有解析到有效的文本类型书源",
    };
  }
  let imported = 0;
  let updated = 0;
  let failed = 0;
  for (const source of sources) {
    try {
      const existing = getBookSource(source.bookSourceUrl);
      saveBookSource(source);
      if (existing) updated += 1;
      else imported += 1;
    } catch (error) {
      console.error("[book-source] save source failed:", error);
      failed += 1;
    }
  }
  return {
    imported,
    updated,
    total: sources.length,
    invalid: failed,
  };
}

async function searchAll(payload: Payload): Promise<any> {
  const key = asString(payload.key).trim();
  if (!key) throw new Error("搜索关键词不能为空");
  const scope: string[] = Array.isArray(payload.sourceUrls)
    ? payload.sourceUrls.filter((u: unknown): u is string => typeof u === "string")
    : [];
  const precisionSearch = payload.precisionSearch === true;
  let sources: BookSourceRecord[];
  if (scope.length) {
    sources = [];
    const seen = new Set<string>();
    for (const url of scope) {
      if (seen.has(url)) continue;
      seen.add(url);
      const source = getBookSource(url);
      if (source && source.searchUrl?.trim()) sources.push(source);
    }
  } else {
    sources = listEnabledTextSources().filter((s) => s.searchUrl?.trim());
  }

  const stats: Array<{
    url: string;
    name: string;
    count: number;
    failed: boolean;
    error?: string;
  }> = new Array(sources.length);

  let items: SearchBookItem[] = [];
  await mapLimit(sources, 4, async (source, index) => {
    const logs: string[] = [];
    try {
      const found = await withTimeout(
        searchBook(source, key, 1, logs),
        30000,
        "[" + source.bookSourceName + "] 搜索"
      );
      let filtered = found;
      if (precisionSearch) {
        filtered = found.filter(
          (item) => searchMatchTier(item.name, item.author, key) !== "other"
        );
      }
      stats[index] = {
        url: source.bookSourceUrl,
        name: source.bookSourceName,
        count: filtered.length,
        failed: false,
      };
      items.push(...filtered);
    } catch (error) {
      stats[index] = {
        url: source.bookSourceUrl,
        name: source.bookSourceName,
        count: 0,
        failed: true,
        error: errorMessage(error),
      };
    }
  });

  items = items
    .slice()
    .sort(
      (a, b) =>
        searchResultRelevance(b.name, b.author, key) -
        searchResultRelevance(a.name, a.author, key)
    )
    .slice(0, 2000);

  return { items, stats };
}

async function mapLimit<T>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<void>
): Promise<void> {
  let cursor = 0;
  const runners = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (cursor < items.length) {
        const index = cursor++;
        await worker(items[index], index);
      }
    }
  );
  await Promise.all(runners);
}

async function handleGetBookInfo(payload: Payload): Promise<Book> {
  const sourceUrl = asString(payload.sourceUrl);
  const source = getBookSource(sourceUrl);
  if (!source) throw new Error("书源不存在");
  const logs: string[] = [];
  try {
    const detail = await getBookInfo(
      source,
      asString(payload.bookUrl),
      asString(payload.name),
      asString(payload.author),
      logs,
      payload.seed && typeof payload.seed === "object" ? payload.seed : {}
    );
    return detail;
  } catch (error) {
    const detail = errorMessage(error);
    console.error("[book-source] getBookInfo failed:", detail, logs);
    throw new Error(detail);
  }
}

async function handleGetChapterList(payload: Payload): Promise<BookChapter[]> {
  const sourceUrl = asString(payload.sourceUrl);
  const source = getBookSource(sourceUrl);
  if (!source) throw new Error("书源不存在");
  const book = payload.book as NetworkBookMeta | Book | undefined;
  if (!book || typeof book.bookUrl !== "string") throw new Error("参数无效");
  const logs: string[] = [];
  try {
    const chapters = await getChapterList(
      source,
      "sourceUrl" in book && !("origin" in book)
        ? metaToEngineBook(book as NetworkBookMeta)
        : (book as Book),
      logs
    );
    return chapters;
  } catch (error) {
    console.error("[book-source] getChapterList failed:", error, logs);
    throw new Error(errorMessage(error));
  }
}

async function handleGetChapterContent(
  payload: Payload,
  storagePath: string
): Promise<{ content: string; displayTitle: string; fromCache: boolean }> {
  const sourceUrl = asString(payload.sourceUrl);
  const source = getBookSource(sourceUrl);
  if (!source) throw new Error("书源不存在");
  const meta = payload.book as NetworkBookMeta;
  if (!meta || typeof meta.bookUrl !== "string") throw new Error("参数无效");
  const chapterIndex = Number(payload.chapterIndex);
  const chapters = Array.isArray(meta.chapters) ? meta.chapters : [];
  if (!Number.isFinite(chapterIndex) || chapterIndex < 0 || chapterIndex >= chapters.length) {
    throw new Error("章节不存在");
  }
  const chapter = chapters[chapterIndex];
  if (!chapter || chapter.isVolume) throw new Error("章节不存在");
  const nextChapterUrl =
    chapterIndex + 1 < chapters.length ? chapters[chapterIndex + 1].url : undefined;
  const chapterUrls = chapters
    .filter((c) => !c.isVolume)
    .map((c) => c.url);
  const logs: string[] = [];
  try {
    const result = await getChapterContentWithCache(
      source,
      chapter.url,
      metaToEngineBook(meta),
      {
        title: chapter.title,
        url: chapter.url,
        index: chapterIndex,
        isVolume: Boolean(chapter.isVolume),
        tag: chapter.tag,
      },
      logs,
      nextChapterUrl,
      {
        cacheDir: chapterCacheDir(storagePath),
        preferCache: payload.preferCache !== false,
        chapterUrls,
      }
    );
    return {
      content: result.content,
      displayTitle: result.displayTitle || chapter.title,
      fromCache: result.fromCache,
    };
  } catch (error) {
    console.error("[book-source] getChapterContent failed:", error, logs);
    throw new Error(errorMessage(error));
  }
}

function handleAddNetworkBook(payload: Payload, storagePath: string): NetworkBookMeta {
  const input = (payload.meta || {}) as Partial<NetworkBookMeta>;
  const sourceUrl = asString(input.sourceUrl);
  const bookUrl = asString(input.bookUrl);
  if (!sourceUrl || !bookUrl) throw new Error("缺少书源或书籍地址");
  const key = networkBookKey(sourceUrl, bookUrl);
  const file = readNetworkBooks(storagePath);
  const existing = file.books[key];
  const meta: NetworkBookMeta = {
    ...existing,
    ...input,
    key,
    sourceUrl,
    sourceName: asString(input.sourceName, existing?.sourceName || ""),
    bookUrl,
    name: asString(input.name, existing?.name || "未命名"),
    author: asString(input.author, existing?.author || ""),
    intro: asString(input.intro, existing?.intro || ""),
    kind: asString(input.kind, existing?.kind || ""),
    // 章节缓存按书籍地址失效：换了详情/目录来源时清掉旧章节
    chapters:
      existing && existing.bookUrl === bookUrl && existing.chapters
        ? existing.chapters
        : input.chapters,
    chaptersFetchedAt:
      existing && existing.bookUrl === bookUrl && existing.chapters
        ? existing.chaptersFetchedAt
        : 0,
    chapterIndex: existing?.chapterIndex ?? input.chapterIndex ?? 0,
    updatedAt: Date.now(),
  };
  file.books[key] = meta;
  writeNetworkBooks(storagePath, file);
  return meta;
}

function handleUpdateNetworkBook(
  payload: Payload,
  storagePath: string
): NetworkBookMeta {
  const key = asString(payload.key);
  if (!key) throw new Error("缺少书籍 key");
  const file = readNetworkBooks(storagePath);
  const existing = file.books[key];
  if (!existing) throw new Error("网络书不存在");
  const patch = (payload.patch || {}) as Partial<NetworkBookMeta>;
  const meta: NetworkBookMeta = {
    ...existing,
    ...patch,
    key,
    updatedAt: Date.now(),
  };
  file.books[key] = meta;
  writeNetworkBooks(storagePath, file);
  return meta;
}

function handleListNetworkBooks(storagePath: string): NetworkBookMeta[] {
  const file = readNetworkBooks(storagePath);
  return Object.values(file.books);
}

function handleGetNetworkBook(key: string, storagePath: string): NetworkBookMeta | null {
  if (!key) return null;
  const file = readNetworkBooks(storagePath);
  return file.books[key] || null;
}

function handleDeleteNetworkBook(key: string, storagePath: string): boolean {
  if (!key) return false;
  const file = readNetworkBooks(storagePath);
  if (!file.books[key]) return false;
  delete file.books[key];
  writeNetworkBooks(storagePath, file);
  return true;
}

/**
 * 统一入口：ipcMain.handle("book-source-command", (event, request) => ...)
 * request = { action, storagePath, payload }
 */
export async function handleBookSourceCommand(request: Payload): Promise<any> {
  ensureProtocol();
  const action = asString(request?.action);
  const storagePath = asString(request?.storagePath);
  const payload: Payload = request?.payload || {};
  switch (action) {
    case "listSources":
      return { ok: true, data: listBookSources() };
    case "importSources":
      return { ok: true, data: await importSources(payload) };
    case "deleteSources": {
      const urls = Array.isArray(payload.urls)
        ? payload.urls.filter((u: unknown): u is string => typeof u === "string")
        : [];
      return { ok: true, data: { deleted: deleteBookSources(urls) } };
    }
    case "toggleSource":
      toggleBookSource(asString(payload.url), payload.enabled !== false);
      return { ok: true, data: { ok: true } };
    case "search":
      return { ok: true, data: await searchAll(payload) };
    case "getBookInfo":
      return { ok: true, data: await handleGetBookInfo(payload) };
    case "getChapterList":
      return { ok: true, data: await handleGetChapterList(payload) };
    case "getChapterContent": {
      if (!storagePath) throw new Error("缺少数据目录");
      return {
        ok: true,
        data: await handleGetChapterContent(payload, storagePath),
      };
    }
    case "addNetworkBook": {
      if (!storagePath) throw new Error("缺少数据目录");
      return {
        ok: true,
        data: { meta: handleAddNetworkBook(payload, storagePath) },
      };
    }
    case "updateNetworkBook": {
      if (!storagePath) throw new Error("缺少数据目录");
      return {
        ok: true,
        data: { meta: handleUpdateNetworkBook(payload, storagePath) },
      };
    }
    case "listNetworkBooks": {
      if (!storagePath) throw new Error("缺少数据目录");
      return { ok: true, data: handleListNetworkBooks(storagePath) };
    }
    case "getNetworkBook": {
      if (!storagePath) throw new Error("缺少数据目录");
      return {
        ok: true,
        data: handleGetNetworkBook(asString(payload.key), storagePath),
      };
    }
    case "deleteNetworkBook": {
      if (!storagePath) throw new Error("缺少数据目录");
      return {
        ok: true,
        data: {
          deleted: handleDeleteNetworkBook(asString(payload.key), storagePath),
        },
      };
    }
    default:
      throw new Error("未知指令: " + action);
  }
}
