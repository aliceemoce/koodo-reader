import {
  KeywordBookHit,
  KeywordMatchMode,
  KeywordSearchBook,
  KeywordSearchProgress,
  KeywordSearchResultPayload,
} from "./types";
import {
  matchChaptersAgainstKeywords,
  sortKeywordBookHits,
} from "./matcher";
import {
  getIndexedBookChapters,
  isUnsupportedKeywordSearchBook,
} from "./extract";

export interface RunKeywordSearchOptions {
  books: KeywordSearchBook[];
  keywords: string[];
  matchMode: KeywordMatchMode;
  forceReindex?: boolean;
  onProgress?: (progress: KeywordSearchProgress) => void;
  onPartial?: (payload: KeywordSearchResultPayload) => void;
  shouldCancel?: () => boolean;
}

export interface RunKeywordSearchResult extends KeywordSearchResultPayload {
  cancelled: boolean;
}

const yieldToMain = async () => {
  const scheduler = (globalThis as any).scheduler;
  if (scheduler && typeof scheduler.yield === "function") {
    try {
      await scheduler.yield();
      return;
    } catch (error) {
      // 回退到定时器让出主线程
    }
  }
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

const YIELD_BUDGET_MS = 24;

export const runKeywordSearch = async (
  options: RunKeywordSearchOptions
): Promise<RunKeywordSearchResult> => {
  const { books, keywords, matchMode, onProgress, onPartial, shouldCancel } =
    options;
  const total = books.length;
  const skippedFormats: Record<string, number> = {};
  const hits: KeywordBookHit[] = [];
  let scannedBooks = 0;
  let skippedBooks = 0;
  let totalHits = 0;
  let cancelled = false;
  let lastPartialAt = 0;
  let lastYieldAt = Date.now();

  const buildPayload = (): KeywordSearchResultPayload => ({
    query: keywords.join(" "),
    keywords,
    matchMode,
    results: sortKeywordBookHits(hits.slice()),
    stats: {
      totalBooks: total,
      scannedBooks,
      matchedBooks: hits.length,
      totalHits,
      skippedBooks,
      skippedFormats: { ...skippedFormats },
    },
  });

  const emitPartial = (force = false) => {
    if (!onPartial) return;
    const now = Date.now();
    if (!force && now - lastPartialAt < 800) return;
    lastPartialAt = now;
    try {
      onPartial(buildPayload());
    } catch (error) {
      console.warn("保存关键词搜索进度失败:", error);
    }
  };

  const emit = (
    phase: KeywordSearchProgress["phase"],
    current: number,
    bookName: string
  ) => {
    onProgress?.({
      phase,
      current,
      total,
      bookName,
      matchedBooks: hits.length,
      totalHits,
      skippedBooks,
    });
  };

  const maybeYield = async () => {
    const now = Date.now();
    if (now - lastYieldAt < YIELD_BUDGET_MS) return;
    lastYieldAt = now;
    await yieldToMain();
  };

  // 只预取下一本，最多同时保留两本书的正文索引，避免大书造成内存峰值。
  type IndexedBook = Awaited<ReturnType<typeof getIndexedBookChapters>>;
  const prefetched = new Map<number, Promise<IndexedBook>>();
  const prefetch = (index: number) => {
    if (
      index < 0 ||
      index >= books.length ||
      prefetched.has(index) ||
      !keywords.length
    ) {
      return;
    }
    const candidate = books[index];
    if (isUnsupportedKeywordSearchBook(candidate)) return;
    const promise = getIndexedBookChapters(candidate, {
      forceReindex: options.forceReindex,
    });
    void promise.catch(() => {});
    prefetched.set(index, promise);
  };
  prefetch(0);

  for (let index = 0; index < books.length; index += 1) {
    if (shouldCancel?.()) {
      cancelled = true;
      break;
    }
    prefetch(index + 1);
    const book = books[index];
    const format = (book.format || "未知").toUpperCase();
    emit("extracting", index, book.name || "未命名书籍");

    if (!keywords.length || isUnsupportedKeywordSearchBook(book)) {
      skippedBooks += 1;
      skippedFormats[format] = (skippedFormats[format] || 0) + 1;
      emit("extracting", index + 1, book.name || "未命名书籍");
      emitPartial();
      await maybeYield();
      continue;
    }

    try {
      const pending = prefetched.get(index);
      prefetched.delete(index);
      const { chapters } = pending
        ? await pending
        : await getIndexedBookChapters(book, {
            forceReindex: options.forceReindex,
          });
      if (shouldCancel?.()) {
        cancelled = true;
        break;
      }
      if (!chapters.length) {
        skippedBooks += 1;
        skippedFormats[format] = (skippedFormats[format] || 0) + 1;
        emit("extracting", index + 1, book.name || "未命名书籍");
        emitPartial();
        await maybeYield();
        continue;
      }
      scannedBooks += 1;
      emit("matching", index, book.name || "未命名书籍");
      const match = matchChaptersAgainstKeywords(
        chapters,
        keywords,
        matchMode
      );
      if (match.matched) {
        totalHits += match.totalHits;
        hits.push({
          bookKey: book.key,
          bookName: book.name || "未命名书籍",
          author: book.author || "",
          format,
          totalHits: match.totalHits,
          keywordHits: match.keywordHits,
          matchedKeywords: match.matchedKeywords,
          snippets: match.snippets,
        });
      }
    } catch (error) {
      console.warn("搜索书籍正文失败，已跳过:", book.name, error);
      skippedBooks += 1;
      skippedFormats[format] = (skippedFormats[format] || 0) + 1;
    }

    emit("extracting", index + 1, book.name || "未命名书籍");
    emitPartial();
    await maybeYield();
  }
  prefetched.clear();

  const results = sortKeywordBookHits(hits);
  const stats = {
    totalBooks: total,
    scannedBooks,
    matchedBooks: results.length,
    totalHits,
    skippedBooks,
    skippedFormats,
  };
  emit("done", cancelled ? scannedBooks : total, "");

  return {
    query: keywords.join(" "),
    keywords,
    matchMode,
    results,
    stats,
    cancelled,
  };
};
