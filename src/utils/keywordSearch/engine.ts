import {
  KeywordBookHit,
  KeywordMatchMode,
  KeywordSearchBook,
  KeywordSearchProgress,
  KeywordSearchResultPayload,
} from "./types";
import { sortKeywordBookHits } from "./matcher";
import {
  buildCorpusKeywordSnapshots,
  buildCorpusSnapshot,
  createCorpusSearchAccumulator,
  ensureUnifiedCorpus,
  getCorpusMatchProgress,
  loadCorpusShard,
  scanCorpusShard,
} from "./corpus";

export interface RunKeywordSearchOptions {
  books: KeywordSearchBook[];
  keywords: string[];
  matchMode: KeywordMatchMode;
  forceReindex?: boolean;
  onProgress?: (progress: KeywordSearchProgress) => void;
  onPartial?: (
    payload: KeywordSearchResultPayload,
    keywordPayloads?: KeywordSearchResultPayload[]
  ) => void;
  shouldCancel?: () => boolean;
}

export interface RunKeywordSearchResult extends KeywordSearchResultPayload {
  cancelled: boolean;
  keywordResults: KeywordSearchResultPayload[];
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

export const runKeywordSearch = async (
  options: RunKeywordSearchOptions
): Promise<RunKeywordSearchResult> => {
  const { books, keywords, matchMode, onProgress, onPartial, shouldCancel } =
    options;
  const total = books.length;
  const skippedFormats: Record<string, number> = {};
  let skippedBooks = 0;
  let unindexedBooks = 0;
  let scannedBooks = 0;
  let totalHits = 0;
  let cancelled = false;
  let lastPartialAt = 0;

  const baseStats = () => ({
    totalBooks: total,
    scannedBooks,
    matchedBooks: 0,
    totalHits,
    skippedBooks,
    skippedFormats: { ...skippedFormats },
    unindexedBooks,
  });

  if (!keywords.length) {
    skippedBooks = total;
    for (const book of books) {
      const format = (book.format || "未知").toUpperCase();
      skippedFormats[format] = (skippedFormats[format] || 0) + 1;
    }
    const stats = baseStats();
    onProgress?.({
      phase: "done",
      current: total,
      total,
      bookName: "",
      matchedBooks: 0,
      totalHits: 0,
      skippedBooks,
    });
    return {
      query: keywords.join(" "),
      keywords,
      matchMode,
      results: [],
      stats,
      cancelled: false,
      keywordResults: [],
    };
  }

  const emitProgress = (progress: KeywordSearchProgress) => {
    onProgress?.(progress);
  };

  // 先把所有书统一构建成连续语料分片。构建过程会增量落盘：
  // 即使第一次构建被中途停止，下次也会从已完成的部分继续。
  const ensured = await ensureUnifiedCorpus({
    books,
    forceReindex: options.forceReindex,
    shouldCancel,
    onProgress: (progress) => {
      emitProgress({
        phase: "extracting",
        current: progress.current,
        total: progress.total,
        bookName: progress.bookName,
        matchedBooks: 0,
        totalHits: 0,
        skippedBooks: 0,
      });
    },
  });
  const manifest = ensured.manifest;
  const activeGenerations = new Map<string, string>();
  for (const book of books) {
    const entry = manifest.books[book.key];
    const format = (book.format || "未知").toUpperCase();
    if (!entry) {
      // 语料清单里没有这本书：它根本没被检索到，不能算作“跳过/无正文”，
      // 否则界面会在只覆盖部分书库时显示“没有找到”。
      unindexedBooks += 1;
      continue;
    }
    if (entry.skipped) {
      skippedBooks += 1;
      skippedFormats[format] = (skippedFormats[format] || 0) + 1;
      continue;
    }
    activeGenerations.set(book.key, entry.generation);
    scannedBooks += 1;
  }

  const bookMap = new Map(books.map((book) => [book.key, book]));
  const accumulator = createCorpusSearchAccumulator(keywords);
  let snapshotBooksEstimate = 0;
  let processedShards = 0;
  const buildPayload = (
    snapshotResults: KeywordBookHit[],
    snapshotTotalHits: number,
    snapshotScannedBooks: number
  ): KeywordSearchResultPayload => ({
    query: keywords.join(" "),
    keywords,
    matchMode,
    results: snapshotResults,
    stats: {
      totalBooks: total,
      scannedBooks: snapshotScannedBooks,
      matchedBooks: snapshotResults.length,
      totalHits: snapshotTotalHits,
      skippedBooks,
      skippedFormats: { ...skippedFormats },
      unindexedBooks,
    },
  });

  const buildKeywordPayloads = (
    snapshotScannedBooks: number
  ): KeywordSearchResultPayload[] => {
    const snapshots = buildCorpusKeywordSnapshots(
      accumulator,
      activeGenerations,
      bookMap
    );
    return snapshots.map((snapshot) => {
      const sortedResults = sortKeywordBookHits(snapshot.results);
      return {
        query: snapshot.keyword,
        keywords: [snapshot.keyword],
        matchMode,
        results: sortedResults,
        stats: {
          totalBooks: total,
          scannedBooks: snapshotScannedBooks,
          matchedBooks: sortedResults.length,
          totalHits: snapshot.totalHits,
          skippedBooks,
          skippedFormats: { ...skippedFormats },
          unindexedBooks,
        },
      };
    });
  };

  const emitPartial = (force = false) => {
    if (!onPartial) return;
    const now = Date.now();
    if (!force && now - lastPartialAt < 800) return;
    lastPartialAt = now;
    try {
      const snapshot = buildCorpusSnapshot(
        accumulator,
        activeGenerations,
        bookMap,
        matchMode
      );
      onPartial(
        buildPayload(
          sortKeywordBookHits(snapshot.results),
          snapshot.totalHits,
          snapshotBooksEstimate
        ),
        buildKeywordPayloads(snapshotBooksEstimate)
      );
    } catch (error) {
      console.warn("保存关键词搜索进度失败:", error);
    }
  };

  if (ensured.cancelled) {
    const stats = baseStats();
    onProgress?.({
      phase: "done",
      current: scannedBooks,
      total,
      bookName: "",
      matchedBooks: 0,
      totalHits: 0,
      skippedBooks,
    });
    return {
      query: keywords.join(" "),
      keywords,
      matchMode,
      results: [],
      stats,
      cancelled: true,
      keywordResults: buildKeywordPayloads(snapshotBooksEstimate),
    };
  }

  const shardCount = manifest.shardCount;

  for (let shardId = 0; shardId < shardCount; shardId += 1) {
    if (shouldCancel?.()) {
      cancelled = true;
      break;
    }
    const shard = await loadCorpusShard(shardId);
    processedShards += 1;
    if (shard) {
      const scanCancelled = scanCorpusShard(
        accumulator,
        shard,
        activeGenerations,
        { shouldCancel }
      );
      if (scanCancelled || shouldCancel?.()) {
        cancelled = true;
      }
    }
    snapshotBooksEstimate = Math.round(
      (scannedBooks * processedShards) / Math.max(1, shardCount)
    );
    const progressCounts = getCorpusMatchProgress(accumulator, matchMode);
    emitProgress({
      phase: "matching",
      current: processedShards,
      total: shardCount,
      bookName: `语料分片 ${processedShards}/${shardCount}`,
      matchedBooks: progressCounts.matchedBooks,
      totalHits: progressCounts.totalHits,
      skippedBooks,
    });
    emitPartial();
    if (cancelled) break;
    await yieldToMain();
  }

  const finalSnapshot = buildCorpusSnapshot(
    accumulator,
    activeGenerations,
    bookMap,
    matchMode
  );
  const results = sortKeywordBookHits(finalSnapshot.results);
  totalHits = finalSnapshot.totalHits;
  const finalScannedBooks = cancelled
    ? snapshotBooksEstimate
    : scannedBooks;
  const payload = buildPayload(results, totalHits, finalScannedBooks);
  if (cancelled) emitPartial(true);

  emitProgress({
    phase: "done",
    current: cancelled ? finalScannedBooks : total,
    total,
    bookName: "",
    matchedBooks: results.length,
    totalHits,
    skippedBooks,
  });

  return {
    ...payload,
    cancelled,
    keywordResults: buildKeywordPayloads(finalScannedBooks),
  };
};
