import localforage from "localforage";
import { unzlibSync, zlibSync } from "fflate";
import { getBookIndexSignature, getIndexedBookChapters, isUnsupportedKeywordSearchBook } from "./extract";
import { normalizeSearchText } from "./matcher";
import {
  KeywordBookHit,
  KeywordMatchMode,
  KeywordSearchBook,
  KeywordSnippet,
} from "./types";

const CORPUS_VERSION = 1;
export const CORPUS_SHARD_TARGET_CHARS = 4_000_000;
const SNIPPET_CONTEXT_BEFORE = 48;
const SNIPPET_CONTEXT_AFTER = 72;
const SAMPLE_MATCHES_PER_KEYWORD = 20;
const PERSIST_INTERVAL_MS = 2500;

// 取样必须可复现，避免同一本书同一关键词每次搜索得到不同片段。
const deterministicSampleRandom = (seed: number): number => {
  let x = (seed + 0x6d2b79f5) | 0;
  x = Math.imul(x ^ (x >>> 15), x | 1);
  x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
  return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
};

const corpusStore = localforage.createInstance({
  name: "koodo-reader-keyword-search-corpus",
  storeName: "corpus",
});

const MANIFEST_KEY = "manifest";
const SHARD_PREFIX = "shard-";
const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();

export interface CorpusBookEntry {
  signature: string;
  generation: string;
  skipped: boolean;
  format: string;
}

export interface CorpusManifest {
  version: number;
  shardSize: number;
  shardCount: number;
  books: Record<string, CorpusBookEntry>;
  updatedAt: number;
}

export interface CorpusSegment {
  bookKey: string;
  generation: string;
  chapterIndex: number;
  chapterLabel: string;
  start: number;
  end: number;
}

export interface CorpusShardRecord {
  version: number;
  compressedText: Uint8Array;
  segments: CorpusSegment[];
}

export interface CorpusShardText {
  text: string;
  segments: CorpusSegment[];
}

interface TailShard extends CorpusShardText {
  id: number;
}

export interface EnsureCorpusProgress {
  current: number;
  total: number;
  bookName: string;
}

export interface EnsureCorpusResult {
  manifest: CorpusManifest;
  cancelled: boolean;
}

interface PendingBook {
  book: KeywordSearchBook;
  signature: string;
}

let generationSeq = 0;
const makeGeneration = (): string =>
  `${Date.now().toString(36)}-${(generationSeq += 1).toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 8)}`;

const createManifest = (): CorpusManifest => ({
  version: CORPUS_VERSION,
  shardSize: CORPUS_SHARD_TARGET_CHARS,
  shardCount: 0,
  books: {},
  updatedAt: Date.now(),
});

export const loadCorpusManifest = async (): Promise<CorpusManifest | null> => {
  try {
    const manifest = await corpusStore.getItem<CorpusManifest>(MANIFEST_KEY);
    if (
      !manifest ||
      manifest.version !== CORPUS_VERSION ||
      manifest.shardSize !== CORPUS_SHARD_TARGET_CHARS ||
      !manifest.books
    ) {
      return null;
    }
    return manifest;
  } catch (error) {
    console.warn("读取统一语料索引清单失败:", error);
    return null;
  }
};

const persistManifest = async (manifest: CorpusManifest): Promise<void> => {
  manifest.updatedAt = Date.now();
  await corpusStore.setItem(MANIFEST_KEY, manifest);
};

const encodeShardText = (text: string): Uint8Array =>
  zlibSync(utf8Encoder.encode(text), { level: 1 });

const decodeShardText = (compressed: Uint8Array): string => {
  const bytes =
    compressed instanceof Uint8Array
      ? compressed
      : new Uint8Array(compressed as any);
  return utf8Decoder.decode(unzlibSync(bytes));
};

const persistShard = async (
  id: number,
  shard: CorpusShardText
): Promise<void> => {
  const record: CorpusShardRecord = {
    version: CORPUS_VERSION,
    compressedText: encodeShardText(shard.text),
    segments: shard.segments,
  };
  await corpusStore.setItem(`${SHARD_PREFIX}${id}`, record);
};

