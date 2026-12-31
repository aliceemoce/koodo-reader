import React, { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import toast from "react-hot-toast";
import { ConfigService } from "../../assets/lib/kookit-extra-browser.min";
import BookUtil from "../../utils/file/bookUtil";
import {
  KeywordBookHit,
  KeywordJumpTarget,
  KeywordSearchBook,
  KeywordSearchProgress,
  KeywordSearchResultPayload,
  KeywordSnippet,
  SavedKeywordSearch,
} from "../../utils/keywordSearch/types";
import {
  DEFAULT_SNIPPET_LIMIT,
  getMatchedKeywordCount,
  matchChaptersAgainstKeywords,
  parseKeywordQuery,
} from "../../utils/keywordSearch/matcher";
import { runKeywordSearch } from "../../utils/keywordSearch/engine";
import {
  clearBookTextIndex,
  getIndexedBookChapters,
} from "../../utils/keywordSearch/extract";
import {
  deleteSavedKeywordSearch,
  listSavedKeywordSearches,
  saveCombinedKeywordSearch,
  saveKeywordSearchMany,
  saveKeywordSearchSession,
} from "../../utils/keywordSearch/storage";
import { clearUnifiedCorpus } from "../../utils/keywordSearch/corpus";
import {
  extractKeywordsWithAI,
  summarizeSearchResultsWithAI,
} from "../../utils/keywordSearch/ai";
import { useKeywordSearchStore } from "../../store/keywordSearchStore";
import { useAppStore } from "../../store/useAppStore";
import {
  jumpToKeywordInBook,
  parseKeywordJumpFromHash,
  resolveSnippetKeyword,
} from "../../utils/keywordSearch/jump";
import "./index.css";

const escapeRegExp = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const renderHighlighted = (text: string, keywords: string[]) => {
  const valid = keywords.filter(Boolean).sort((a, b) => b.length - a.length);
  if (!valid.length) return text;
  const lowerSet = new Set(valid.map((item) => item.toLocaleLowerCase()));
  const pattern = new RegExp(
    `(${valid.map((item) => escapeRegExp(item)).join("|")})`,
    "gi"
  );
  return text.split(pattern).map((part, index) =>
    lowerSet.has(part.toLocaleLowerCase()) ? (
      <mark key={index} className="keyword-search-mark">
        {part}
      </mark>
    ) : (
      <React.Fragment key={index}>{part}</React.Fragment>
    )
  );
};

const keywordChipKey = (keyword: string): string =>
  String(keyword || "").trim().toLocaleLowerCase();

const formatTime = (timestamp: number) => {
  try {
    return new Date(timestamp).toLocaleString("zh-CN", {
      hour12: false,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return new Date(timestamp).toLocaleString();
  }
};

const mergeSavedRecords = (
  prev: SavedKeywordSearch[],
  records: SavedKeywordSearch[]
): SavedKeywordSearch[] => {
  const ids = new Set(records.map((item) => item.id));
  const merged = [...records, ...prev.filter((item) => !ids.has(item.id))];
  return merged.sort(
    (a, b) =>
      (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0)
  );
};

export interface KeywordSearchDialogProps {
  variant?: "dialog" | "page" | "reader";
  onClose?: () => void;
}

const KeywordSearchDialog = ({
  variant = "dialog",
  onClose,
}: KeywordSearchDialogProps) => {
  const [isOpen, setIsOpen] = useState(false);
  const query = useKeywordSearchStore((s) => s.query);
  const setQuery = useKeywordSearchStore((s) => s.setQuery);
  const matchMode = useKeywordSearchStore((s) => s.matchMode);
  const setMatchMode = useKeywordSearchStore((s) => s.setMatchMode);
  const activeResult = useKeywordSearchStore((s) => s.activeResult);
  const setActiveResult = useKeywordSearchStore((s) => s.setActiveResult);
  const tab = useKeywordSearchStore((s) => s.tab);
  const setTab = useKeywordSearchStore((s) => s.setTab);
  const resultView = useKeywordSearchStore((s) => s.resultView);
  const setResultView = useKeywordSearchStore((s) => s.setResultView);
  const aiSummary = useKeywordSearchStore((s) => s.aiSummary);
  const setAiSummary = useKeywordSearchStore((s) => s.setAiSummary);
  const setScrollTop = useKeywordSearchStore((s) => s.setScrollTop);
  const setReaderPinned = useKeywordSearchStore((s) => s.setReaderPinned);
  const setReaderGlobalSearchOpen = useKeywordSearchStore(
    (s) => s.setReaderGlobalSearchOpen
  );
  const resetForNewSearch = useKeywordSearchStore((s) => s.resetForNewSearch);
  const currentBook = useAppStore((s) => s.book.currentBook);
  const htmlBook = useAppStore((s) => s.reader.htmlBook);
  const navigate = useNavigate();
  const [activeSnippetKey, setActiveSnippetKey] = useState("");
  const [expandedBooks, setExpandedBooks] = useState<Record<string, boolean>>(
    {}
  );
  const [snippetLoadingBook, setSnippetLoadingBook] = useState("");
  const lastAutoJumpRef = useRef("");
  const [searching, setSearching] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [progress, setProgress] = useState<KeywordSearchProgress | null>(null);
  const [savedSearches, setSavedSearches] = useState<SavedKeywordSearch[]>([]);
  const [savedLoading, setSavedLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [autoSaved, setAutoSaved] = useState(false);
  const [aiKeywordLoading, setAiKeywordLoading] = useState(false);
  const [aiSummaryLoading, setAiSummaryLoading] = useState(false);
  const [disabledKeywords, setDisabledKeywords] = useState<Set<string>>(
    () => new Set()
  );
  const [clearingIndex, setClearingIndex] = useState(false);
  const cancelRef = useRef(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const booksRef = useRef<KeywordSearchBook[]>([]);
  const sessionTimerRef = useRef<number | null>(null);

  const isDialog = variant === "dialog";
  const isActive = isDialog ? isOpen : true;
  const themeColor = ConfigService.getReaderConfig("themeColor") || "#3b82f6";

  const persistSession = useCallback(() => {
    const snapshot = useKeywordSearchStore.getState();
    if (!snapshot.sessionHydrated) return;
    void saveKeywordSearchSession({
      query: snapshot.query,
      matchMode: snapshot.matchMode,
      activeResult: snapshot.activeResult,
      tab: snapshot.tab,
      resultView: snapshot.resultView,
      aiSummary: snapshot.aiSummary,
      scrollTop: snapshot.scrollTop,
    });
  }, []);

  const refreshSavedSearches = useCallback(async () => {
    setSavedLoading(true);
    try {
      const list = await listSavedKeywordSearches();
      setSavedSearches(list);
    } catch (error) {
      console.error("读取已保存搜索失败:", error);
      toast.error("读取已保存搜索结果失败");
    } finally {
      setSavedLoading(false);
    }
  }, []);

  useEffect(() => {
    void useKeywordSearchStore.getState().hydrateSession();
  }, []);

  useEffect(() => {
    if (variant !== "reader" || !htmlBook?.rendition || !currentBook?.key) {
      return;
    }
    if (htmlBook.key !== currentBook.key) {
      return;
    }
    const hash = window.location.hash || "";
    const target = parseKeywordJumpFromHash(hash, currentBook.key);
    if (!target) return;
    const jumpKey = `${currentBook.key}|${target.chapter || ""}|${
      target.keyword
    }|${target.snippetText || ""}`;
    if (lastAutoJumpRef.current === jumpKey) return;
    let cancelled = false;
    let attempts = 0;
    const attempt = async () => {
      attempts += 1;
      const ok = await jumpToKeywordInBook({
        htmlBook,
        currentBook,
        target,
        keywords: [target.keyword],
      });
      if (cancelled) return;
      if (ok) {
        lastAutoJumpRef.current = jumpKey;
        return;
      }
      if (attempts < 25) {
        window.setTimeout(() => {
          if (!cancelled) void attempt();
        }, 400);
      }
    };
    void attempt();
    return () => {
      cancelled = true;
    };
  }, [variant, currentBook, htmlBook]);

  useEffect(() => {
    const timer = window.setTimeout(persistSession, 250);
    return () => window.clearTimeout(timer);
  }, [
    query,
    matchMode,
    activeResult,
    tab,
    resultView,
    aiSummary,
    persistSession,
  ]);

  useEffect(() => {
    return () => {
      if (sessionTimerRef.current) {
        window.clearTimeout(sessionTimerRef.current);
        sessionTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!isActive) return;
    void refreshSavedSearches();
    if (!isDialog) return;
    const timer = setTimeout(() => inputRef.current?.focus(), 60);
    return () => clearTimeout(timer);
  }, [isActive, isDialog, refreshSavedSearches]);

  useEffect(() => {
    if (!isActive || tab !== "results" || !activeResult) return;
    const applyScrollTop = () => {
      if (!bodyRef.current) return;
      bodyRef.current.scrollTop =
        useKeywordSearchStore.getState().scrollTop;
    };
    applyScrollTop();
    const frame = window.requestAnimationFrame(applyScrollTop);
    const handleVisibilityChange = () => {
      if (!document.hidden) {
        window.requestAnimationFrame(applyScrollTop);
      }
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener(
        "visibilitychange",
        handleVisibilityChange
      );
    };
  }, [isActive, activeResult, tab, resultView]);

  useEffect(() => {
    return () => {
      cancelRef.current = true;
    };
  }, []);

  useEffect(() => {
    const present = new Set(parseKeywordQuery(query).map(keywordChipKey));
    setDisabledKeywords((prev) => {
      if (!prev.size) return prev;
      const next = new Set(Array.from(prev).filter((item) => present.has(item)));
      return next.size === prev.size ? prev : next;
    });
  }, [query]);

  useEffect(() => {
    if (!isDialog || !isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (searching) {
          cancelRef.current = true;
          setStopping(true);
        } else {
          setIsOpen(false);
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isDialog, isOpen, searching]);

  const closeDialog = () => {
    if (searching) {
      cancelRef.current = true;
      setStopping(true);
      return;
    }
    if (isDialog) {
      setIsOpen(false);
    } else {
      onClose?.();
    }
  };

  const handleSearch = async () => {
    if (searching) {
      cancelRef.current = true;
      setStopping(true);
      return;
    }
    const parsedKeywords = parseKeywordQuery(query);
    const keywords = parsedKeywords.filter(
      (keyword) => !disabledKeywords.has(keywordChipKey(keyword))
    );
    if (parsedKeywords.length > 0 && keywords.length === 0) {
      toast.error("请至少启用一个关键词");
      return;
    }
    if (keywords.length === 0) {
      toast.error("请输入至少一个关键词");
      inputRef.current?.focus();
      return;
    }
    const previousResult = useKeywordSearchStore.getState().activeResult;
    if (previousResult && !autoSaved) {
      try {
        const records = await saveKeywordSearchMany([previousResult]);
        setSavedSearches((prev) => mergeSavedRecords(prev, records));
      } catch (error) {
        console.error("保留上一次搜索结果失败:", error);
      }
    }

    resetForNewSearch();
    setExpandedBooks({});
    setAutoSaved(false);
    setProgress(null);
    setSearching(true);
    setStopping(false);
    cancelRef.current = false;
    let latestSnapshot: KeywordSearchResultPayload | null = null;
    let saveErrorNotified = false;
    let saveQueue: Promise<unknown> = Promise.resolve();

    const upsertRecord = (
      payload: KeywordSearchResultPayload,
      meta: { completed: boolean; cancelled: boolean },
      keywordPayloads?: KeywordSearchResultPayload[]
    ): Promise<boolean> => {
      latestSnapshot = payload;
      const task = saveQueue.then(async () => {
        try {
          const savedAt = Date.now();
          const saveMeta = {
            updatedAt: savedAt,
            completed: meta.completed,
            cancelled: meta.cancelled,
          };
          const combinedRecord =
            payload.keywords.length > 1
              ? await saveCombinedKeywordSearch(payload, saveMeta)
              : null;
          const records = await saveKeywordSearchMany(
            keywordPayloads && keywordPayloads.length
              ? keywordPayloads
              : [payload],
            saveMeta
          );
          const merged = combinedRecord
            ? [combinedRecord, ...records]
            : records;
          setSavedSearches((prev) => mergeSavedRecords(prev, merged));
          return merged.length > 0;
        } catch (error) {
          console.error("自动保存搜索进度失败:", error);
          if (!saveErrorNotified) {
            saveErrorNotified = true;
            toast.error("自动保存搜索结果失败");
          }
          return false;
        }
      });
      saveQueue = task;
      return task;
    };

    try {
      const rawBooks = await BookUtil.getAllBooks();
      const books = Array.isArray(rawBooks) ? rawBooks : [];
      booksRef.current = books as KeywordSearchBook[];
      if (books.length === 0) {
        toast.error("书架里还没有书籍");
        return;
      }
      const initialPayload: KeywordSearchResultPayload = {
        query: keywords.join(" "),
        keywords,
        matchMode,
        results: [],
        stats: {
          totalBooks: books.length,
          scannedBooks: 0,
          matchedBooks: 0,
          totalHits: 0,
          skippedBooks: 0,
          skippedFormats: {},
        },
      };
      void upsertRecord(initialPayload, {
        completed: false,
        cancelled: false,
      });
      const result = await runKeywordSearch({
        books: books as KeywordSearchBook[],
        keywords,
        matchMode,
        onProgress: (item) => setProgress(item),
        onPartial: (snapshot, snapshotKeywordPayloads) => {
          void upsertRecord(
            snapshot,
            {
              completed: false,
              cancelled: false,
            },
            snapshotKeywordPayloads
          );
        },
        shouldCancel: () => cancelRef.current,
      });
      const payload: KeywordSearchResultPayload = {
        query: result.query,
        keywords: result.keywords,
        matchMode: result.matchMode,
        results: result.results,
        stats: result.stats,
      };
      const finalSaved = await upsertRecord(
        payload,
        {
          completed: !result.cancelled,
          cancelled: result.cancelled,
        },
        result.keywordResults
      );
      setActiveResult(payload);
      setAutoSaved(finalSaved);
      const savedSuffix = finalSaved ? "，已自动保存" : "";
      if (result.cancelled) {
        toast(
          `已停止搜索：已扫描 ${result.stats.scannedBooks} 本，命中 ${result.stats.matchedBooks} 本${savedSuffix}`
        );
      } else {
        toast.success(
          `搜索完成：命中 ${result.stats.matchedBooks} 本，共 ${result.stats.totalHits} 次${savedSuffix}`
        );
      }
    } catch (error) {
      if (latestSnapshot) {
        await upsertRecord(latestSnapshot, {
          completed: false,
          cancelled: true,
        });
      }
      console.error("全书搜索失败:", error);
      toast.error(
        error instanceof Error ? `搜索失败：${error.message}` : "搜索失败"
      );
    } finally {
      setSearching(false);
      setStopping(false);
    }
  };

  const handleAIExtractKeywords = async () => {
    const input = query.trim();
    if (!input) {
      toast.error("请先输入一句话描述或想搜索的内容");
      inputRef.current?.focus();
      return;
    }
    setAiKeywordLoading(true);
    try {
      const keywords = await extractKeywordsWithAI(input);
      setQuery(keywords.join(" "));
      toast.success(`AI 已提取关键词：${keywords.join(" ")}`);
      inputRef.current?.focus();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "AI 提取关键词失败");
    } finally {
      setAiKeywordLoading(false);
    }
  };

  const handleAISummary = async () => {
    if (!activeResult) {
      toast.error("请先完成一次搜索");
      return;
    }
    setAiSummaryLoading(true);
    try {
      const summary = await summarizeSearchResultsWithAI(activeResult);
      setAiSummary(summary);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "AI 总结失败");
    } finally {
      setAiSummaryLoading(false);
    }
  };

  const handleSaveResult = async () => {
    if (!activeResult || saving) return;
    setSaving(true);
    try {
      const saveMeta = { updatedAt: Date.now(), completed: true };
      if (activeResult.keywords.length > 1) {
        await saveCombinedKeywordSearch(activeResult, saveMeta);
      }
      await saveKeywordSearchMany([activeResult], saveMeta);
      await refreshSavedSearches();
      setAutoSaved(true);
      toast.success("搜索结果已保存");
    } catch (error) {
      console.error("保存搜索结果失败:", error);
      toast.error("保存搜索结果失败");
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteSaved = async (id: string) => {
    try {
      await deleteSavedKeywordSearch(id);
      setSavedSearches((prev) => prev.filter((item) => item.id !== id));
      toast.success("已删除保存的搜索");
    } catch (error) {
      console.error("删除保存的搜索失败:", error);
      toast.error("删除失败");
    }
  };

  const handleViewSaved = (item: SavedKeywordSearch) => {
    const payload: KeywordSearchResultPayload = {
      query: item.query,
      keywords: item.keywords,
      matchMode: item.matchMode,
      results: item.results,
      stats: item.stats,
    };
    setQuery(item.query);
    setDisabledKeywords(new Set());
    setMatchMode(item.matchMode);
    setActiveResult(payload);
    setAiSummary("");
    setScrollTop(0);
    setProgress(null);
    setAutoSaved(true);
    setTab("results");
  };

  const handleToggleKeyword = (keyword: string) => {
    if (searching) return;
    const key = keywordChipKey(keyword);
    setDisabledKeywords((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  const handleViewSavedKeyword = (keyword: string) => {
    const target = keywordChipKey(keyword);
    const single =
      savedSearches.find(
        (item) =>
          item.kind !== "combination" &&
          (item.keywords?.length || 0) === 1 &&
          keywordChipKey(item.keywords[0]) === target
      ) ||
      savedSearches.find((item) => keywordChipKey(item.query) === target);
    if (single) {
      handleViewSaved(single);
      return;
    }
    setQuery(keyword);
    setDisabledKeywords(new Set());
    setTab("results");
    toast(`已填入关键词：${keyword}`);
  };

  const handleOpenBook = async (
    hit: KeywordBookHit,
    keywordJump?: KeywordJumpTarget
  ) => {
    try {
      let target = keywordJump;
      if (!target && hit.snippets?.length) {
        const firstSnippet = hit.snippets[0];
        const keywords = activeResult?.keywords || [];
        target = {
          bookKey: hit.bookKey,
          keyword: resolveSnippetKeyword(firstSnippet, keywords),
          chapter: firstSnippet.chapter,
          snippetText: firstSnippet.text,
        };
      }
      if (
        variant === "reader" &&
        currentBook?.key === hit.bookKey &&
        target &&
        htmlBook?.rendition
      ) {
        const ok = await jumpToKeywordInBook({
          htmlBook,
          currentBook,
          target,
          keywords: activeResult?.keywords || [target.keyword],
        });
        if (!ok) {
          toast.error("没有在当前书籍正文中定位到该关键词");
        }
        return;
      }
      let book = booksRef.current.find((item) => item.key === hit.bookKey);
      if (!book) {
        const rawBooks = await BookUtil.getAllBooks();
        book = (rawBooks || []).find((item: any) => item.key === hit.bookKey);
      }
      if (!book) {
        toast.error("书架中找不到这本书");
        return;
      }
      if (isDialog) {
        setIsOpen(false);
      }
      setReaderPinned(true);
      setReaderGlobalSearchOpen(true);
      persistSession();
      if (variant === "reader") {
        const ref = String((book as any).format || "").toLowerCase();
        const jumpParam = target
          ? `&keywordJump=${encodeURIComponent(JSON.stringify(target))}`
          : "";
        const nextPath = `/${ref}/${(book as any).key}?title=${encodeURIComponent(
          (book as any).name || ""
        )}&file=${(book as any).key}&keywordSearch=1${jumpParam}`;
        navigate(nextPath, { replace: true });
        return;
      }
      await BookUtil.redirectBook(book as any, {
        openKeywordSearch: true,
        keywordJump: target,
      });
    } catch (error) {
      console.error("打开书籍失败:", error);
      toast.error("打开书籍失败");
    }
  };

  const jumpInCurrentBook = async (
    hit: KeywordBookHit,
    target: KeywordJumpTarget,
    keywords: string[]
  ): Promise<boolean> => {
    if (
      variant !== "reader" ||
      currentBook?.key !== hit.bookKey ||
      !htmlBook?.rendition
    ) {
      return false;
    }
    const ok = await jumpToKeywordInBook({
      htmlBook,
      currentBook,
      target,
      keywords,
    });
    if (!ok) {
      toast.error("没有在当前书籍正文中定位到该关键词");
    }
    return ok;
  };

  const handleOpenSnippet = async (
    hit: KeywordBookHit,
    snippet: KeywordSnippet,
    index: number,
    keywords: string[]
  ) => {
    const keyword = resolveSnippetKeyword(snippet, keywords);
    const target: KeywordJumpTarget = {
      bookKey: hit.bookKey,
      keyword,
      chapter: snippet.chapter,
      snippetText: snippet.text,
    };
    const canJumpInCurrent =
      variant === "reader" &&
      currentBook?.key === hit.bookKey &&
      Boolean(htmlBook?.rendition);
    if (canJumpInCurrent) {
      const ok = await jumpInCurrentBook(hit, target, keywords);
      if (ok) {
        setActiveSnippetKey(`${hit.bookKey}:${index}:${snippet.text}`);
      }
      return;
    }
    await handleOpenBook(hit, target);
  };

  const handleOpenKeyword = async (
    hit: KeywordBookHit,
    keyword: string,
    keywords: string[]
  ) => {
    const matchedSnippet = hit.snippets.find(
      (snippet) =>
        resolveSnippetKeyword(snippet, keywords).toLocaleLowerCase() ===
        keyword.toLocaleLowerCase()
    );
    const target: KeywordJumpTarget = matchedSnippet
      ? {
          bookKey: hit.bookKey,
          keyword,
          chapter: matchedSnippet.chapter,
          snippetText: matchedSnippet.text,
        }
      : {
          bookKey: hit.bookKey,
          keyword,
        };
    const canJumpInCurrent =
      variant === "reader" &&
      currentBook?.key === hit.bookKey &&
      Boolean(htmlBook?.rendition);
    if (canJumpInCurrent) {
      await jumpInCurrentBook(hit, target, keywords);
      return;
    }
    await handleOpenBook(hit, target);
  };

  const loadMoreSnippets = async (hit: KeywordBookHit) => {
    if (!activeResult || hit.snippets.length >= hit.totalHits) {
      return;
    }
    setSnippetLoadingBook(hit.bookKey);
    try {
      let book = booksRef.current.find((item) => item.key === hit.bookKey);
      if (!book) {
        const rawBooks = await BookUtil.getAllBooks();
        book = (rawBooks || []).find((item: any) => item.key === hit.bookKey);
      }
      if (!book) return;
      const { chapters } = await getIndexedBookChapters(book as any);
      if (!chapters.length) return;
      const match = matchChaptersAgainstKeywords(
        chapters,
        activeResult.keywords,
        activeResult.matchMode,
        Number.POSITIVE_INFINITY,
        { sampleAll: true, includeOverlapping: true }
      );
      if (match.snippets.length <= hit.snippets.length) return;
      const updatedPayload: KeywordSearchResultPayload = {
        ...activeResult,
        results: activeResult.results.map((item) =>
          item.bookKey === hit.bookKey
            ? { ...item, snippets: match.snippets }
            : item
        ),
      };
      setActiveResult(updatedPayload);
    } catch (error) {
      console.error("加载全部命中片段失败:", error);
      toast.error("加载命中片段失败");
    } finally {
      setSnippetLoadingBook("");
    }
  };

  const handleToggleSnippets = async (hit: KeywordBookHit) => {
    const expanded = Boolean(expandedBooks[hit.bookKey]);
    if (expanded) {
      setExpandedBooks((prev) => ({
        ...prev,
        [hit.bookKey]: false,
      }));
      return;
    }
    if (hit.snippets.length < hit.totalHits) {
      await loadMoreSnippets(hit);
    }
    setExpandedBooks((prev) => ({
      ...prev,
      [hit.bookKey]: true,
    }));
  };

  const handleClearIndex = async () => {
    if (clearingIndex) return;
    setClearingIndex(true);
    try {
      await clearBookTextIndex();
      await clearUnifiedCorpus();
      toast.success("已清除正文索引与统一语料索引，下次搜索会重新读取书籍");
    } catch (error) {
      console.error("清除正文索引失败:", error);
      toast.error("清除正文索引失败");
    } finally {
      setClearingIndex(false);
    }
  };

  if (isDialog && !isOpen) {
    return (
      <div
        className="keyword-search-entry"
        style={{ backgroundColor: themeColor, color: "#fff" }}
        onClick={() => setIsOpen(true)}
        data-tooltip-id="my-tooltip"
        data-tooltip-content="全书搜索：搜索所有书籍正文关键词"
      >
        全书搜索
      </div>
    );
  }

  const parsedQuery = parseKeywordQuery(query);
  const keywords = activeResult?.keywords || parsedQuery;
  const percent =
    progress && progress.total > 0
      ? Math.min(100, Math.round((progress.current / progress.total) * 100))
      : 0;
  const skippedDetail = activeResult
    ? Object.entries(activeResult.stats.skippedFormats || {})
        .map(([format, count]) => `${format} ${count} 本`)
        .join("、")
    : "";

  const containerClass = isDialog
    ? "keyword-search-dialog"
    : variant === "page"
      ? "keyword-search-dialog keyword-search-page"
      : "keyword-search-dialog keyword-search-reader-panel";
  const content = (
      <div
        className={containerClass}
        role={isDialog ? "dialog" : "region"}
        aria-modal={isDialog ? true : undefined}
        aria-label="全书关键词搜索"
        style={{ "--kw-accent": themeColor } as React.CSSProperties}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="keyword-search-header">
          <div>
            <div className="keyword-search-title">全书关键词搜索</div>
            <div className="keyword-search-subtitle">
              搜索书架所有书籍正文，查看命中书籍、命中次数与上下文
            </div>
          </div>
          {isDialog || variant === "reader" ? (
            <button
              type="button"
              className="keyword-search-close"
              aria-label="关闭"
              onClick={closeDialog}
            >
              ×
            </button>
          ) : null}
        </div>

        <div className="keyword-search-panel">
          <div className="keyword-search-input-row">
            <input
              ref={inputRef}
              className="keyword-search-input"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !searching) {
                  void handleSearch();
                }
              }}
              placeholder="输入关键词，多个关键词用空格分隔（如：黑雨 飞船）"
              disabled={searching}
            />
            <button
              type="button"
              className={`keyword-search-btn ${searching ? "danger" : "primary"}`}
              onClick={() => void handleSearch()}
              disabled={stopping}
            >
              {searching ? (stopping ? "正在停止…" : "停止搜索") : "搜索全部书籍"}
            </button>
            <button
              type="button"
              className="keyword-search-btn ghost ai"
              onClick={() => void handleAIExtractKeywords()}
              disabled={aiKeywordLoading || searching}
              title="用已配置的本地模型或 API Key 把描述提取为检索关键词"
            >
              {aiKeywordLoading ? "AI 提取中…" : "✦ AI 提取关键词"}
            </button>
          </div>
          <div className="keyword-search-options-row">
            <div className="keyword-search-mode-group">
              <span className="keyword-search-option-label">组合方式</span>
              <div className="keyword-search-segmented">
                <button
                  type="button"
                  className={matchMode === "all" ? "active" : ""}
                  onClick={() => setMatchMode("all")}
                  disabled={searching}
                >
                  同时包含全部关键词
                </button>
                <button
                  type="button"
                  className={matchMode === "any" ? "active" : ""}
                  onClick={() => setMatchMode("any")}
                  disabled={searching}
                >
                  包含任意关键词
                </button>
              </div>
            </div>
            <div className="keyword-search-token-preview">
              {parsedQuery.map((keyword) => {
                const disabled = disabledKeywords.has(keywordChipKey(keyword));
                return (
                  <button
                    type="button"
                    className={`keyword-search-token keyword-search-token-button${
                      disabled ? " disabled" : ""
                    }`}
                    key={keyword}
                    aria-pressed={!disabled}
                    title={disabled ? "点击启用该关键词" : "点击停用该关键词"}
                    disabled={searching}
                    onClick={() => handleToggleKeyword(keyword)}
                  >
                    {keyword}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="keyword-search-literal-note">
            每个关键词按输入原文固定字面匹配（不拆词、不改写）；多个关键词可同时检索并分别统计次数，结果优先按命中的关键词种类数排序，其次按总命中次数排序。
          </div>
        </div>

        <div className="keyword-search-tabs">
          <button
            type="button"
            className={`keyword-search-tab ${tab === "results" ? "active" : ""}`}
            onClick={() => setTab("results")}
          >
            搜索结果
          </button>
          <button
            type="button"
            className={`keyword-search-tab ${tab === "saved" ? "active" : ""}`}
            onClick={() => {
              setTab("saved");
              void refreshSavedSearches();
            }}
          >
            已保存结果
            <span className="keyword-search-tab-count">
              {savedSearches.length}
            </span>
          </button>
          <div className="keyword-search-tabs-spacer" />
          <button
            type="button"
            className="keyword-search-link"
            onClick={() => void handleClearIndex()}
            disabled={clearingIndex || searching}
            title="清除已缓存的书籍正文索引，下次搜索重新解析所有书籍"
          >
            {clearingIndex ? "清除中…" : "清除正文索引"}
          </button>
        </div>

        <div
          className="keyword-search-body"
          ref={bodyRef}
          onScroll={(event) => {
            if (document.hidden) return;
            if (variant === "page" || variant === "dialog" || variant === "reader") {
              setScrollTop(event.currentTarget.scrollTop);
              if (sessionTimerRef.current) {
                window.clearTimeout(sessionTimerRef.current);
              }
              sessionTimerRef.current = window.setTimeout(persistSession, 250);
            }
          }}
        >
          {tab === "saved" ? (
            <div className="keyword-search-saved-list">
              {savedLoading && savedSearches.length === 0 ? (
                <div className="keyword-search-empty">正在读取已保存结果…</div>
              ) : savedSearches.length === 0 ? (
                <div className="keyword-search-empty">
                  <div className="keyword-search-empty-title">还没有保存的搜索结果</div>
                  <div className="keyword-search-empty-desc">
                    每次搜索都会自动保存结果和已扫描进度，可在这里直接回看，不需要重新搜索
                  </div>
                </div>
              ) : (
                savedSearches.map((item) => (
                  <div className="keyword-search-saved-item" key={item.id}>
                    <div className="keyword-search-saved-main">
                      <div className="keyword-search-saved-query">
                        {item.keywords.map((keyword) => (
                          <button
                            type="button"
                            className="keyword-search-token keyword-search-token-button"
                            key={keyword}
                            title="点击直接查看该关键词的已保存结果"
                            disabled={searching}
                            onClick={() => handleViewSavedKeyword(keyword)}
                          >
                            {keyword}
                          </button>
                        ))}
                        {item.keywords.length > 1 && (
                          <span className="keyword-search-mode-tag">
                            {item.matchMode === "all" ? "全部命中" : "任意命中"}
                          </span>
                        )}
                      </div>
                      <div className="keyword-search-saved-meta">
                        {formatTime(item.updatedAt ?? item.createdAt)} · 命中 {item.stats.matchedBooks} 本 ·
                        共 {item.stats.totalHits} 次 · 扫描 {item.stats.scannedBooks}/
                        {item.stats.totalBooks} 本
                        {item.completed === false
                          ? item.cancelled
                            ? " · 已停止（保留已扫描结果）"
                            : " · 未完成（已保留进度）"
                          : ""}
                      </div>
                    </div>
                    <div className="keyword-search-saved-actions">
                      <button
                        type="button"
                        className="keyword-search-btn small primary"
                        onClick={() => handleViewSaved(item)}
                      >
                        查看
                      </button>
                      <button
                        type="button"
                        className="keyword-search-btn small ghost"
                        onClick={() => void handleDeleteSaved(item.id)}
                      >
                        删除
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          ) : (
            <>
              {searching && progress ? (
                <div className="keyword-search-progress-card">
                  <div className="keyword-search-progress-head">
                    <span>
                      {progress.phase === "matching"
                        ? "正在检索统一语料"
                        : progress.phase === "done"
                          ? "搜索完成"
                          : "正在构建统一语料索引"}
                      {progress.bookName ? `：${progress.bookName}` : ""}
                    </span>
                    <span>
                      {progress.phase === "matching" && progress.bookName
                        ? ""
                        : `${progress.current} / ${progress.total} 本 · `}
                      已命中 {progress.matchedBooks} 本 / {progress.totalHits} 次
                    </span>
                  </div>
                  <div className="keyword-search-progress-track">
                    <div
                      className="keyword-search-progress-bar"
                      style={{ width: `${percent}%` }}
                    />
                  </div>
                  <div className="keyword-search-progress-note">
                    首次使用会解析书籍并构建统一的连续语料索引，之后所有书按同一份语料检索，速度只与文字总量有关；可随时点击“停止搜索”。
                  </div>
                </div>
              ) : null}

              {activeResult ? (
                <>
                  <div className="keyword-search-stats">
                    <div className="keyword-search-stat-chips">
                      <span className="keyword-search-stat-chip">
                        扫描 {activeResult.stats.scannedBooks} /{" "}
                        {activeResult.stats.totalBooks} 本
                      </span>
                      <span className="keyword-search-stat-chip accent">
                        命中 {activeResult.stats.matchedBooks} 本
                      </span>
                      <span className="keyword-search-stat-chip">
                        共 {activeResult.stats.totalHits} 次
                      </span>
                      {activeResult.stats.skippedBooks > 0 ? (
                        <span
                          className="keyword-search-stat-chip muted"
                          title={`跳过的格式：${skippedDetail || "无本地正文"}`}
                        >
                          跳过 {activeResult.stats.skippedBooks} 本
                        </span>
                      ) : null}
                      <span className="keyword-search-stat-chip subtle">
                        {activeResult.matchMode === "all"
                          ? "同时包含全部关键词"
                          : "包含任意关键词"}
                      </span>
                    </div>
                    <div className="keyword-search-result-actions">
                      <div className="keyword-search-view-switch">
                        <button
                          type="button"
                          className={resultView === "cards" ? "active" : ""}
                          onClick={() => setResultView("cards")}
                        >
                          书籍卡片
                        </button>
                        <button
                          type="button"
                          className={resultView === "matrix" ? "active" : ""}
                          onClick={() => setResultView("matrix")}
                        >
                          多维度列表
                        </button>
                      </div>
                      <button
                        type="button"
                        className="keyword-search-btn small ghost ai"
                        onClick={() => void handleAISummary()}
                        disabled={aiSummaryLoading || activeResult.results.length === 0}
                      >
                        {aiSummaryLoading ? "AI 总结中…" : "✦ AI 总结结果"}
                      </button>
                      {saving ? (
                        <span className="keyword-search-auto-saved">
                          正在自动保存…
                        </span>
                      ) : autoSaved ? (
                        <span className="keyword-search-auto-saved">
                          已自动保存
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="keyword-search-btn small primary"
                          onClick={() => void handleSaveResult()}
                        >
                          保存搜索结果
                        </button>
                      )}
                    </div>
                  </div>

                  {aiSummary || aiSummaryLoading ? (
                    <div className="keyword-search-ai-card">
                      <div className="keyword-search-ai-head">
                        <span>✦ AI 结果总结</span>
                        <button
                          type="button"
                          className="keyword-search-link"
                          onClick={() => setAiSummary("")}
                          disabled={aiSummaryLoading}
                        >
                          收起
                        </button>
                      </div>
                      <div className="keyword-search-ai-text">
                        {aiSummaryLoading ? "正在调用已配置的本地模型 / API 总结结果…" : aiSummary}
                      </div>
                    </div>
                  ) : null}

                  {activeResult.results.length === 0 ? (
                    <div className="keyword-search-empty">
                      <div className="keyword-search-empty-title">
                        没有找到包含这些关键词的书籍
                      </div>
                      <div className="keyword-search-empty-desc">
                        已扫描 {activeResult.stats.scannedBooks} 本本地书籍正文
                        {activeResult.stats.skippedBooks > 0
                          ? `，另有 ${activeResult.stats.skippedBooks} 本因无本地正文或格式不支持被跳过`
                          : ""}
                        。可尝试切换为“包含任意关键词”，或减少关键词数量。
                      </div>
                    </div>
                  ) : resultView === "matrix" ? (
                    <div className="keyword-search-matrix-wrap">
                      <table className="keyword-search-matrix">
                        <thead>
                          <tr>
                            <th>排名</th>
                            <th>书名</th>
                            <th>命中种类</th>
                            {activeResult.keywords.map((keyword) => (
                              <th key={keyword}>{keyword}</th>
                            ))}
                            <th>总命中</th>
                            <th>操作</th>
                          </tr>
                        </thead>
                        <tbody>
                          {activeResult.results.map((hit, index) => (
                            <tr key={hit.bookKey}>
                              <td className="keyword-search-matrix-rank">{index + 1}</td>
                              <td className="keyword-search-matrix-book" title={hit.bookName}>
                                {hit.bookName}
                                <span>{hit.author || hit.format}</span>
                              </td>
                              <td className="keyword-search-matrix-matched">
                                {getMatchedKeywordCount(hit)}/{activeResult.keywords.length}
                              </td>
                              {activeResult.keywords.map((keyword) => {
                                const count = hit.keywordHits[keyword] || 0;
                                return (
                                  <td
                                    key={keyword}
                                    className={count > 0 ? "hit" : "zero"}
                                    title={
                                      count > 0
                                        ? "点击跳转到该关键词的原文位置"
                                        : undefined
                                    }
                                    onClick={
                                      count > 0
                                        ? () =>
                                            void handleOpenKeyword(
                                              hit,
                                              keyword,
                                              activeResult.keywords
                                            )
                                        : undefined
                                    }
                                  >
                                    {count}
                                  </td>
                                );
                              })}
                              <td className="keyword-search-matrix-total">
                                {hit.totalHits}
                              </td>
                              <td>
                                <button
                                  type="button"
                                  className="keyword-search-btn small ghost"
                                  onClick={() => void handleOpenBook(hit)}
                                >
                                  打开
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <div className="keyword-search-results">
                      {activeResult.results.map((hit) => {
                        const expanded = Boolean(expandedBooks[hit.bookKey]);
                        const visibleSnippets = expanded
                          ? hit.snippets
                          : hit.snippets.slice(0, 3);
                        return (
                        <div className="keyword-search-book" key={hit.bookKey}>
                          <div className="keyword-search-book-cover">
                            {(hit.bookName || "书").slice(0, 1)}
                          </div>
                          <div className="keyword-search-book-main">
                            <div className="keyword-search-book-head">
                              <div className="keyword-search-book-info">
                                <div className="keyword-search-book-name">
                                  {hit.bookName}
                                </div>
                                <div className="keyword-search-book-meta">
                                  {hit.author ? `${hit.author} · ` : ""}
                                  {hit.format}
                                </div>
                              </div>
                              <div className="keyword-search-book-head-right">
                                <span className="keyword-search-hit-badge">
                                  命中 {getMatchedKeywordCount(hit)}/{activeResult.keywords.length} 种 · 共 {hit.totalHits} 次
                                </span>
                                <button
                                  type="button"
                                  className="keyword-search-btn small ghost"
                                  onClick={() => void handleOpenBook(hit)}
                                >
                                  打开书籍
                                </button>
                              </div>
                            </div>
                            <div className="keyword-search-keyword-counts">
                              {Object.entries(hit.keywordHits).map(
                                ([keyword, count]) => (
                                  <span
                                    className={`keyword-search-keyword-count ${
                                      count > 0 ? "hit clickable" : "zero"
                                    }`}
                                    key={keyword}
                                    title={
                                      count > 0
                                        ? "点击跳转到该关键词的原文位置"
                                        : undefined
                                    }
                                    onClick={
                                      count > 0
                                        ? () =>
                                            void handleOpenKeyword(
                                              hit,
                                              keyword,
                                              activeResult.keywords
                                            )
                                        : undefined
                                    }
                                  >
                                    {keyword}
                                    <b>{count}</b> 次
                                  </span>
                                )
                              )}
                            </div>
                            {hit.snippets.length > 0 ? (
                              <div className="keyword-search-snippets">
                                {visibleSnippets.map((snippet, index) => {
                                  const snippetKey = `${hit.bookKey}:${index}:${snippet.text}`;
                                  return (
                                    <div
                                      className={`keyword-search-snippet clickable ${
                                        activeSnippetKey === snippetKey
                                          ? "active"
                                          : ""
                                      }`}
                                      key={`${snippet.chapter}-${index}`}
                                      role="button"
                                      tabIndex={0}
                                      title="点击跳转到原文位置"
                                      onClick={() =>
                                        void handleOpenSnippet(
                                          hit,
                                          snippet,
                                          index,
                                          activeResult.keywords
                                        )
                                      }
                                      onKeyDown={(event) => {
                                        if (
                                          event.key === "Enter" ||
                                          event.key === " "
                                        ) {
                                          event.preventDefault();
                                          void handleOpenSnippet(
                                            hit,
                                            snippet,
                                            index,
                                            activeResult.keywords
                                          );
                                        }
                                      }}
                                    >
                                      <div className="keyword-search-snippet-chapter">
                                        {snippet.chapter}
                                      </div>
                                      <div className="keyword-search-snippet-text">
                                        {renderHighlighted(
                                          snippet.text,
                                          activeResult.keywords
                                        )}
                                      </div>
                                    </div>
                                  );
                                })}
                                {hit.totalHits > 3 || hit.snippets.length > 3 ? (
                                  <button
                                    type="button"
                                    className="keyword-search-more-btn"
                                    disabled={snippetLoadingBook === hit.bookKey}
                                    onClick={() => void handleToggleSnippets(hit)}
                                  >
                                    {snippetLoadingBook === hit.bookKey
                                      ? "正在加载全部命中片段…"
                                      : expanded
                                        ? "收起命中片段"
                                        : `展开全部命中片段（共 ${hit.totalHits} 条）`}
                                  </button>
                                ) : null}
                              </div>
                            ) : null}
                          </div>
                        </div>
                        );
                      })}
                    </div>
                  )}
                </>
              ) : searching ? null : (
                <div className="keyword-search-empty">
                  <div className="keyword-search-empty-title">
                    一键搜索书架里所有书籍的正文关键词
                  </div>
                  <div className="keyword-search-empty-desc">
                    输入单个或多个关键词，查看命中哪些书、命中几次以及上下文片段；支持保存结果与 AI
                    提取关键词 / 总结结果。
                  </div>
                  <div className="keyword-search-tips">
                    <span>• 多个关键词用空格分隔</span>
                    <span>• 默认要求同时命中全部关键词，可切换任意命中</span>
                    <span>• 支持 TXT / EPUB / MOBI / AZW3 / DOCX / MD / HTML / PDF 文字层</span>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        <div className="keyword-search-footer">
          网络书、漫画、扫描版 PDF 等没有本地正文的书籍会在搜索时跳过并计入统计；文件夹批量导入沿用原导入弹窗。
        </div>
      </div>
  );
  if (!isDialog) {
    return content;
  }
  return (
    <div
      className="keyword-search-mask"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) closeDialog();
      }}
    >
      {content}
    </div>
  );
};

export default KeywordSearchDialog;