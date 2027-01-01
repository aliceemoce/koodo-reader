import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useNavigate } from "react-router-dom";
import toast from "react-hot-toast";
import { ConfigService } from "../../assets/lib/kookit-extra-browser.min";
import BookUtil from "../../utils/file/bookUtil";
import {
  KeywordBookHit,
  KeywordJumpTarget,
  KeywordSearchBook,
  KeywordSearchResultPayload,
  KeywordSnippet,
  SavedKeywordSearchSummary,
} from "../../utils/keywordSearch/types";
import {
  DEFAULT_SNIPPET_LIMIT,
  getMatchedKeywordCount,
  matchChaptersAgainstKeywords,
  parseKeywordQuery,
} from "../../utils/keywordSearch/matcher";
import {
  clearBookTextIndex,
  getIndexedBookChapters,
} from "../../utils/keywordSearch/extract";
import {
  deleteSavedKeywordSearch,
  getSavedKeywordSearchRecord,
  saveCombinedKeywordSearch,
  saveKeywordSearchMany,
  saveKeywordSearchSession,
} from "../../utils/keywordSearch/storage";
import {
  getKeywordSearchableBooks,
  startKeywordSearchJob,
  stopKeywordSearchJob,
} from "../../utils/keywordSearch/job";
import { clearUnifiedCorpus } from "../../utils/keywordSearch/corpus";
import {
  extractKeywordsWithAI,
  summarizeSearchResultsWithAI,
} from "../../utils/keywordSearch/ai";
import {
  analyzeKeywordRequirementWithAI,
  buildFallbackKeywordPlan,
  buildKeywordMiningResult,
  hasKeywordMiningAIModel,
  KeywordMiningProgress,
  KeywordMiningResult,
  KeywordPlan,
} from "../../utils/keywordSearch/mining";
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
  String(keyword || "")
    .trim()
    .toLocaleLowerCase();

const INITIAL_VISIBLE_RESULTS = 30;
const RESULTS_CHUNK_SIZE = 30;
const INITIAL_VISIBLE_SAVED = 40;
const SAVED_CHUNK_SIZE = 40;
const MAX_KEYWORD_TAGS = 120;

/** 点击历史标签：未加入搜索框则加入，已加入则移除，可连续累积多个关键词。 */
const toggleKeywordInQuery = (query: string, keyword: string): string => {
  const target = keywordChipKey(keyword);
  if (!target) return query;
  const current = parseKeywordQuery(query);
  const exists = current.some((item) => keywordChipKey(item) === target);
  const next = exists
    ? current.filter((item) => keywordChipKey(item) !== target)
    : [...current, String(keyword || "").trim()];
  return next.join(" ");
};

const formatPercent = (value: number): string =>
  `${Math.round(Math.max(0, Number(value) || 0) * 100)}%`;

const MINING_ROLE_LABEL: Record<string, string> = {
  seed: "种子锚点",
  attribute: "高置信属性词",
  suggested: "建议词",
  weak: "弱相关",
  noise: "噪声词",
};