export const loadCorpusShard = async (
  id: number
): Promise<CorpusShardText | null> => {
  try {
    const record = await corpusStore.getItem<CorpusShardRecord>(
      `${SHARD_PREFIX}${id}`
    );
    if (!record || !record.compressedText || !Array.isArray(record.segments)) {
      return null;
    }
    return {
      text: decodeShardText(record.compressedText),
      segments: record.segments,
    };
  } catch (error) {
    console.warn("读取统一语料分片失败:", id, error);
    return null;
  }
};

export const clearUnifiedCorpus = async (): Promise<void> => {
  await corpusStore.clear();
};

/**
 * 将书籍章节统一拼成语料分片（不区分单本书边界）。
 * 分片只按字符总量切分，因此同样文字无论拆在一本书还是多本书里，
 * 生成的分片数量与检索扫描量一致。
 */
export const ensureUnifiedCorpus = async (options: {
  books: KeywordSearchBook[];
  forceReindex?: boolean;
  onProgress?: (progress: EnsureCorpusProgress) => void;
  shouldCancel?: () => boolean;
}): Promise<EnsureCorpusResult> => {
  const { books, forceReindex, onProgress, shouldCancel } = options;
  const total = books.length;
  let manifest: CorpusManifest | null = null;

  if (forceReindex) {
    await clearUnifiedCorpus();
  } else {
    manifest = await loadCorpusManifest();
    if (!manifest) {
      await clearUnifiedCorpus();
    }
  }
  if (!manifest) manifest = createManifest();

  const currentKeys = new Set<string>();
  const pending: PendingBook[] = [];
  for (const book of books) {
    if (!book || !book.key) continue;
    currentKeys.add(book.key);
    const signature = getBookIndexSignature(book);
    const entry = manifest.books[book.key];
    if (!entry || entry.signature !== signature) {
      pending.push({ book, signature });
    }
  }

  let removedAny = false;
  for (const key of Object.keys(manifest.books)) {
    if (!currentKeys.has(key)) {
      delete manifest.books[key];
      removedAny = true;
    }
  }
  if (removedAny) await persistManifest(manifest);

  if (pending.length === 0) {
    return { manifest, cancelled: false };
  }

  let tail: TailShard | null = null;
  let tailDirty = false;
  let manifestDirty = false;
  let processed = total - pending.length;
  let lastPersistAt = Date.now();
  let cancelled = false;

  const ensureTail = async (): Promise<TailShard> => {
    if (tail) return tail;
    if (manifest!.shardCount === 0) {
      tail = { id: 0, text: "", segments: [] };
      manifest!.shardCount = 1;
      manifestDirty = true;
      return tail;
    }
    const id = manifest!.shardCount - 1;
    const loaded = await loadCorpusShard(id);
    tail = loaded
      ? { id, text: loaded.text, segments: loaded.segments }
      : { id, text: "", segments: [] };
    return tail;
  };

  const persistTail = async (): Promise<void> => {
    if (!tail || !tailDirty) return;
    if (!tail.text.length && !tail.segments.length) return;
    await persistShard(tail.id, tail);
    tailDirty = false;
    manifestDirty = true;
  };

  const persistNow = async (): Promise<void> => {
    if (!tailDirty && !manifestDirty) return;
    await persistTail();
    if (manifestDirty) {
      await persistManifest(manifest!);
      manifestDirty = false;
    }
    lastPersistAt = Date.now();
  };

  const appendChapters = async (
    book: KeywordSearchBook,
    generation: string,
    chapters: { label: string; text: string }[]
  ): Promise<boolean> => {
    let appended = false;
    for (let chapterIndex = 0; chapterIndex < chapters.length; chapterIndex += 1) {
      const chapter = chapters[chapterIndex];
      const text = normalizeSearchText(chapter?.text || "");
      if (!text) continue;
      let current = await ensureTail();
      if (
        current.text.length > 0 &&
        current.text.length + text.length > manifest!.shardSize
      ) {
        await persistTail();
        current = {
          id: manifest!.shardCount,
          text: "",
          segments: [],
        };
        manifest!.shardCount += 1;
        tail = current;
        manifestDirty = true;
      }
      const start = current.text.length;
      current.text += text;
      current.segments.push({
        bookKey: book.key,
        generation,
        chapterIndex,
        chapterLabel: chapter.label || "正文",
        start,
        end: current.text.length,
      });
      appended = true;
      tailDirty = true;
      manifestDirty = true;
    }
    return appended;
  };

  type FetchResult = Awaited<ReturnType<typeof getIndexedBookChapters>>;
  const fetchBook = (item: PendingBook): Promise<FetchResult> | null => {
    if (isUnsupportedKeywordSearchBook(item.book)) return null;
    return getIndexedBookChapters(item.book, {
      forceReindex: Boolean(forceReindex),
    });
  };

  let prefetched: { index: number; promise: Promise<FetchResult> | null } | null =
    null;
  const preFetch = (index: number) => {
    if (index < 0 || index >= pending.length) return null;
    if (prefetched && prefetched.index === index) return prefetched.promise;
    const promise = fetchBook(pending[index]);
    if (promise) void promise.catch(() => {});
    prefetched = { index, promise };
    return promise;
  };
  preFetch(0);

  try {
    for (let i = 0; i < pending.length; i += 1) {
      if (shouldCancel?.()) {
        cancelled = true;
        break;
      }
      const item = pending[i];
      const book = item.book;
      const format = (book.format || "未知").toUpperCase();
      onProgress?.({
        current: processed,
        total,
        bookName: book.name || "未命名书籍",
      });

      const generation = makeGeneration();
      const takePrefetched = (): Promise<FetchResult> | null => {
        const state = prefetched as {
          index: number;
          promise: Promise<FetchResult> | null;
        } | null;
        prefetched = null;
        if (state && state.index === i) return state.promise;
        const fallback = fetchBook(pending[i]);
        if (fallback) void fallback.catch(() => {});
        return fallback;
      };
      const promise = takePrefetched();
      preFetch(i + 1);

      let chapters: { label: string; text: string }[] = [];
      let skipped = isUnsupportedKeywordSearchBook(book);
      if (!skipped) {
        try {
          const result = promise ? await promise : await getIndexedBookChapters(book, { forceReindex: Boolean(forceReindex) });
          chapters = result.chapters || [];
        } catch (error) {
          console.warn("构建统一语料时读取书籍失败，已跳过:", book.name, error);
          chapters = [];
        }
      }
      if (shouldCancel?.()) {
        cancelled = true;
        break;
      }
      if (!skipped && chapters.length > 0) {
        const appended = await appendChapters(book, generation, chapters);
        if (!appended) skipped = true;
      } else {
        skipped = true;
      }

      manifest.books[book.key] = {
        signature: item.signature,
        generation,
        skipped,
        format,
      };
      manifestDirty = true;
      processed += 1;
      onProgress?.({
        current: processed,
        total,
        bookName: book.name || "未命名书籍",
      });
      const now = Date.now();
      if (now - lastPersistAt >= PERSIST_INTERVAL_MS) {
        await persistNow();
      } else if (i > 0 && i % 50 === 0) {
        // 给界面与保存队列让出主线程
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    }
  } finally {
    await persistNow();
  }

  return { manifest: manifest!, cancelled };
};

export interface CorpusSearchSample {
  chapter: string;
  text: string;
  keyword: string;
  order: number;
}

interface BookAccumulator {
  keywordHits: Record<string, number>;
  sampleCounts: Map<string, number>;
  samples: Map<string, CorpusSearchSample[]>;
}

export interface CorpusSearchAccumulator {
  books: Map<string, BookAccumulator>;
  keywords: string[];
  order: number;
}

const createBookAccumulator = (keywords: string[]): BookAccumulator => {
  const keywordHits: Record<string, number> = {};
  keywords.forEach((keyword) => {
    keywordHits[keyword] = 0;
  });
  return {
    keywordHits,
    sampleCounts: new Map(),
    samples: new Map(),
  };
};

export const createCorpusSearchAccumulator = (
  keywords: string[]
): CorpusSearchAccumulator => ({
  books: new Map(),
  keywords,
  order: 0,
});

export interface ScanCorpusShardOptions {
  maxSamplesPerKeyword?: number;
  shouldCancel?: () => boolean;
}

/**
 * 在一个统一语料分片上扫描所有关键词。分片文本是一整段连续字符串，
 * 每个关键词只做一次 indexOf 全片扫描，不按书籍数量执行额外检索。
 */
export const scanCorpusShard = (
  accumulator: CorpusSearchAccumulator,
  shard: CorpusShardText,
  activeGenerations: Map<string, string>,
  options: ScanCorpusShardOptions = {}
): boolean => {
  const { keywords } = accumulator;
  const { segments, text } = shard;
  if (!text || !segments.length || !keywords.length) return false;
  const sampleLimit = options.maxSamplesPerKeyword ?? SAMPLE_MATCHES_PER_KEYWORD;
  const needsCaseFold = keywords.some((keyword) =>
    /[A-Za-z\u00C0-\u024F\u0370-\u03FF\u0400-\u04FF]/.test(keyword)
  );
  const haystack = needsCaseFold ? text.toLocaleLowerCase() : text;
  const lengthDelta = haystack.length - text.length;
  const source = haystack;
  let cancelled = false;

  for (const keyword of keywords) {
    if (options.shouldCancel?.()) {
      cancelled = true;
      break;
    }
    const needle = keyword.toLocaleLowerCase();
    if (!needle) continue;
    const needleLength = needle.length;
    const maxStart = haystack.length - needleLength;
    let from = 0;
    let segmentIndex = 0;
    let hitsThisKeyword = 0;
    while (from <= maxStart) {
      if (hitsThisKeyword > 0 && hitsThisKeyword % 20000 === 0 && options.shouldCancel?.()) {
        cancelled = true;
        break;
      }
      const index = haystack.indexOf(needle, from);
      if (index === -1) break;
      while (segmentIndex < segments.length && segments[segmentIndex].end <= index) {
        segmentIndex += 1;
      }
      const segment = segments[segmentIndex];
      if (!segment) break;
      if (lengthDelta !== 0 && index + needleLength > segment.end) {
        // 极少数大小写转换会改变字符串长度，保守跳过跨段命中
        from = index + 1;
        continue;
      }
      if (index + needleLength > segment.end) {
        from = index + 1;
        continue;
      }
      if (activeGenerations.get(segment.bookKey) !== segment.generation) {
        from = index + needleLength;
        continue;
      }

      let bookAcc = accumulator.books.get(segment.bookKey);
      if (!bookAcc) {
        bookAcc = createBookAccumulator(keywords);
        accumulator.books.set(segment.bookKey, bookAcc);
      }
      bookAcc.keywordHits[keyword] = (bookAcc.keywordHits[keyword] || 0) + 1;
      hitsThisKeyword += 1;

      const count = (bookAcc.sampleCounts.get(keyword) || 0) + 1;
      bookAcc.sampleCounts.set(keyword, count);
      let samples = bookAcc.samples.get(keyword);
      if (!samples) {
        samples = [];
        bookAcc.samples.set(keyword, samples);
      }
      if (sampleLimit > 0) {
        let slot = -1;
        if (samples.length < sampleLimit) {
          slot = samples.length;
        } else {
          // 蓄水池抽样：常见词命中极多时仍保持均匀、固定上限的上下文样本；
          // 用确定性伪随机序列保证结果可复现。
          const replaceIndex = Math.floor(
            deterministicSampleRandom(
              Math.imul(count, 2654435761) >>> 0
            ) * count
          );
          if (replaceIndex < sampleLimit) slot = replaceIndex;
        }
        if (slot >= 0) {
          const start = Math.max(segment.start, index - SNIPPET_CONTEXT_BEFORE);
          const end = Math.min(
            segment.end,
            index + needleLength + SNIPPET_CONTEXT_AFTER
          );
          const body = source.slice(start, end).trim();
          if (body) {
            samples[slot] = {
              chapter: segment.chapterLabel || "正文",
              text:
                (start > segment.start ? "…" : "") +
                body +
                (end < segment.end ? "…" : ""),
              keyword,
              order: (accumulator.order += 1),
            };
          }
        }
      }
      from = index + needleLength;
    }
    if (cancelled) break;
  }
  return cancelled;
};

export interface CorpusSearchSnapshot {
  results: KeywordBookHit[];
  totalHits: number;
  matchedBooks: number;
}

export const getCorpusMatchProgress = (
  accumulator: CorpusSearchAccumulator,
  matchMode: KeywordMatchMode
): { matchedBooks: number; totalHits: number } => {
  let matchedBooks = 0;
  let totalHits = 0;
  for (const bookAcc of accumulator.books.values()) {
    let matchedKeywordCount = 0;
    let sum = 0;
    for (const keyword of accumulator.keywords) {
      const count = bookAcc.keywordHits[keyword] || 0;
      if (count > 0) matchedKeywordCount += 1;
      sum += count;
    }
    const matched =
      matchedKeywordCount > 0 &&
      (matchMode === "all"
        ? matchedKeywordCount === accumulator.keywords.length
        : true);
    if (matched) {
      matchedBooks += 1;
      totalHits += sum;
    }
  }
  return { matchedBooks, totalHits };
};

export const buildCorpusSnapshot = (
  accumulator: CorpusSearchAccumulator,
  activeGenerations: Map<string, string>,
  bookMap: Map<string, KeywordSearchBook>,
  matchMode: KeywordMatchMode,
  options: { maxSnippets?: number } = {}
): CorpusSearchSnapshot => {
  const maxSnippets = options.maxSnippets ?? 20;
  const results: KeywordBookHit[] = [];
  let totalHits = 0;

  for (const [bookKey, bookAcc] of accumulator.books.entries()) {
    if (!activeGenerations.has(bookKey)) continue;
    const book = bookMap.get(bookKey);
    if (!book) continue;
    const keywordHits: Record<string, number> = {};
    const matchedKeywords: string[] = [];
    let sum = 0;
    for (const keyword of accumulator.keywords) {
      const count = bookAcc.keywordHits[keyword] || 0;
      keywordHits[keyword] = count;
      if (count > 0) matchedKeywords.push(keyword);
      sum += count;
    }
    const matched =
      matchedKeywords.length > 0 &&
      (matchMode === "all"
        ? matchedKeywords.length === accumulator.keywords.length
        : true);
    if (!matched) continue;

    const candidates: CorpusSearchSample[] = [];
    for (const keyword of accumulator.keywords) {
      const samples = bookAcc.samples.get(keyword);
      if (samples) candidates.push(...samples);
    }
    const seenText = new Set<string>();
    const snippetsWithScore = candidates
      .map((candidate) => {
        const lower = candidate.text.toLocaleLowerCase();
        let score = 0;
        for (const keyword of accumulator.keywords) {
          if (lower.includes(keyword.toLocaleLowerCase())) score += 1;
        }
        return { candidate, score };
      })
      .filter(({ candidate }) => {
        const key = `${candidate.chapter}|${candidate.text}`;
        if (seenText.has(key)) return false;
        seenText.add(key);
        return true;
      })
      .sort((a, b) => b.score - a.score || a.candidate.order - b.candidate.order)
      .slice(0, maxSnippets)
      .sort((a, b) => a.candidate.order - b.candidate.order)
      .map(({ candidate }) => candidate);

    const snippets: KeywordSnippet[] = snippetsWithScore.map((candidate) => ({
      chapter: candidate.chapter,
      text: candidate.text,
      keyword: candidate.keyword,
    }));

    totalHits += sum;
    results.push({
      bookKey,
      bookName: book.name || "未命名书籍",
      author: book.author || "",
      format: (book.format || "未知").toUpperCase(),
      totalHits: sum,
      keywordHits,
      matchedKeywords,
      snippets,
    });
  }

  return {
    results,
    totalHits,
    matchedBooks: results.length,
  };
};

export interface CorpusKeywordSnapshot {
  keyword: string;
  results: KeywordBookHit[];
  totalHits: number;
  matchedBooks: number;
}

/**
 * 按单个关键词本身分别汇总结果：每个关键词都独立对应“所有包含这个词的书”，
 * 不受这次查询的其它关键词或组合方式影响。这样保存结果可以真正按关键词本身
 * 归属，而不是把一次多关键词查询当成一条保存结果。
 */
export const buildCorpusKeywordSnapshots = (
  accumulator: CorpusSearchAccumulator,
  activeGenerations: Map<string, string>,
  bookMap: Map<string, KeywordSearchBook>,
  options: { maxSnippets?: number } = {}
): CorpusKeywordSnapshot[] => {
  const maxSnippets = options.maxSnippets ?? 20;
  const snapshots = new Map<string, CorpusKeywordSnapshot>();
  const keywordOrder = accumulator.keywords;
  keywordOrder.forEach((keyword) => {
    snapshots.set(keyword, {
      keyword,
      results: [],
      totalHits: 0,
      matchedBooks: 0,
    });
  });

  for (const [bookKey, bookAcc] of accumulator.books.entries()) {
    if (!activeGenerations.has(bookKey)) continue;
    const book = bookMap.get(bookKey);
    if (!book) continue;
    const format = (book.format || "未知").toUpperCase();
    for (const keyword of keywordOrder) {
      const count = bookAcc.keywordHits[keyword] || 0;
      if (!count) continue;
      const snapshot = snapshots.get(keyword);
      if (!snapshot) continue;
      const samples = (bookAcc.samples.get(keyword) || [])
        .slice()
        .sort((a, b) => a.order - b.order)
        .slice(0, maxSnippets);
      const snippets: KeywordSnippet[] = samples.map((candidate) => ({
        chapter: candidate.chapter,
        text: candidate.text,
        keyword: candidate.keyword,
      }));
      const hit: KeywordBookHit = {
        bookKey,
        bookName: book.name || "未命名书籍",
        author: book.author || "",
        format,
        totalHits: count,
        keywordHits: { [keyword]: count },
        matchedKeywords: [keyword],
        snippets,
      };
      snapshot.results.push(hit);
      snapshot.totalHits += count;
      snapshot.matchedBooks += 1;
    }
  }

  return keywordOrder
    .map((keyword) => snapshots.get(keyword))
    .filter((item): item is CorpusKeywordSnapshot => Boolean(item));
};

export const searchUnifiedCorpusShards = (
  shards: CorpusShardText[],
  activeGenerations: Map<string, string>,
  books: KeywordSearchBook[],
  keywords: string[],
  matchMode: KeywordMatchMode,
  options: { maxSnippets?: number; shouldCancel?: () => boolean } = {}
): CorpusSearchSnapshot & { cancelled: boolean } => {
  const accumulator = createCorpusSearchAccumulator(keywords);
  const bookMap = new Map(books.map((book) => [book.key, book]));
  let cancelled = false;
  for (const shard of shards) {
    if (options.shouldCancel?.()) {
      cancelled = true;
      break;
    }
    if (
      scanCorpusShard(accumulator, shard, activeGenerations, {
        shouldCancel: options.shouldCancel,
      })
    ) {
      cancelled = true;
      break;
    }
  }
  return {
    ...buildCorpusSnapshot(accumulator, activeGenerations, bookMap, matchMode, {
      maxSnippets: options.maxSnippets,
    }),
    cancelled,
  };
};

/**
 * 测试/验证辅助：把给定章节按统一语料规则打包为内存分片。
 */
export const packCorpusForTest = (
  books: { book: KeywordSearchBook; chapters: { label: string; text: string }[] }[],
  generationMap: Map<string, string>,
  shardSize: number = CORPUS_SHARD_TARGET_CHARS
): CorpusShardText[] => {
  const shards: CorpusShardText[] = [];
  let current: CorpusShardText = { text: "", segments: [] };
  const flush = () => {
    if (current.segments.length > 0) {
      shards.push(current);
      current = { text: "", segments: [] };
    }
  };
  for (const item of books) {
    const generation = generationMap.get(item.book.key) || "test";
    item.chapters.forEach((chapter, chapterIndex) => {
      const text = normalizeSearchText(chapter.text || "");
      if (!text) return;
      if (
        current.text.length > 0 &&
        current.text.length + text.length > shardSize
      ) {
        flush();
      }
      const start = current.text.length;
      current.text += text;
      current.segments.push({
        bookKey: item.book.key,
        generation,
        chapterIndex,
        chapterLabel: chapter.label || "正文",
        start,
        end: current.text.length,
      });
    });
  }
  flush();
  return shards;
};
