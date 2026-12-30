import { create } from "zustand";
import type {
  KeywordMatchMode,
  KeywordSearchResultPayload,
} from "../utils/keywordSearch/types";
import { loadKeywordSearchSession } from "../utils/keywordSearch/storage";

interface KeywordSearchStoreState {
  query: string;
  matchMode: KeywordMatchMode;
  activeResult: KeywordSearchResultPayload | null;
  tab: "results" | "saved";
  resultView: "cards" | "matrix";
  aiSummary: string;
  scrollTop: number;
  readerPinned: boolean;
  readerGlobalSearchOpen: boolean;
  sessionHydrated: boolean;
  sessionHydrating: boolean;
  setQuery: (value: string) => void;
  setMatchMode: (value: KeywordMatchMode) => void;
  setActiveResult: (value: KeywordSearchResultPayload | null) => void;
  setTab: (value: "results" | "saved") => void;
  setResultView: (value: "cards" | "matrix") => void;
  setAiSummary: (value: string) => void;
  setScrollTop: (value: number) => void;
  setReaderPinned: (value: boolean) => void;
  setReaderGlobalSearchOpen: (value: boolean) => void;
  hydrateSession: () => Promise<void>;
  resetForNewSearch: () => void;
}

export const useKeywordSearchStore = create<KeywordSearchStoreState>((set, get) => ({
  query: "",
  matchMode: "all",
  activeResult: null,
  tab: "results",
  resultView: "cards",
  aiSummary: "",
  scrollTop: 0,
  readerPinned: false,
  readerGlobalSearchOpen: false,
  sessionHydrated: false,
  sessionHydrating: false,
  setQuery: (query) => set({ query }),
  setMatchMode: (matchMode) => set({ matchMode }),
  setActiveResult: (activeResult) => set({ activeResult }),
  setTab: (tab) => set({ tab }),
  setResultView: (resultView) => set({ resultView }),
  setAiSummary: (aiSummary) => set({ aiSummary }),
  setScrollTop: (scrollTop) => set({ scrollTop }),
  setReaderPinned: (readerPinned) => set({ readerPinned }),
  setReaderGlobalSearchOpen: (readerGlobalSearchOpen) =>
    set({ readerGlobalSearchOpen }),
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
      set({
        query: session.query || "",
        matchMode: session.matchMode || "all",
        activeResult: session.activeResult || null,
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
      aiSummary: "",
      scrollTop: 0,
      tab: "results",
    }),
}));
