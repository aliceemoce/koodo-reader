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
  shouldCancel?: () => boolean;
}

export interface RunKeywordSearchResult extends KeywordSearchResultPayload {
  cancelled: boolean;
}

const yieldToMain = () =>
  new Promise<void>((resolve) => setTimeout(resolve, 0));

export const runKeywordSearch = async (
  options: RunKeywordSearchOptions
): Promise<RunKeywordSearchResult> => {
  const { books, keywords, matchMode, onProgress, shouldCancel } = options;
  const total = books.length;
  const skippedFormats: Record<string, number> = {};
  const hits: KeywordBookHit[] = [];
  let scannedBooks = 0;
  let skippedBooks = 0;
  let totalHits = 0;
  let cancelled = false;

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

  for (let index = 0; index < books.length; index += 1) {
    if (shouldCancel?.()) {
      cancelled = true;
      break;
    }
    const book = books[index];
    const format = (book.format || "未知").toUpperCase();
    emit("extracting", index, book.name || "未命名书籍");

    if (!keywords.length || isUnsupportedKeywordSearchBook(book)) {
      skippedBooks += 1;
      skippedFormats[format] = (skippedFormats[format] || 0) + 1;
      emit("extracting", index + 1, book.name || "未命名书籍");
      await yieldToMain();
      continue;
    }

    try {
      const { chapters } = await getIndexedBookChapters(book, {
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
        await yieldToMain();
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
    await yieldToMain();
  }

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