const MINING_ROLE_HINT: Record<string, string> = {
  seed: "用于圈定目标书，本身不作为“发现词”判断",
  attribute: "命中书足够多，且出现该词的书中属于目标书的比例高、提升度也高",
  suggested: "有一定相关性和区分度，但未达到高置信门槛",
  weak: "与目标书相关性或区分度不足",
  noise: "在全部书里太常见，几乎不能区分目标属性",
};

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
  const activeResultId = useKeywordSearchStore((s) => s.activeResultId);
  const setActiveResultId = useKeywordSearchStore((s) => s.setActiveResultId);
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
  const savedSearches = useKeywordSearchStore((s) => s.savedSearches);
  const savedLoading = useKeywordSearchStore((s) => s.savedLoading);
  const searchJob = useKeywordSearchStore((s) => s.searchJob);
  const viewKeywordSearchJobResult = useKeywordSearchStore(
    (s) => s.viewKeywordSearchJobResult
  );
  const dismissSearchJobNotice = useKeywordSearchStore(
    (s) => s.dismissSearchJobNotice
  );
  const currentBook = useAppStore((s) => s.book.currentBook);
  const htmlBook = useAppStore((s) => s.reader.htmlBook);
  const navigate = useNavigate();
  const [activeSnippetKey, setActiveSnippetKey] = useState("");
  const [expandedBooks, setExpandedBooks] = useState<Record<string, boolean>>(
    {}
  );
  const [snippetLoadingBook, setSnippetLoadingBook] = useState("");
  const lastAutoJumpRef = useRef("");
  const searching = Boolean(searchJob?.running);
  const stopping = Boolean(searchJob?.running && searchJob?.stopping);
  const progress = searchJob?.running ? searchJob?.progress || null : null;
  const [saving, setSaving] = useState(false);
  const autoSaved = Boolean(activeResultId);
  const [aiKeywordLoading, setAiKeywordLoading] = useState(false);
  const [aiSummaryLoading, setAiSummaryLoading] = useState(false);
  const [viewingSavedId, setViewingSavedId] = useState("");
  const [visibleResultCount, setVisibleResultCount] = useState(
    INITIAL_VISIBLE_RESULTS
  );
  const [visibleSavedCount, setVisibleSavedCount] = useState(
    INITIAL_VISIBLE_SAVED
  );
  const [clearingIndex, setClearingIndex] = useState(false);
  const [miningOpen, setMiningOpen] = useState(false);
  const [miningRequirement, setMiningRequirement] = useState("");
  const [miningLoading, setMiningLoading] = useState(false);
  const [miningScanning, setMiningScanning] = useState(false);
  const [miningProgress, setMiningProgress] =
    useState<KeywordMiningProgress | null>(null);
  const [miningPlan, setMiningPlan] = useState<KeywordPlan | null>(null);
  const [miningNote, setMiningNote] = useState("");
  const [miningResult, setMiningResult] = useState<KeywordMiningResult | null>(
    null
  );
  const [miningError, setMiningError] = useState("");
  const [miningIncluded, setMiningIncluded] = useState<string[]>([]);
  const [miningBlocked, setMiningBlocked] = useState<string[]>([]);
  const miningCancelRef = useRef(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const resultMoreRef = useRef<HTMLDivElement | null>(null);
  const savedMoreRef = useRef<HTMLDivElement | null>(null);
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
      // 有已保存记录 id 时只存 id，恢复时按 id 读回，避免整包结果反复写入 IndexedDB
      activeResult: snapshot.activeResultId ? null : snapshot.activeResult,
      activeResultId: snapshot.activeResultId,
      tab: snapshot.tab,
      resultView: snapshot.resultView,
      aiSummary: snapshot.aiSummary,
      scrollTop: snapshot.scrollTop,
    });
  }, []);

  const refreshSavedSearches = useCallback(async () => {
    await useKeywordSearchStore.getState().refreshSavedSearches();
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
    activeResultId,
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
      bodyRef.current.scrollTop = useKeywordSearchStore.getState().scrollTop;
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
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [isActive, activeResult, tab, resultView]);

  useEffect(() => {
    if (tab === "saved") {
      setVisibleSavedCount(INITIAL_VISIBLE_SAVED);
    }
  }, [tab]);

  useEffect(() => {
    setExpandedBooks({});
    setActiveSnippetKey("");
    setVisibleResultCount(INITIAL_VISIBLE_RESULTS);
  }, [activeResultId]);

  useEffect(() => {
    if (tab !== "saved") return;
    const node = savedMoreRef.current;
    if (!node) return;
    const total = savedSearches.length;
    if (visibleSavedCount >= total) return;
    if (typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisibleSavedCount((count) =>
            Math.min(total, count + SAVED_CHUNK_SIZE)
          );
        }
      },
      { root: bodyRef.current, rootMargin: "240px 0px" }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [tab, savedSearches.length, visibleSavedCount]);

  useEffect(() => {
    if (!isDialog || !isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        // 关闭弹窗不打断后台搜索；搜索会继续在后台进行
        setIsOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isDialog, isOpen]);

  const closeDialog = () => {
    // 关闭弹窗/侧栏不会取消后台搜索
    if (isDialog) {
      setIsOpen(false);
    } else {
      onClose?.();
    }
  };

  const handleSearch = async (overrideKeywords?: string[]) => {
    if (searching) {
      stopKeywordSearchJob();
      return;
    }
    const parsedKeywords = parseKeywordQuery(query);
    const keywords = overrideKeywords?.length ? overrideKeywords : parsedKeywords;
    if (!overrideKeywords?.length && keywords.length === 0) {
      toast.error("请输入至少一个关键词");
      inputRef.current?.focus();
      return;
    }
    setVisibleResultCount(INITIAL_VISIBLE_RESULTS);
    // 搜索任务放到后台运行：不重置正在查看的结果，也不阻塞浏览其它书和已保存结果
    void startKeywordSearchJob(keywords, matchMode);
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
      let savedId: string | null = null;
      if (activeResult.keywords.length > 1) {
        const combined = await saveCombinedKeywordSearch(
          activeResult,
          saveMeta
        );
        savedId = combined?.id || null;
      }
      const records = await saveKeywordSearchMany([activeResult], saveMeta);
      if (!savedId) savedId = records[0]?.id || null;
      setActiveResultId(savedId);
      await refreshSavedSearches();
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
      useKeywordSearchStore.setState((state) => ({
        savedSearches: state.savedSearches.filter((item) => item.id !== id),
      }));
      if (useKeywordSearchStore.getState().activeResultId === id) {
        setActiveResultId(null);
      }
      toast.success("已删除保存的搜索");
    } catch (error) {
      console.error("删除保存的搜索失败:", error);
      toast.error("删除失败");
    }
  };

  const handleViewSaved = async (item: SavedKeywordSearchSummary) => {
    // 后台搜索期间也可以查看其它已保存结果，不打断正在进行的搜索
    if (viewingSavedId) return;
    setViewingSavedId(item.id);
    try {
      const record = await getSavedKeywordSearchRecord(item.id);
      if (!record) {
        toast.error("找不到该已保存的搜索结果");
        await refreshSavedSearches();
        return;
      }
      const payload: KeywordSearchResultPayload = {
        query: record.query,
        keywords: record.keywords,
        matchMode: record.matchMode,
        results: record.results,
        stats: record.stats,
      };
      setQuery(record.query);
      setMatchMode(record.matchMode);
      setActiveResult(payload);
      setActiveResultId(record.id);
      setAiSummary("");
      setScrollTop(0);
      setExpandedBooks({});
      setVisibleResultCount(INITIAL_VISIBLE_RESULTS);
      setTab("results");
    } catch (error) {
      console.error("查看已保存搜索结果失败:", error);
      toast.error("查看已保存搜索结果失败");
    } finally {
      setViewingSavedId("");
    }
  };

  const handleToggleKeywordTag = (keyword: string) => {
    const current = useKeywordSearchStore.getState().query;
    setQuery(toggleKeywordInQuery(current, keyword));
  };

  const handleToggleMiningPanel = () => {
    setMiningOpen((open) => {
      const next = !open;
      if (next && !miningRequirement.trim()) {
        setMiningRequirement(query.trim());
      }
      return next;
    });
  };

  const handleStartKeywordMining = async () => {
    if (miningLoading) return;
    if (miningScanning) {
      miningCancelRef.current = true;
      return;
    }
    const requirement = (miningRequirement || query).trim();
    if (!requirement) {
      toast.error("请先输入想找的书或属性描述");
      return;
    }
    setMiningRequirement(requirement);
    setMiningError("");
    setMiningPlan(null);
    setMiningNote("");
    setMiningResult(null);
    setMiningIncluded([]);
    setMiningBlocked([]);
    setMiningProgress(null);
    miningCancelRef.current = false;
    const buildLocalPlan = (): KeywordPlan => {
      const fallback = buildFallbackKeywordPlan(requirement);
      if (fallback.seeds.length || fallback.candidates.length) return fallback;
      return {
        seeds: parseKeywordQuery(requirement),
        candidates: [],
      };
    };
    let plan: KeywordPlan;
    try {
      setMiningLoading(true);
      if (hasKeywordMiningAIModel()) {
        try {
          plan = await analyzeKeywordRequirementWithAI(requirement);
        } catch (aiError) {
          const message =
            aiError instanceof Error
              ? aiError.message
              : "AI 分析关键词需求失败";
          plan = buildLocalPlan();
          const note = `AI 找词失败（${message}），已改用本地规则拆词统计`;
          setMiningNote(note);
          toast(note);
        }
      } else {
        plan = buildLocalPlan();
        const note = "未配置 AI 模型，已按输入内容直接拆词统计";
        setMiningNote(note);
        toast(note);
      }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "AI 分析关键词需求失败";
      setMiningError(message);
      toast.error(message);
      setMiningLoading(false);
      return;
    }
    setMiningLoading(false);
    if (miningCancelRef.current) {
      setMiningScanning(false);
      return;
    }
    if (!plan.seeds.length && !plan.candidates.length) {
      setMiningError("没有可用于统计的关键词，请换个更具体的描述");
      return;
    }
    setMiningPlan(plan);
    setMiningScanning(true);
    try {
      const books = await getKeywordSearchableBooks();
      const result = await buildKeywordMiningResult({
        books: books as KeywordSearchBook[],
        requirement,
        plan,
        onProgress: setMiningProgress,
        shouldCancel: () => miningCancelRef.current,
      });
      setMiningResult(result);
      if (result.positiveBooks === 0) {
        toast("统计完成，但种子词没有命中任何书");
      } else {
        toast.success(
          `统计完成：扫描 ${result.scannedBooks} 本，目标书 ${result.positiveBooks} 本`
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "关键词统计失败";
      if (message === "已停止统计") {
        toast("已停止关键词统计");
      } else {
        setMiningError(message);
        toast.error(message);
      }
    } finally {
      setMiningScanning(false);
      setMiningProgress(null);
    }
  };

  const handleToggleMiningInclude = (keyword: string) => {
    setMiningIncluded((prev) =>
      prev.includes(keyword)
        ? prev.filter((item) => item !== keyword)
        : [...prev, keyword]
    );
    setMiningBlocked((prev) => prev.filter((item) => item !== keyword));
  };

  const handleToggleMiningBlock = (keyword: string) => {
    setMiningBlocked((prev) =>
      prev.includes(keyword)
        ? prev.filter((item) => item !== keyword)
        : [...prev, keyword]
    );
    setMiningIncluded((prev) => prev.filter((item) => item !== keyword));
  };

  const handleSearchWithMiningRules = async () => {
    const chosen = miningIncluded.length
      ? miningIncluded
      : miningResult?.seeds?.length
        ? miningResult.seeds
        : parseKeywordQuery(miningRequirement);
    if (!chosen.length) {
      toast.error("请先完成统计并选择要使用的关键词");
      return;
    }
    setQuery(chosen.join(" "));
    setMatchMode("any");
    setTab("results");
    await handleSearch(chosen);
  };

  const blockedBookKeys = useMemo(() => {
    const keys = new Set<string>();
    if (!miningResult || !miningBlocked.length) return keys;
    miningBlocked.forEach((keyword) => {
      (miningResult.hitBookKeys[keyword] || []).forEach((bookKey) =>
        keys.add(bookKey)
      );
    });
    return keys;
  }, [miningResult, miningBlocked]);

  const displayResult = useMemo(() => {
    if (!activeResult) return null;
    if (!blockedBookKeys.size) return activeResult;
    const results = activeResult.results.filter(
      (hit) => !blockedBookKeys.has(hit.bookKey)
    );
    const totalHits = results.reduce((sum, hit) => sum + hit.totalHits, 0);
    return {
      ...activeResult,
      results,
      stats: {
        ...activeResult.stats,
        matchedBooks: results.length,
        totalHits,
      },
    };
  }, [activeResult, blockedBookKeys]);

  const displayResultKey = displayResult
    ? `${displayResult.query}|${displayResult.matchMode}|${displayResult.stats.totalBooks}|${displayResult.stats.scannedBooks}|${displayResult.results.length}`
    : "";
  useEffect(() => {
    setVisibleResultCount(INITIAL_VISIBLE_RESULTS);
  }, [displayResultKey]);

  useEffect(() => {
    if (tab !== "results" || !displayResult) return;
    const node = resultMoreRef.current;
    if (!node) return;
    const total = displayResult.results.length;
    if (visibleResultCount >= total) return;
    if (typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisibleResultCount((count) =>
            Math.min(total, count + RESULTS_CHUNK_SIZE)
          );
        }
      },
      { root: bodyRef.current, rootMargin: "320px 0px" }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [tab, displayResult, visibleResultCount, resultView]);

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
          toast.error("定位关键词位置失败，请重试");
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
      toast.error("定位关键词位置失败，请重试");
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
  const savedKeywordTags: string[] = [];
  {
    const seenTags = new Set<string>();
    for (const item of savedSearches) {
      for (const keyword of item.keywords || []) {
        const text = String(keyword || "").trim();
        const key = keywordChipKey(text);
        if (!text || !key || seenTags.has(key)) continue;
        seenTags.add(key);
        savedKeywordTags.push(text);
        if (savedKeywordTags.length >= MAX_KEYWORD_TAGS) break;
      }
      if (savedKeywordTags.length >= MAX_KEYWORD_TAGS) break;
    }
  }
  const resultList = displayResult?.results || [];
  const visibleResults = resultList.slice(0, visibleResultCount);
  const hasMoreResults = visibleResults.length < resultList.length;
  const visibleSavedSearches = savedSearches.slice(0, visibleSavedCount);
  const hasMoreSaved = visibleSavedSearches.length < savedSearches.length;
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
            onClick={handleToggleMiningPanel}
            title="让 AI 根据需求提出种子词和候选词，再对全库正文统计出现概率、目标覆盖率和提升度，可勾选使用或屏蔽"
          >
            {miningOpen ? "✦ 收起 AI 找词" : "✦ AI 找词与统计"}
          </button>
        </div>
        <div className="keyword-search-tag-row">
          <span className="keyword-search-tag-label">历史关键词</span>
          <div className="keyword-search-tag-list">
            {savedKeywordTags.length > 0 ? (
              savedKeywordTags.map((keyword) => {
                const active = parsedQuery.some(
                  (item) => keywordChipKey(item) === keywordChipKey(keyword)
                );
                return (
                  <button
                    type="button"
                    key={keywordChipKey(keyword)}
                    className={`keyword-search-token keyword-search-token-button keyword-search-tag-button${
                      active ? " active" : ""
                    }`}
                    aria-pressed={active}
                    title={
                      active
                        ? "点击从搜索框移除该关键词"
                        : "点击添加到搜索框，可连续点击多个标签组合多个关键词"
                    }
                    onClick={() => handleToggleKeywordTag(keyword)}
                  >
                    {keyword}
                  </button>
                );
              })
            ) : (
              <span className="keyword-search-tag-empty">
                搜索过的关键词会显示在这里，点击标签即可加入搜索框，可连续点击多个标签
              </span>
            )}
          </div>
        </div>
        <div className="keyword-search-options-row">
          <div className="keyword-search-mode-group">
            <span className="keyword-search-option-label">组合方式</span>
            <div className="keyword-search-segmented">
              <button
                type="button"
                className={matchMode === "all" ? "active" : ""}
                onClick={() => setMatchMode("all")}
              >
                同时包含全部关键词
              </button>
              <button
                type="button"
                className={matchMode === "any" ? "active" : ""}
                onClick={() => setMatchMode("any")}
              >
                包含任意关键词
              </button>
            </div>
          </div>
          <div className="keyword-search-token-preview">
            {parsedQuery.map((keyword) => (
              <button
                type="button"
                className="keyword-search-token keyword-search-token-button"
                key={keyword}
                title="点击从搜索框移除该关键词"
                onClick={() => handleToggleKeywordTag(keyword)}
              >
                {keyword} ×
              </button>
            ))}
          </div>
        </div>
        <div className="keyword-search-literal-note">
          每个关键词按输入原文固定字面匹配（不拆词、不改写）；多个关键词可同时检索并分别统计次数，结果优先按命中的关键词种类数排序，其次按总命中次数排序。
        </div>
      </div>

      {miningOpen ? (
        <div className="keyword-search-mining-panel">
          <div className="keyword-search-mining-head">
            <div>
              <div className="keyword-search-mining-title">
                ✦ AI 找词与属性统计
              </div>
              <div className="keyword-search-mining-subtitle">
                AI 先明确目标属性并给出高纯度种子锚点，再扫描全库统计候选词：命中任意种子锚点即视为目标书；种子锚点只负责定义目标，统计结果用来判断哪些候选词真正能代表目标属性。可直接勾选“使用”或“屏蔽”。
              </div>
            </div>
            <button
              type="button"
              className="keyword-search-link"
              onClick={() => setMiningOpen(false)}
              disabled={miningLoading || miningScanning}
            >
              收起
            </button>
          </div>
          <div className="keyword-search-mining-input-row">
            <textarea
              className="keyword-search-mining-input"
              value={miningRequirement}
              onChange={(event) => setMiningRequirement(event.target.value)}
              placeholder="描述你想找的书或属性，例如：有玉足、嫩足、美足描写的小说；或：主角从男性变成女性、有变身情节的书"
              disabled={miningLoading || miningScanning}
            />
            <button
              type="button"
              className="keyword-search-btn primary"
              onClick={() => void handleStartKeywordMining()}
              disabled={miningLoading}
            >
              {miningLoading
                ? "AI 分析中…"
                : miningScanning
                  ? "停止统计"
                  : "开始找词并统计"}
            </button>
          </div>
          {miningScanning && miningProgress ? (
            <div className="keyword-search-mining-progress">
              <div>
                正在扫描全库正文索引：{miningProgress.current} /{" "}
                {miningProgress.total} 本
              </div>
              <div className="keyword-search-progress-track">
                <div
                  className="keyword-search-progress-bar"
                  style={{
                    width: `${Math.min(
                      100,
                      Math.round(
                        (miningProgress.current /
                          Math.max(1, miningProgress.total)) *
                          100
                      )
                    )}%`,
                  }}
                />
              </div>
            </div>
          ) : null}
          {miningPlan && (miningScanning || miningLoading) ? (
            <div className="keyword-search-mining-plan">
              {miningPlan.attribute ? `目标属性：${miningPlan.attribute}；` : ""}
              种子锚点：{miningPlan.seeds.join(" ") || "无"}
              {miningPlan.candidates.length
                ? `；候选词：${miningPlan.candidates.join(" ")}`
                : ""}
            </div>
          ) : null}
          {miningNote ? (
            <div className="keyword-search-mining-plan">{miningNote}</div>
          ) : null}
          {miningError ? (
            <div className="keyword-search-mining-error">{miningError}</div>
          ) : null}
          {miningResult ? (
            <>
              <div className="keyword-search-mining-summary">
                {miningResult.attribute ? (
                  <span>目标属性：{miningResult.attribute}</span>
                ) : null}
                <span>
                  已扫描 {miningResult.scannedBooks} / {miningResult.totalBooks}{" "}
                  本；命中任意种子锚点即算目标书，共 {miningResult.positiveBooks} 本（占{" "}
                  {formatPercent(miningResult.baseRate)}）
                </span>
                <span>
                  判定标准（本次）：高置信属性词 = 命中书 ≥{" "}
                  {miningResult.minAttributeBooks} 且 P(属性|词) ≥{" "}
                  {formatPercent(miningResult.minAttributePrecision)} 且
                  提升度 ≥ 1.50（目标越泛，精确率门槛越高）；建议词 = 命中书 ≥{" "}
                  {miningResult.minSuggestedBooks} 且 P(属性|词) ≥ 65% 且
                  提升度 ≥ 1.30；其余为弱相关；覆盖全库 ≥ 20% 且提升度 &lt;
                  1.15 为噪声词。
                </span>
                <span>
                  P(属性|词) = 出现该词的书里属于目标书的比例；目标覆盖 =
                  目标书里出现该词的比例；提升度 = P(属性|词) ÷
                  目标书占全库比例。
                </span>
                <span>
                  种子锚点只用于定义目标书，本身不作为“发现词”；只用 2
                  到 4 个高纯度核心词圈定目标。
                </span>
                {miningResult.baseRate > 0.35 ? (
                  <span>
                    注意：本次目标书占比偏高（{formatPercent(miningResult.baseRate)}
                    ），说明种子锚点偏泛，提升度上限有限；建议输入更具体的需求后重新统计。
                  </span>
                ) : null}
              </div>
              {miningResult.positiveBooks === 0 ? (
                <div className="keyword-search-mining-error">
                  种子词没有命中任何书，无法定义目标属性；可以换更贴近正文的种子词重新统计。
                </div>
              ) : null}
              <div className="keyword-search-mining-table-wrap">
                <table className="keyword-search-mining-table">
                  <thead>
                    <tr>
                      <th>关键词</th>
                      <th>判断</th>
                      <th>命中书</th>
                      <th>目标覆盖</th>
                      <th>P(属性|词)</th>
                      <th>提升度</th>
                      <th>样例</th>
                      <th>规则</th>
                    </tr>
                  </thead>
                  <tbody>
                    {miningResult.candidates.map((stat) => (
                      <tr key={stat.keyword}>
                        <td>
                          <span className="keyword-search-token">
                            {stat.keyword}
                          </span>
                        </td>
                        <td>
                          <span
                            className={`keyword-search-mining-badge ${stat.role}`}
                            title={MINING_ROLE_HINT[stat.role] || ""}
                          >
                            {MINING_ROLE_LABEL[stat.role] || stat.role}
                          </span>
                        </td>
                        <td>{stat.books}</td>
                        <td>{formatPercent(stat.coverage)}</td>
                        <td>{formatPercent(stat.precision)}</td>
                        <td>{stat.lift ? stat.lift.toFixed(2) : "0"}</td>
                        <td
                          className="keyword-search-mining-sample"
                          title={stat.sample?.text || ""}
                        >
                          {stat.sample
                            ? `${stat.sample.bookName}：${stat.sample.text.slice(
                                0,
                                38
                              )}`
                            : "—"}
                        </td>
                        <td>
                          <div className="keyword-search-mining-row-actions">
                            <button
                              type="button"
                              className={`keyword-search-btn small ${
                                miningIncluded.includes(stat.keyword)
                                  ? "primary"
                                  : "ghost"
                              }`}
                              onClick={() =>
                                handleToggleMiningInclude(stat.keyword)
                              }
                            >
                              使用
                            </button>
                            <button
                              type="button"
                              className={`keyword-search-btn small ${
                                miningBlocked.includes(stat.keyword)
                                  ? "danger"
                                  : "ghost"
                              }`}
                              onClick={() =>
                                handleToggleMiningBlock(stat.keyword)
                              }
                            >
                              屏蔽
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="keyword-search-mining-actions">
                <div className="keyword-search-mining-selection">
                  <span>使用：{miningIncluded.join(" ") || "未选"}</span>
                  <span>屏蔽：{miningBlocked.join(" ") || "未选"}</span>
                </div>
                <div className="keyword-search-mining-action-buttons">
                  {miningIncluded.length || miningBlocked.length ? (
                    <button
                      type="button"
                      className="keyword-search-btn small ghost"
                      onClick={() => {
                        setMiningIncluded([]);
                        setMiningBlocked([]);
                      }}
                    >
                      清空选择
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="keyword-search-btn small primary"
                    onClick={() => void handleSearchWithMiningRules()}
                    disabled={
                      searching ||
                      miningScanning ||
                      (!miningIncluded.length && !miningResult.seeds.length)
                    }
                  >
                    按已选词搜索
                  </button>
                </div>
              </div>
            </>
          ) : null}
        </div>
      ) : null}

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

      {searchJob && (searchJob.running || searchJob.hasUnviewedResult) ? (
        <div
          className={`keyword-search-job-bar ${
            searchJob.running ? "running" : "done"
          }`}
        >
          {searchJob.running ? (
            <>
              <span className="keyword-search-job-text">
                后台搜索中：{searchJob.keywords.join(" ")}
                {progress
                  ? ` · ${
                      progress.phase === "matching"
                        ? "检索语料"
                        : progress.phase === "done"
                          ? "完成"
                          : "建立语料"
                    } ${progress.current}/${progress.total}`
                  : " · 准备中"}
                ；关闭弹窗、查看其它书籍或已保存结果都不会中断
              </span>
              <button
                type="button"
                className="keyword-search-btn small danger"
                disabled={stopping}
                onClick={() => stopKeywordSearchJob()}
              >
                {stopping ? "正在停止…" : "停止搜索"}
              </button>
            </>
          ) : (
            <>
              <span className="keyword-search-job-text">
                {searchJob.cancelled
                  ? `后台搜索已停止：${searchJob.keywords.join(" ")} · 已扫描 ${
                      searchJob.result?.stats.scannedBooks ?? 0
                    } 本，命中 ${searchJob.result?.stats.matchedBooks ?? 0} 本 · 共 ${
                      searchJob.result?.stats.totalHits ?? 0
                    } 次（已保留已扫描结果）`
                  : `后台搜索完成：${searchJob.keywords.join(" ")} · 命中 ${
                      searchJob.result?.stats.matchedBooks ?? 0
                    } 本 · 共 ${searchJob.result?.stats.totalHits ?? 0} 次`}
              </span>
              <button
                type="button"
                className="keyword-search-btn small primary"
                onClick={() => {
                  viewKeywordSearchJobResult();
                  setTab("results");
                }}
              >
                查看本次结果
              </button>
              <button
                type="button"
                className="keyword-search-btn small ghost"
                onClick={dismissSearchJobNotice}
              >
                忽略
              </button>
            </>
          )}
        </div>
      ) : null}

      <div
        className="keyword-search-body"
        ref={bodyRef}
        onScroll={(event) => {
          if (document.hidden) return;
          if (
            variant === "page" ||
            variant === "dialog" ||
            variant === "reader"
          ) {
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
                <div className="keyword-search-empty-title">
                  还没有保存的搜索结果
                </div>
                <div className="keyword-search-empty-desc">
                  每次搜索都会自动保存结果和已扫描进度，可在这里直接回看，不需要重新搜索
                </div>
              </div>
            ) : (
              <>
                {visibleSavedSearches.map((item) => (
                  <div className="keyword-search-saved-item" key={item.id}>
                    <div className="keyword-search-saved-main">
                      <div className="keyword-search-saved-query">
                        {item.keywords.map((keyword) => {
                          const active = parsedQuery.some(
                            (token) =>
                              keywordChipKey(token) === keywordChipKey(keyword)
                          );
                          return (
                            <button
                              type="button"
                              className={`keyword-search-token keyword-search-token-button${
                                active ? " active" : ""
                              }`}
                              key={keyword}
                              title={
                                active
                                  ? "点击从搜索框移除该关键词"
                                  : "点击添加到搜索框，可连续点击多个标签组合多个关键词"
                              }
                              onClick={() => handleToggleKeywordTag(keyword)}
                            >
                              {keyword}
                            </button>
                          );
                        })}
                        {item.keywords.length > 1 && (
                          <span className="keyword-search-mode-tag">
                            {item.matchMode === "all"
                              ? "全部命中"
                              : "任意命中"}
                          </span>
                        )}
                      </div>
                      <div className="keyword-search-saved-meta">
                        {formatTime(item.updatedAt ?? item.createdAt)} · 命中{" "}
                        {item.stats.matchedBooks} 本 · 共 {item.stats.totalHits}{" "}
                        次 · 扫描 {item.stats.scannedBooks}/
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
                        onClick={() => void handleViewSaved(item)}
                        disabled={Boolean(viewingSavedId)}
                      >
                        {viewingSavedId === item.id ? "正在打开…" : "查看"}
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
                ))}
                {hasMoreSaved ? (
                  <div className="keyword-search-load-more" ref={savedMoreRef}>
                    <button
                      type="button"
                      className="keyword-search-btn small ghost"
                      onClick={() =>
                        setVisibleSavedCount((count) =>
                          Math.min(
                            savedSearches.length,
                            count + SAVED_CHUNK_SIZE
                          )
                        )
                      }
                    >
                      显示更多已保存结果（已显示 {visibleSavedSearches.length} / 共{" "}
                      {savedSearches.length} 条）
                    </button>
                  </div>
                ) : null}
              </>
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
                  首次使用会解析书籍并构建统一的连续语料索引，之后所有书按同一份语料检索，速度只与文字总量有关。搜索在后台运行：可以关闭弹窗、去书架或阅读页看其它书、查看已保存结果，也可以随时点击“停止搜索”。
                </div>
              </div>
            ) : null}

            {displayResult ? (
              <>
                <div className="keyword-search-stats">
                  <div className="keyword-search-stat-chips">
                    <span className="keyword-search-stat-chip">
                      扫描 {displayResult.stats.scannedBooks} /{" "}
                      {displayResult.stats.totalBooks} 本
                    </span>
                    <span className="keyword-search-stat-chip accent">
                      命中 {displayResult.stats.matchedBooks} 本
                    </span>
                    <span className="keyword-search-stat-chip">
                      共 {displayResult.stats.totalHits} 次
                    </span>
                    {displayResult.stats.skippedBooks > 0 ? (
                      <span
                        className="keyword-search-stat-chip muted"
                        title={`跳过的格式：${skippedDetail || "无本地正文"}`}
                      >
                        跳过 {displayResult.stats.skippedBooks} 本
                      </span>
                    ) : null}
                    {(displayResult.stats.unindexedBooks || 0) > 0 ? (
                      <span
                        className="keyword-search-stat-chip muted"
                        title="这些书还没进入统一语料索引，本次检索没有覆盖它们"
                      >
                        未纳入语料 {displayResult.stats.unindexedBooks} 本
                      </span>
                    ) : null}
                    <span className="keyword-search-stat-chip subtle">
                      {displayResult.matchMode === "all"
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
                      disabled={
                        aiSummaryLoading || displayResult.results.length === 0
                      }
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
                      {aiSummaryLoading
                        ? "正在调用已配置的本地模型 / API 总结结果…"
                        : aiSummary}
                    </div>
                  </div>
                ) : null}

                {displayResult.results.length === 0 ? (
                  <div className="keyword-search-empty">
                    <div className="keyword-search-empty-title">
                      {(displayResult.stats.unindexedBooks || 0) > 0
                        ? "语料索引不完整，不能断定没有命中"
                        : "没有找到包含这些关键词的书籍"}
                    </div>
                    <div className="keyword-search-empty-desc">
                      已扫描 {displayResult.stats.scannedBooks} 本本地书籍正文
                      {(displayResult.stats.unindexedBooks || 0) > 0
                        ? `，还有 ${displayResult.stats.unindexedBooks} 本尚未纳入统一语料索引（未检索），本次结果不完整；重新搜索会把它们补建进语料`
                        : displayResult.stats.skippedBooks > 0
                          ? `，另有 ${displayResult.stats.skippedBooks} 本因无本地正文或格式不支持被跳过`
                          : ""}
                      。
                      {(displayResult.stats.unindexedBooks || 0) > 0
                        ? ""
                        : "可尝试切换为“包含任意关键词”，或减少关键词数量。"}
                    </div>
                  </div>
                ) : (
                  <>
                    {resultView === "matrix" ? (
                      <div className="keyword-search-matrix-wrap">
                        <table className="keyword-search-matrix">
                      <thead>
                        <tr>
                          <th>排名</th>
                          <th>书名</th>
                          <th>命中种类</th>
                          {displayResult.keywords.map((keyword) => (
                            <th key={keyword}>{keyword}</th>
                          ))}
                          <th>总命中</th>
                          <th>操作</th>
                        </tr>
                      </thead>
                      <tbody>
                        {visibleResults.map((hit, index) => (
                          <tr key={hit.bookKey}>
                            <td className="keyword-search-matrix-rank">
                              {index + 1}
                            </td>
                            <td
                              className="keyword-search-matrix-book"
                              title={hit.bookName}
                            >
                              {hit.bookName}
                              <span>{hit.author || hit.format}</span>
                            </td>
                            <td className="keyword-search-matrix-matched">
                              {getMatchedKeywordCount(hit)}/
                              {displayResult.keywords.length}
                            </td>
                            {displayResult.keywords.map((keyword) => {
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
                                            displayResult.keywords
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
                    {visibleResults.map((hit) => {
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
                                  命中 {getMatchedKeywordCount(hit)}/
                                  {displayResult.keywords.length} 种 · 共{" "}
                                  {hit.totalHits} 次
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
                                              displayResult.keywords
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
                                          displayResult.keywords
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
                                            displayResult.keywords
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
                                          displayResult.keywords
                                        )}
                                      </div>
                                    </div>
                                  );
                                })}
                                {hit.totalHits > 3 ||
                                hit.snippets.length > 3 ? (
                                  <button
                                    type="button"
                                    className="keyword-search-more-btn"
                                    disabled={
                                      snippetLoadingBook === hit.bookKey
                                    }
                                    onClick={() =>
                                      void handleToggleSnippets(hit)
                                    }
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
                    {hasMoreResults ? (
                      <div
                        className="keyword-search-load-more"
                        ref={resultMoreRef}
                      >
                        <button
                          type="button"
                          className="keyword-search-btn small ghost"
                          onClick={() =>
                            setVisibleResultCount((count) =>
                              Math.min(
                                resultList.length,
                                count + RESULTS_CHUNK_SIZE
                              )
                            )
                          }
                        >
                          继续显示更多书籍（已显示 {visibleResults.length} / 共{" "}
                          {resultList.length} 本）
                        </button>
                      </div>
                    ) : null}
                  </>
                )}
              </>
            ) : searching ? null : (
              <div className="keyword-search-empty">
                <div className="keyword-search-empty-title">
                  一键搜索书架里所有书籍的正文关键词
                </div>
                <div className="keyword-search-empty-desc">
                  输入单个或多个关键词，查看命中哪些书、命中几次以及上下文片段；支持保存结果与
                  AI 提取关键词 / 总结结果。
                </div>
                <div className="keyword-search-tips">
                  <span>• 多个关键词用空格分隔</span>
                  <span>• 默认要求同时命中全部关键词，可切换任意命中</span>
                  <span>
                    • 支持 TXT / EPUB / MOBI / AZW3 / DOCX / MD / HTML / PDF
                    文字层
                  </span>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      <div className="keyword-search-footer">
        网络书、漫画、扫描版 PDF
        等没有本地正文的书籍会在搜索时跳过并计入统计；文件夹批量导入沿用原导入弹窗。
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
