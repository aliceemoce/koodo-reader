import localforage from "localforage";
import { ConfigService } from "../../assets/lib/kookit-extra-browser.min";
import BookUtil from "../file/bookUtil";
import { getIndexedBookChapters } from "../keywordSearch/extract";
import {
  buildBookFingerprint,
  DEDUP_FINGERPRINT_VERSION,
  DedupBookInfo,
  normalizeBookName,
  splitTxtChapters,
} from "./dedupe";

export interface DedupScanBook {
  key: string;
  name?: string;
  author?: string;
  format?: string;
  path?: string;
  charset?: string;
  md5?: string;
  size?: number;
}

export interface BookDedupFingerprintRecord {
  version: number;
  signature: string;
  chapterCount: number;
  totalChars: number;
  hashes: string;
  builtAt: number;
  error?: string;
}

const fingerprintStore = localforage.createInstance({
  name: "koodo-reader-book-dedup",
  storeName: "book_fingerprints",
});

// 与 keywordSearch/extract 的 UNSUPPORTED_FORMATS 一致：这些格式没有可逐章提取的正文
const SKIPPED_FORMATS = new Set(["NETWORK", "CBZ", "CBT", "DJVU"]);

export const getBookDedupSignature = (book: DedupScanBook): string =>
  [
    book.key,
    book.md5 || "",
    book.size || 0,
    (book.format || "").toUpperCase(),
    book.charset || "",
    DEDUP_FINGERPRINT_VERSION,
  ].join("|");

const decodeTxtBuffer = (buffer: ArrayBuffer, charset?: string): string => {
  const bytes = new Uint8Array(buffer);
  const candidates = [charset || "utf-8", "utf-8"];
  for (const encoding of candidates) {
    try {
      return new TextDecoder(encoding).decode(bytes).replace(/^\uFEFF/, "");
    } catch (error) {
      continue;
    }
  }
  return new TextDecoder().decode(bytes);
};

const readTxtText = async (book: DedupScanBook): Promise<string> => {
  const buffer = await BookUtil.fetchBook(
    book.key,
    "txt",
    true,
    book.path || ""
  );
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength === 0) {
    throw new Error("TXT 文件不存在");
  }
  return decodeTxtBuffer(buffer, book.charset);
};

const extractChapterTexts = async (book: DedupScanBook): Promise<string[]> => {
  const format = (book.format || "").toUpperCase();
  if (format === "TXT") {
    const text = await readTxtText(book);
    return splitTxtChapters(text);
  }
  const { chapters } = await getIndexedBookChapters(book as any);
  return (chapters || []).map((chapter) => chapter.text || "");
};

const buildFingerprintRecord = async (
  book: DedupScanBook,
  signature: string
): Promise<BookDedupFingerprintRecord> => {
  try {
    const texts = await extractChapterTexts(book);
    const fingerprint = buildBookFingerprint(texts);
    if (fingerprint.chapterCount <= 0) {
      throw new Error("正文为空或解析失败");
    }
    return {
      version: DEDUP_FINGERPRINT_VERSION,
      signature,
      chapterCount: fingerprint.chapterCount,
      totalChars: fingerprint.totalChars,
      hashes: fingerprint.hashes,
      builtAt: Date.now(),
    };
  } catch (error: any) {
    return {
      version: DEDUP_FINGERPRINT_VERSION,
      signature,
      chapterCount: 0,
      totalChars: 0,
      hashes: "",
      builtAt: Date.now(),
      error: String(error?.message || error || "解析失败"),
    };
  }
};

