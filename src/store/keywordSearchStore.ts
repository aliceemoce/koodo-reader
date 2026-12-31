import { create } from "zustand";
import type {
  KeywordMatchMode,
  KeywordSearchProgress,
  KeywordSearchResultPayload,
  SavedKeywordSearchSummary,
} from "../utils/keywordSearch/types";
import {
  getSavedKeywordSearchRecord,
  listSavedKeywordSearchSummaries,
  loadKeywordSearchSession,
} from "../utils/keywordSearch/storage";

/** 后台关键词搜索任务：不绑定弹窗/页面组件生命周期，关闭弹窗或切换书籍都会继续执行 */
export interface KeywordSearchJob {
  id: number;
  running: boolean;
  stopping: boolean;
  keywords: string[];
  matchMode: KeywordMatchMode;
  progress: KeywordSearchProgress | null;
  startedAt: number;
  finishedAt: number;
  completed: boolean;
  cancelled: boolean;
  result: KeywordSearchResultPayload | null;
  recordId: string | null;
  hasUnviewedResult: boolean;
}

interface KeywordSearchStoreState {
  query: string;
  matchMode: KeywordMatchMode;
  activeResult: KeywordSearchResultPayload | null;
  activeResultId: string | null;
  /** 每次用户主动切换查看内容（查看其它结果、打开书籍跳转等）都会递增，用于避免后台搜索完成时抢走当前视图 */
  resultViewRevision: number;
  tab: "results" | "saved";
  resultView: "cards" | "matrix";
  aiSummary: string;
  scrollTop: number;
  readerPinned: boolean;
  readerGlobalSearchOpen: boolean;
  sessionHydrated: boolean;
  sessionHydrating: boolean;
  savedSearches: SavedKeywordSearchSummary[];
  savedLoading: boolean;
  savedLoaded: boolean;
  searchJob: KeywordSearchJob | null;
  setQuery: (value: string) => void;
  setMatchMode: (value: KeywordMatchMode) => void;
  setActiveResult: (value: KeywordSearchResultPayload | null) => void;
  setActiveResultId: (value: string | null) => void;
  setTab: (value: "results" | "saved") => void;
  setResultView: (value: "cards" | "matrix") => void;
  setAiSummary: (value: string) => void;
  setScrollTop: (value: number) => void;
  setReaderPinned: (value: boolean) => void;
  setReaderGlobalSearchOpen: (value: boolean) => void;
  mergeSavedSearches: (records: SavedKeywordSearchSummary[]) => void;
  refreshSavedSearches: () => Promise<void>;
  viewKeywordSearchJobResult: () => void;
  dismissSearchJobNotice: () => void;
  hydrateSession: () => Promise<void>;
  resetForNewSearch: () => void;
}

export const useKeywordSearchStore = create<KeywordSearchStoreState>((set, get) => ({
  query: "",
  matchMode: "all",
  activeResult: null,
  activeResultId: null,
  resultViewRevision: 0,
  tab: "results",
  resultView: "cards",
  aiSummary: "",
  scrollTop: 0,
  readerPinned: false,
  readerGlobalSearchOpen: false,
  sessionHydrated: false,
  sessionHydrating: false,
  savedSearches: [],
  savedLoading: false,
  savedLoaded: false,
  searchJob: null,
  setQuery: (query) => set({ query }),
  setMatchMode: (matchMode) => set({ matchMode }),
  setActiveResult: (activeResult) =>
    set((state) => ({
      activeResult,
      resultViewRevision: state.resultViewRevision + 1,
    })),
  setActiveResultId: (activeResultId) => set({ activeResultId }),
  setTab: (tab) => set({ tab }),
  setResultView: (resultView) => set({ resultView }),
  setAiSummary: (aiSummary) => set({ aiSummary }),
  setScrollTop: (scrollTop) => set({ scrollTop }),
  setReaderPinned: (readerPinned) => set({ readerPinned }),
  setReaderGlobalSearchOpen: (readerGlobalSearchOpen) =>
    set({ readerGlobalSearchOpen }),
  mergeSavedSearches: (records) => {
    if (!records.length) return;
    set((state) => {
      const ids = new Set(records.map((item) => item.id));
      const merged = [
        ...records,
        ...state.savedSearches.filter((item) => !ids.has(item.id)),
      ];
      merged.sort(
        (a, b) =>
          (b.updatedAt ?? b.createdAt ?? 0) -
          (a.updatedAt ?? a.createdAt ?? 0)
      );
      return { savedSearches: merged };
    });
  },
  refreshSavedSearches: async () => {
    set({ savedLoading: true });
    try {
      const list = await listSavedKeywordSearchSummaries();
      set({ savedSearches: list, savedLoaded: true });
    } catch (error) {
      console.error("读取已保存搜索失败:", error);
    } finally {
      set({ savedLoading: false });
    }
  },
  viewKeywordSearchJobResult: () => {
    const job = get().searchJob;
    if (!job?.result) return;
    set((state) => ({
      query: job.keywords.join(" "),
      matchMode: job.matchMode,
      activeResult: job.result,
      activeResultId: job.recordId,
      aiSummary: "",
      scrollTop: 0,
      tab: "results",
      resultViewRevision: state.resultViewRevision + 1,
      searchJob: { ...job, hasUnviewedResult: false },
    }));
  },
  dismissSearchJobNotice: () => {
    set((state) => {
      if (!state.searchJob || state.searchJob.running) return {};
      return { searchJob: { ...state.searchJob, hasUnviewedResult: false } };
    });
  },
  hydrateSession: async () => {
    if (get().sessionHydrated || get().sessionHydrating) return;
    if (get().activeResult || get().query) {
      set({ sessionHydrated: true });
      return;
    }
    set({ sessionHydrating: true });
    try {
      const session = await loadKeywordSearchSession();
      if (!session) {
        set({ sessionHydrated: true });
        return;
      }
      if (get().activeResult || get().query) {
        set({ sessionHydrated: true });
        return;
      }
      let activeResult = session.activeResult || null;
      let activeResultId = session.activeResultId || null;
      if (activeResultId) {
        try {
          const record = await getSavedKeywordSearchRecord(activeResultId);
          if (record) {
            activeResult = {
              query: record.query,
              keywords: record.keywords,
              matchMode: record.matchMode,
              results: record.results,
              stats: record.stats,
            };
          } else {
            activeResultId = null;
          }
        } catch (error) {
          activeResultId = null;
        }
      }
      set({
        query: session.query || "",
        matchMode: session.matchMode || "all",
        activeResult,
        activeResultId,
        tab: session.tab || "results",
        resultView: session.resultView || "cards",
        aiSummary: session.aiSummary || "",
        scrollTop: typeof session.scrollTop === "number" ? session.scrollTop : 0,
        sessionHydrated: true,
      });
    } catch (error) {
      console.warn("恢复当前搜索会话失败:", error);
      set({ sessionHydrated: true });
    } finally {
      set({ sessionHydrating: false });
    }
  },
  resetForNewSearch: () =>
    set({
      activeResult: null,
      activeResultId: null,
      aiSummary: "",
      scrollTop: 0,
      tab: "results",
    }),
}));
