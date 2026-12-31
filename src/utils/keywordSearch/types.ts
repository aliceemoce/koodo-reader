export type KeywordMatchMode = "all" | "any";

export interface KeywordSearchBook {
  key: string;
  name: string;
  author?: string;
  format: string;
  path?: string;
  charset?: string;
  cover?: string;
  md5?: string;
  size?: number;
  description?: string;
}

export interface BookChapterText {
  label: string;
  text: string;
}

export interface KeywordSnippet {
  chapter: string;
  text: string;
  keyword?: string;
}

export interface KeywordJumpTarget {
  bookKey: string;
  keyword: string;
  chapter?: string;
  snippetText?: string;
}

export interface KeywordBookHit {
  bookKey: string;
  bookName: string;
  author: string;
  format: string;
  cover?: string;
  totalHits: number;
  keywordHits: Record<string, number>;
  matchedKeywords: string[];
  snippets: KeywordSnippet[];
}

export interface KeywordSearchStats {
  totalBooks: number;
  scannedBooks: number;
  matchedBooks: number;
  totalHits: number;
  skippedBooks: number;
  skippedFormats: Record<string, number>;
  /** 统一语料清单里没有条目、尚未纳入检索的书数（与“格式不支持/无正文”的跳过区分开） */
  unindexedBooks?: number;
}

export interface KeywordSearchResultPayload {
  query: string;
  keywords: string[];
  matchMode: KeywordMatchMode;
  results: KeywordBookHit[];
  stats: KeywordSearchStats;
}

export interface SavedKeywordSearch extends KeywordSearchResultPayload {
  id: string;
  createdAt: number;
  updatedAt?: number;
  completed?: boolean;
  cancelled?: boolean;
  identityKeywords?: string[];
  kind?: "keyword" | "combination";
  identityKey?: string;
}

/** 已保存搜索的轻量摘要：列表只读摘要，避免把每个关键词的完整命中片段整包读进内存 */
export interface SavedKeywordSearchSummary
  extends Omit<SavedKeywordSearch, "results"> {
  resultCount?: number;
}

export interface KeywordSearchProgress {
  phase: "extracting" | "matching" | "done";
  current: number;
  total: number;
  bookName: string;
  matchedBooks: number;
  totalHits: number;
  skippedBooks: number;
}

export interface ChapterMatchResult {
  matched: boolean;
  totalHits: number;
  keywordHits: Record<string, number>;
  matchedKeywords: string[];
  snippets: KeywordSnippet[];
}