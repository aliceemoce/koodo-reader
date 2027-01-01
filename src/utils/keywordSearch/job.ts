import toast from "react-hot-toast";
import BookUtil from "../file/bookUtil";
import { ConfigService } from "../../assets/lib/kookit-extra-browser.min";
import { runKeywordSearch } from "./engine";
import {
  saveCombinedKeywordSearch,
  saveKeywordSearchMany,
  toSavedKeywordSearchSummary,
} from "./storage";
import { useKeywordSearchStore } from "../../store/keywordSearchStore";
import type {
  KeywordMatchMode,
  KeywordSearchBook,
  KeywordSearchResultPayload,
} from "./types";

/** 当前任务序号与取消开关；任务在模块级运行，不随弹窗关闭或页面切换而中断 */
let jobSeq = 0;
let cancelCurrentJob: (() => void) | null = null;

const isCurrentJob = (jobId: number): boolean => jobId === jobSeq;

/**
 * 全书搜索 / 全库统计使用的书目：排除已移入回收站（deletedBooks）的书，
 * 避免清理掉的重复书继续出现在搜索结果里。
 */
export const getKeywordSearchableBooks = async (): Promise<
  KeywordSearchBook[]
> => {
  const rawBooks = await BookUtil.getAllBooks();
  const books = Array.isArray(rawBooks) ? rawBooks : [];
  let deletedKeys: string[] = [];
  try {
    deletedKeys = (ConfigService.getAllListConfig("deletedBooks") as
      | string[]
      | null) || [];
  } catch (error) {
    deletedKeys = [];
  }
  if (!deletedKeys.length) return books as KeywordSearchBook[];
  const deletedSet = new Set(deletedKeys.map((key) => String(key)));
  return (books as KeywordSearchBook[]).filter(
    (book: any) => !deletedSet.has(String(book?.key ?? ""))
  );
};

export const stopKeywordSearchJob = (): void => {
  cancelCurrentJob?.();
  const job = useKeywordSearchStore.getState().searchJob;
  if (job?.running && !job.stopping) {
    useKeywordSearchStore.setState({ searchJob: { ...job, stopping: true } });
  }
};

export const startKeywordSearchJob = async (
  keywords: string[],
  matchMode: KeywordMatchMode
): Promise<void> => {
  const store = useKeywordSearchStore.getState();
  if (store.searchJob?.running) return;
  const jobId = ++jobSeq;
  let cancelled = false;
  cancelCurrentJob = () => {
    cancelled = true;
  };

  // 上一次结果没有保存过的话先落盘，再开始新的搜索；不打断当前正在查看的内容
  const previousResult = store.activeResult;
  if (previousResult && !store.activeResultId) {
    void saveKeywordSearchMany([previousResult])
      .then((records) => {
        if (records.length) {
          useKeywordSearchStore
            .getState()
            .mergeSavedSearches(records.map(toSavedKeywordSearchSummary));
        }
      })
      .catch((error) => {
        console.error("保留上一次搜索结果失败:", error);
      });
  }

  const viewRevisionAtStart = store.resultViewRevision;
  const startedAt = Date.now();
  const baseJob = {
    id: jobId,
    keywords,
    matchMode,
    startedAt,
    finishedAt: 0,
    completed: false,
    cancelled: false,
    result: null as KeywordSearchResultPayload | null,
    recordId: null as string | null,
    hasUnviewedResult: false,
  };
  useKeywordSearchStore.setState({
    searchJob: {
      ...baseJob,
      running: true,
      stopping: false,
      progress: null,
    },
  });

  let saveQueue: Promise<unknown> = Promise.resolve();
  let latestSnapshot: KeywordSearchResultPayload | null = null;
  let saveErrorNotified = false;

  const upsertRecord = (
    payload: KeywordSearchResultPayload,
    meta: { completed: boolean; cancelled: boolean },
    keywordPayloads?: KeywordSearchResultPayload[]
  ): Promise<string | null> => {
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
        if (isCurrentJob(jobId) && merged.length) {
          useKeywordSearchStore
            .getState()
            .mergeSavedSearches(merged.map(toSavedKeywordSearchSummary));
        }
        return combinedRecord?.id || records[0]?.id || null;
      } catch (error) {
        console.error("自动保存搜索进度失败:", error);
        if (!saveErrorNotified) {
          saveErrorNotified = true;
          toast.error("自动保存搜索结果失败");
        }
        return null;
      }
    });
    saveQueue = task;
    return task;
  };

  const finishJob = (
    patch: Partial<typeof baseJob> & { progress?: any }
  ): void => {
    if (!isCurrentJob(jobId)) return;
    const current = useKeywordSearchStore.getState().searchJob;
    if (!current || current.id !== jobId) return;
    useKeywordSearchStore.setState({
      searchJob: {
        ...current,
        running: false,
        stopping: false,
        finishedAt: Date.now(),
        ...patch,
      },
    });
  };

  try {
    const books = await getKeywordSearchableBooks();
    if (!isCurrentJob(jobId)) return;
    if (books.length === 0) {
      finishJob({ cancelled: true });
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
      onProgress: (item) => {
        if (!isCurrentJob(jobId)) return;
        const current = useKeywordSearchStore.getState().searchJob;
        if (!current || current.id !== jobId) return;
        useKeywordSearchStore.setState({
          searchJob: { ...current, progress: item },
        });
      },
      onPartial: (snapshot, snapshotKeywordPayloads) => {
        if (!isCurrentJob(jobId)) return;
        void upsertRecord(
          snapshot,
          { completed: false, cancelled: false },
          snapshotKeywordPayloads
        );
      },
      shouldCancel: () => cancelled || !isCurrentJob(jobId),
    });
    const payload: KeywordSearchResultPayload = {
      query: result.query,
      keywords: result.keywords,
      matchMode: result.matchMode,
      results: result.results,
      stats: result.stats,
    };
    const finalRecordId = await upsertRecord(
      payload,
      { completed: !result.cancelled, cancelled: result.cancelled },
      result.keywordResults
    );
    if (!isCurrentJob(jobId)) return;
    const state = useKeywordSearchStore.getState();
    const viewUnchanged = state.resultViewRevision === viewRevisionAtStart;
    let hasUnviewedResult = true;
    if (viewUnchanged) {
      state.setActiveResult(payload);
      useKeywordSearchStore.setState({
        activeResultId: finalRecordId,
        aiSummary: "",
        scrollTop: 0,
      });
      hasUnviewedResult = useKeywordSearchStore.getState().tab !== "results";
    }
    finishJob({
      completed: !result.cancelled,
      cancelled: result.cancelled,
      result: payload,
      recordId: finalRecordId,
      hasUnviewedResult,
      progress: {
        phase: "done",
        current: result.cancelled
          ? result.stats.scannedBooks
          : result.stats.totalBooks,
        total: result.stats.totalBooks,
        bookName: "",
        matchedBooks: result.stats.matchedBooks,
        totalHits: result.stats.totalHits,
        skippedBooks: result.stats.skippedBooks,
      },
    });
    const savedSuffix = finalRecordId ? "，已自动保存" : "";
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
    if (latestSnapshot && isCurrentJob(jobId)) {
      await upsertRecord(latestSnapshot, {
        completed: false,
        cancelled: true,
      });
    }
    console.error("全书搜索失败:", error);
    finishJob({ cancelled: true });
    toast.error(
      error instanceof Error ? `搜索失败：${error.message}` : "搜索失败"
    );
  } finally {
    if (isCurrentJob(jobId) && cancelCurrentJob) {
      cancelCurrentJob = null;
    }
  }
};
