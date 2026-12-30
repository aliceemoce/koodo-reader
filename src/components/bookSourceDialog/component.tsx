import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import toast from "react-hot-toast";
import { ConfigService } from "../../assets/lib/kookit-extra-browser.min";
import Book from "../../models/Book";
import DatabaseService from "../../utils/storage/databaseService";
import { useAppStore } from "../../store/useAppStore";
import {
  addNetworkBook,
  BookSourceItem,
  cancelNetworkSearch,
  deleteBookSources,
  importBookSources,
  invokeBookSource,
  listBookSources,
  NetworkSearchItem,
  NetworkSearchProgress,
  NetworkSearchStat,
  onNetworkSearchProgress,
  searchNetworkBooks,
  toggleAllBookSources,
  toggleBookSource,
} from "../../utils/networkBook/client";
import "./index.css";

const SOURCE_PAGE_SIZE = 200;
const RESULT_PAGE_SIZE = 200;

export interface BookSourceDialogProps {
  variant?: "dialog" | "page";
}

const BookSourceDialog = ({ variant = "dialog" }: BookSourceDialogProps) => {
  const [isOpen, setIsOpen] = useState(false);
  const isDialog = variant === "dialog";
  const isActive = isDialog ? isOpen : true;
  const [sources, setSources] = useState<BookSourceItem[]>([]);
  const [sourceText, setSourceText] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [importing, setImporting] = useState(false);
  const [importMessage, setImportMessage] = useState("");
  const [sourceFilter, setSourceFilter] = useState("");
  const [sourceLimit, setSourceLimit] = useState(SOURCE_PAGE_SIZE);
  const [togglingAll, setTogglingAll] = useState(false);
  const [pickedFileName, setPickedFileName] = useState("");
  const [keyword, setKeyword] = useState("");
  const [searching, setSearching] = useState(false);
  const [progress, setProgress] = useState<NetworkSearchProgress | null>(null);
  const [results, setResults] = useState<NetworkSearchItem[]>([]);
  const [resultLimit, setResultLimit] = useState(RESULT_PAGE_SIZE);
  const [stats, setStats] = useState<NetworkSearchStat[]>([]);
  const [searchError, setSearchError] = useState("");
  const [addingId, setAddingId] = useState("");
  const searchIdRef = useRef("");
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const reloadSources = useCallback(async () => {
    try {
      const list = await listBookSources();
      setSources(list);
      setSourceLimit(SOURCE_PAGE_SIZE);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "读取书源列表失败"
      );
    }
  }, []);

  useEffect(() => {
    if (isActive) {
      void reloadSources();
    }
  }, [isActive, reloadSources]);

  useEffect(() => {
    const unsubscribe = onNetworkSearchProgress((item) => {
      if (item.searchId === searchIdRef.current) setProgress(item);
    });
    return () => {
      unsubscribe();
    };
  }, []);

  const closeDialog = () => {
    if (searching && searchIdRef.current) {
      void cancelNetworkSearch(searchIdRef.current).catch(() => {});
    }
    setIsOpen(false);
  };

  const handleImport = async () => {
    if (importing) return;
    if (!sourceText.trim() && !sourceUrl.trim()) {
      setImportMessage("请粘贴书源 JSON，或选择书源文件 / 填写书源地址");
      return;
    }
    setImporting(true);
    setImportMessage("");
    try {
      const result = await importBookSources({
        text: sourceText.trim() || undefined,
        url: sourceUrl.trim() || undefined,
      });
      if (result.error && !result.total) {
        setImportMessage(result.error);
        return;
      }
      const message = `导入完成：新增 ${result.imported} 个，更新 ${result.updated} 个，失败 ${result.invalid} 个`;
      setImportMessage(message);
      toast.success(message);
      setSourceText("");
      setSourceUrl("");
      setPickedFileName("");
      await reloadSources();
    } catch (error) {
      const message = error instanceof Error ? error.message : "导入书源失败";
      setImportMessage(message);
      toast.error(message);
    } finally {
      setImporting(false);
    }
  };

  const handleFilePicked = async (
    event: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = event.target.files?.[0];
    if (!file || importing) return;
    setPickedFileName(file.name);
    setImporting(true);
    setImportMessage(`正在读取 ${file.name}…`);
    setSourceText("");
    try {
      const text = await file.text();
      setImportMessage(`正在写入 ${file.name}（${text.length} 字符）…`);
      const result = await importBookSources({ text });
      if (result.error && !result.total) {
        setImportMessage(result.error);
        return;
      }
      const message = `导入完成：新增 ${result.imported} 个，更新 ${result.updated} 个，失败 ${result.invalid} 个`;
      setImportMessage(message);
      toast.success(message);
      setSourceUrl("");
      await reloadSources();
    } catch (error) {
      const message = error instanceof Error ? error.message : "导入书源文件失败";
      setImportMessage(message);
      toast.error(message);
    } finally {
      setImporting(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleToggleAll = async (enabled: boolean) => {
    if (togglingAll || importing) return;
    setTogglingAll(true);
    try {
      const result = await toggleAllBookSources(enabled);
      await reloadSources();
      toast.success(
        `${enabled ? "已启用" : "已停用"} ${result.changed} 个书源`
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "批量操作失败");
    } finally {
      setTogglingAll(false);
    }
  };

  const handleToggle = async (source: BookSourceItem) => {
    try {
      await toggleBookSource(source.bookSourceUrl, !source.enabled);
      setSources((prev) =>
        prev.map((item) =>
          item.bookSourceUrl === source.bookSourceUrl
            ? { ...item, enabled: !item.enabled }
            : item
        )
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "操作失败");
    }
  };

  const handleDelete = async (source: BookSourceItem) => {
    try {
      await deleteBookSources([source.bookSourceUrl]);
      setSources((prev) =>
        prev.filter((item) => item.bookSourceUrl !== source.bookSourceUrl)
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "删除失败");
    }
  };

  const handleSearch = async () => {
    const key = keyword.trim();
    if (!key) {
      toast.error("请输入搜索关键词");
      return;
    }
    if (searching) return;
    const searchId =
      "s_" + Date.now() + "_" + Math.random().toString(36).slice(2);
    searchIdRef.current = searchId;
    setSearching(true);
    setSearchError("");
    setResults([]);
    setStats([]);
    setResultLimit(RESULT_PAGE_SIZE);
    setProgress({
      searchId,
      completed: 0,
      total: 0,
      foundCount: 0,
      failedCount: 0,
    });
    try {
      const data = await searchNetworkBooks(key, undefined, searchId);
      if (searchIdRef.current !== searchId) return;
      setResults(data.items || []);
      setStats(data.stats || []);
      if (data.cancelled) {
        setSearchError(
          data.items.length
            ? "已停止搜索，显示已返回的结果"
            : "已停止搜索"
        );
      } else if (!data.items.length) {
        setSearchError("没有搜索到结果");
      }
    } catch (error) {
      if (searchIdRef.current !== searchId) return;
      const message = error instanceof Error ? error.message : "搜索失败";
      setSearchError(message);
      toast.error(message);
    } finally {
      if (searchIdRef.current === searchId) {
        setSearching(false);
        setProgress(null);
      }
    }
  };

  const handleStopSearch = async () => {
    const searchId = searchIdRef.current;
    if (!searchId || !searching) return;
    try {
      await cancelNetworkSearch(searchId);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "停止搜索失败");
    }
  };

  const handleAddToShelf = async (item: NetworkSearchItem) => {
    if (addingId) return;
    setAddingId(item.id);
    try {
      let detail: any = null;
      try {
        detail = await invokeBookSource("getBookInfo", {
          sourceUrl: item.origin,
          bookUrl: item.bookUrl,
          name: item.name,
          author: item.author || "",
          seed: {
            kind: item.kind,
            wordCount: item.wordCount,
            intro: item.intro,
            lastChapter: item.lastChapter,
            coverUrl: item.coverUrl,
            variable: item.variable,
            infoHtml: item.infoHtml,
            infoUrl: item.infoUrl,
            tocUrl: item.tocUrl,
          },
        });
      } catch (error) {
        // 详情页解析失败时仍允许用搜索列表数据加入书架
        console.warn("[book-source] getBookInfo failed:", error);
      }
      const { meta } = await addNetworkBook({
        sourceUrl: item.origin,
        sourceName: item.originName,
        bookUrl: item.bookUrl,
        tocUrl: detail?.tocUrl || item.tocUrl || item.bookUrl,
        name: detail?.name || item.name,
        author: detail?.author || item.author || "",
        intro: detail?.intro || item.intro || "",
        kind: detail?.kind || item.kind || "",
        wordCount: detail?.wordCount || item.wordCount,
        lastChapter: detail?.lastChapter || item.lastChapter,
        coverUrl: detail?.coverUrl || item.coverUrl,
        coverSourceUrl: detail?.coverSourceUrl || item.coverSourceUrl,
        variable: detail?.variable || item.variable,
        infoHtml: detail?.infoHtml || item.infoHtml,
        infoUrl: detail?.infoUrl || item.infoUrl,
        tocHtml: detail?.tocHtml,
      });
      const book = new Book(
        meta.key,
        meta.name,
        meta.author || "",
        meta.intro || "",
        "",
        "",
        "NETWORK",
        "",
        0,
        0,
        "",
        ""
      );
      await DatabaseService.saveRecord(book, "books");
      useAppStore.getState().handleFetchBooks();
      toast.success("已加入书架：" + meta.name);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "加入书架失败"
      );
    } finally {
      setAddingId("");
    }
  };

  const failedStats = stats.filter((item) => item.failed);
  const enabledCount = useMemo(
    () => sources.reduce((count, item) => count + (item.enabled ? 1 : 0), 0),
    [sources]
  );
  const filteredSources = useMemo(() => {
    const query = sourceFilter.trim().toLowerCase();
    if (!query) return sources;
    return sources.filter(
      (item) =>
        item.bookSourceName.toLowerCase().includes(query) ||
        item.bookSourceUrl.toLowerCase().includes(query) ||
        (item.bookSourceGroup || "").toLowerCase().includes(query)
    );
  }, [sources, sourceFilter]);
  const visibleSources = filteredSources.slice(0, sourceLimit);
  const visibleResults = results.slice(0, resultLimit);
  const themeColor = ConfigService.getReaderConfig("themeColor") || "#3b82f6";

  if (isDialog && !isOpen) {
    return (
      <div
        className="book-source-entry"
        style={{ backgroundColor: themeColor, color: "#fff" }}
        onClick={() => setIsOpen(true)}
        data-tooltip-id="my-tooltip"
        data-tooltip-content="开源阅读书源：导入、搜索、加入书架"
      >
        网络书源
      </div>
    );
  }

  const content = (
      <div
        className={
          isDialog
            ? "book-source-dialog"
            : "book-source-dialog book-source-page"
        }
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="book-source-header">
          <span>网络书源（开源阅读书源）</span>
          {isDialog ? (
            <span className="book-source-close" onClick={closeDialog}>
              ×
            </span>
          ) : null}
        </div>
        <div className="book-source-body">
          <div className="book-source-section">
            <div className="book-source-section-title">导入书源</div>
            <textarea
              className="book-source-textarea"
              placeholder="粘贴开源阅读书源 JSON（单个或多个书源组成的数组）"
              value={sourceText}
              onChange={(e) => setSourceText(e.target.value)}
            />
            <div className="book-source-row" style={{ marginTop: 8 }}>
              <input
                className="book-source-input"
                placeholder="或填写书源 JSON 的下载地址（https://...）"
                value={sourceUrl}
                onChange={(e) => setSourceUrl(e.target.value)}
              />
              <button
                className="book-source-btn"
                disabled={importing}
                onClick={handleImport}
              >
                {importing ? "导入中…" : "导入书源"}
              </button>
            </div>
            <div className="book-source-row" style={{ marginTop: 8 }}>
              <button
                className="book-source-btn"
                disabled={importing}
                onClick={() => fileInputRef.current?.click()}
              >
                {importing ? "导入中…" : "从文件导入书源"}
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,.txt,application/json,text/plain"
                style={{ display: "none" }}
                onChange={(event) => void handleFilePicked(event)}
              />
              <span className="book-source-hint" style={{ marginTop: 0 }}>
                {pickedFileName || "支持开源阅读导出的 bookSource.json（9000 个书源）"}
              </span>
            </div>
            {importMessage ? (
              <div className="book-source-hint">{importMessage}</div>
            ) : (
              <div className="book-source-hint">
                已导入 {sources.length} 个书源，启用 {enabledCount} 个
              </div>
            )}
          </div>

          <div className="book-source-section">
            <div
              className="book-source-section-title"
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <span>书源列表</span>
              <span style={{ display: "flex", gap: 6 }}>
                <button
                  className="book-source-btn small"
                  disabled={togglingAll || importing || !sources.length}
                  onClick={() => void handleToggleAll(true)}
                >
                  全部启用
                </button>
                <button
                  className="book-source-btn small"
                  disabled={togglingAll || importing || !sources.length}
                  onClick={() => void handleToggleAll(false)}
                >
                  全部停用
                </button>
              </span>
            </div>
            <div className="book-source-row" style={{ marginBottom: 8 }}>
              <input
                className="book-source-input"
                placeholder="筛选书源名称 / 地址 / 分组"
                value={sourceFilter}
                onChange={(e) => {
                  setSourceFilter(e.target.value);
                  setSourceLimit(SOURCE_PAGE_SIZE);
                }}
              />
            </div>
            <div className="book-source-hint" style={{ marginBottom: 6 }}>
              共 {sources.length} 个，当前匹配 {filteredSources.length} 个，显示{" "}
              {visibleSources.length} 个
            </div>
            <div className="book-source-list">
              {sources.length === 0 ? (
                <div className="book-source-empty">还没有书源</div>
              ) : visibleSources.length === 0 ? (
                <div className="book-source-empty">没有匹配的书源</div>
              ) : (
                visibleSources.map((source) => (
                  <div className="book-source-item" key={source.bookSourceUrl}>
                    <input
                      type="checkbox"
                      checked={source.enabled}
                      onChange={() => handleToggle(source)}
                    />
                    <div className="book-source-item-main">
                      <div className="book-source-item-name">
                        {source.bookSourceName}
                        {source.bookSourceType && source.bookSourceType !== 0 ? (
                          <span
                            style={{
                              color: "#b45309",
                              fontWeight: 400,
                              marginLeft: 8,
                              fontSize: 12,
                            }}
                          >
                            类型 {source.bookSourceType}
                          </span>
                        ) : null}
                        {source.bookSourceGroup ? (
                          <span
                            style={{
                              color: "#6b7280",
                              fontWeight: 400,
                              marginLeft: 8,
                              fontSize: 12,
                            }}
                          >
                            {source.bookSourceGroup}
                          </span>
                        ) : null}
                      </div>
                      <div className="book-source-item-sub">
                        {source.bookSourceUrl}
                        {source.hasSearchUrl ? "" : "（无搜索规则）"}
                      </div>
                    </div>
                    <button
                      className="book-source-btn danger small"
                      onClick={() => handleDelete(source)}
                    >
                      删除
                    </button>
                  </div>
                ))
              )}
            </div>
            {visibleSources.length < filteredSources.length ? (
              <button
                className="book-source-btn small"
                style={{ marginTop: 8 }}
                onClick={() => setSourceLimit((limit) => limit + SOURCE_PAGE_SIZE)}
              >
                显示更多书源（剩余 {filteredSources.length - visibleSources.length} 个）
              </button>
            ) : null}
          </div>

          <div className="book-source-section" style={{ marginBottom: 0 }}>
            <div className="book-source-section-title">搜索并加入书架</div>
            <div className="book-source-row">
              <input
                className="book-source-input"
                placeholder="输入书名或作者"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleSearch();
                }}
              />
              <button
                className="book-source-btn"
                disabled={searching}
                onClick={handleSearch}
              >
                {searching ? "搜索中…" : "搜索全部书源"}
              </button>
              {searching ? (
                <button
                  className="book-source-btn danger"
                  onClick={() => void handleStopSearch()}
                >
                  停止
                </button>
              ) : null}
            </div>
            {searching && progress ? (
              <div className="book-source-stats">
                搜索进度：{progress.completed} /{" "}
                {progress.total ? progress.total : "…"} 个书源，已返回{" "}
                {progress.foundCount} 条（失败 {progress.failedCount} 个）
              </div>
            ) : null}
            {stats.length > 0 ? (
              <div className="book-source-stats">
                命中 {results.length} 条（同名同作者已合并），完成 {stats.length}{" "}
                个书源
                {failedStats.length
                  ? `，其中 ${failedStats.length} 个失败：` +
                    failedStats
                      .slice(0, 5)
                      .map(
                        (item) => `${item.name}（${item.error || "失败"}）`
                      )
                      .join("；")
                  : ""}
              </div>
            ) : null}
            {searchError ? (
              <div className="book-source-error">{searchError}</div>
            ) : null}
            {results.length > 0 ? (
              <>
                <div className="book-source-results">
                  {visibleResults.map((item) => {
                    const sourceLabel =
                      item.originCount && item.originCount > 1
                        ? `${item.originName} 等 ${item.originCount} 个源`
                        : item.originName;
                    return (
                      <div
                        className="book-source-item"
                        key={item.origin + "|" + item.bookUrl}
                      >
                        <div className="book-source-item-main">
                          <div className="book-source-item-name">
                            {item.name}
                          </div>
                          <div className="book-source-item-sub">
                            {item.author || "佚名"} · {sourceLabel}
                            {item.lastChapter
                              ? " · " + item.lastChapter
                              : ""}
                          </div>
                        </div>
                        <button
                          className="book-source-btn small"
                          disabled={addingId === item.id}
                          onClick={() => handleAddToShelf(item)}
                        >
                          {addingId === item.id ? "处理中…" : "加入书架"}
                        </button>
                      </div>
                    );
                  })}
                </div>
                {visibleResults.length < results.length ? (
                  <button
                    className="book-source-btn small"
                    style={{ marginTop: 8 }}
                    onClick={() => setResultLimit((limit) => limit + RESULT_PAGE_SIZE)}
                  >
                    显示更多结果（剩余 {results.length - visibleResults.length} 条）
                  </button>
                ) : null}
              </>
            ) : null}
          </div>
        </div>
      </div>
  );
  if (!isDialog) {
    return content;
  }
  return (
    <div
      className="book-source-mask"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) closeDialog();
      }}
    >
      {content}
    </div>
  );
};

export default BookSourceDialog;