/** 候选书：同一本书名（去空白、小写）出现 2 本及以上、未在回收站、格式可提取正文。 */
export const getDuplicateCandidateBooks = (
  books: DedupScanBook[],
  deletedKeys: string[] = []
): DedupScanBook[] => {
  const deleted = new Set(deletedKeys || []);
  const byName = new Map<string, DedupScanBook[]>();
  for (const book of books || []) {
    if (!book || !book.key || deleted.has(book.key)) continue;
    const format = (book.format || "").toUpperCase();
    if (SKIPPED_FORMATS.has(format)) continue;
    const name = normalizeBookName(book.name || "");
    if (!name) continue;
    const list = byName.get(name);
    if (list) list.push(book);
    else byName.set(name, [book]);
  }
  const candidates: DedupScanBook[] = [];
  for (const list of byName.values()) {
    if (list.length >= 2) candidates.push(...list);
  }
  return candidates;
};

const getReadingKeySet = (): Set<string> => {
  const keys = new Set<string>();
  try {
    const locations = ConfigService.getAllObjectConfig("recordLocation") || {};
    Object.keys(locations).forEach((key) => keys.add(key));
    const times = ConfigService.getAllObjectConfig("readingTime") || {};
    Object.keys(times).forEach((key) => keys.add(key));
  } catch (error) {
    console.warn("读取阅读记录失败:", error);
  }
  return keys;
};

export interface DedupScanProgress {
  current: number;
  total: number;
  bookName: string;
  fromCache: number;
  failed: number;
}

export interface DedupScanOptions {
  onProgress?: (progress: DedupScanProgress) => void;
  shouldCancel?: () => boolean;
  /** 仅测试用：直接传入书籍列表，不查询书库 */
  books?: DedupScanBook[];
}

export interface DedupScanResult {
  info: DedupBookInfo[];
  totalCandidates: number;
  scanned: number;
  failed: number;
  cancelled: boolean;
}

export const scanDuplicateBooks = async (
  options: DedupScanOptions = {}
): Promise<DedupScanResult> => {
  const allBooks =
    options.books ||
    ((await BookUtil.getAllBooks()) as DedupScanBook[]) ||
    [];
  let deletedKeys: string[] = [];
  try {
    deletedKeys = ConfigService.getAllListConfig("deletedBooks") || [];
  } catch (error) {
    deletedKeys = [];
  }
  const candidates = getDuplicateCandidateBooks(allBooks, deletedKeys);
  const readingKeys = getReadingKeySet();
  const info: DedupBookInfo[] = [];
  const total = candidates.length;
  let scanned = 0;
  let fromCache = 0;
  let failed = 0;
  let cancelled = false;

  for (let i = 0; i < candidates.length; i += 1) {
    if (options.shouldCancel && options.shouldCancel()) {
      cancelled = true;
      break;
    }
    const book = candidates[i];
    const signature = getBookDedupSignature(book);
    let record: BookDedupFingerprintRecord | null = null;
    try {
      record = (await fingerprintStore.getItem(book.key)) as
        | BookDedupFingerprintRecord
        | null;
    } catch (error) {
      record = null;
    }
    const cacheHit =
      !!record &&
      record.version === DEDUP_FINGERPRINT_VERSION &&
      record.signature === signature;
    if (cacheHit) {
      fromCache += 1;
    } else {
      record = await buildFingerprintRecord(book, signature);
      try {
        await fingerprintStore.setItem(book.key, record);
      } catch (error) {
        console.warn("写入重复书指纹缓存失败:", book.key, error);
      }
      // 让出主线程，保证进度与界面可响应
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    scanned += 1;
    if (record && !record.error && record.chapterCount > 0) {
      info.push({
        key: book.key,
        name: book.name || "",
        format: (book.format || "").toUpperCase(),
        size: book.size || 0,
        chapterCount: record.chapterCount,
        totalChars: record.totalChars,
        hashes: record.hashes,
        hasReading: readingKeys.has(book.key),
      });
    } else {
      failed += 1;
    }
    if (options.onProgress) {
      options.onProgress({
        current: i + 1,
        total,
        bookName: book.name || "",
        fromCache,
        failed,
      });
    }
  }
  return { info, totalCandidates: total, scanned, failed, cancelled };
};

export const clearDedupFingerprintCache = async (): Promise<void> => {
  await fingerprintStore.clear();
};
