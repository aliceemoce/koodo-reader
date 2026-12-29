import React, { useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";
import { ConfigService } from "../../assets/lib/kookit-extra-browser.min";
import Book from "../../models/Book";
import DatabaseService from "../../utils/storage/databaseService";
import { useAppStore } from "../../store/useAppStore";
import {
  addNetworkBook,
  BookSourceItem,
  deleteBookSources,
  importBookSources,
  invokeBookSource,
  listBookSources,
  NetworkSearchItem,
  NetworkSearchStat,
  searchNetworkBooks,
  toggleBookSource,
} from "../../utils/networkBook/client";
import "./index.css";

const BookSourceDialog = () => {
  const [isOpen, setIsOpen] = useState(false);
  const [sources, setSources] = useState<BookSourceItem[]>([]);
  const [sourceText, setSourceText] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [importing, setImporting] = useState(false);
  const [importMessage, setImportMessage] = useState("");
  const [keyword, setKeyword] = useState("");
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<NetworkSearchItem[]>([]);
  const [stats, setStats] = useState<NetworkSearchStat[]>([]);
  const [searchError, setSearchError] = useState("");
  const [addingId, setAddingId] = useState("");

  const reloadSources = useCallback(async () => {
    try {
      const list = await listBookSources();
      setSources(list);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "读取书源列表失败"
      );
    }
  }, []);

  useEffect(() => {
    if (isOpen) {
      void reloadSources();
    }
  }, [isOpen, reloadSources]);

  const handleImport = async () => {
    if (importing) return;
    if (!sourceText.trim() && !sourceUrl.trim()) {
      setImportMessage("请粘贴书源 JSON，或填写书源地址");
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
      await reloadSources();
    } catch (error) {
      const message = error instanceof Error ? error.message : "导入书源失败";
      setImportMessage(message);
      toast.error(message);
    } finally {
      setImporting(false);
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
    setSearching(true);
    setSearchError("");
    setResults([]);
    setStats([]);
    try {
      const data = await searchNetworkBooks(key);
      setResults(data.items || []);
      setStats(data.stats || []);
      if (!data.items.length) {
        setSearchError("没有搜索到结果");
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "搜索失败";
      setSearchError(message);
      toast.error(message);
    } finally {
      setSearching(false);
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
  const themeColor = ConfigService.getReaderConfig("themeColor") || "#3b82f6";

  if (!isOpen) {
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

  return (
    <div
      className="book-source-mask"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) setIsOpen(false);
      }}
    >
      <div className="book-source-dialog" onMouseDown={(e) => e.stopPropagation()}>
        <div className="book-source-header">
          <span>网络书源（开源阅读书源）</span>
          <span className="book-source-close" onClick={() => setIsOpen(false)}>
            ×
          </span>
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
            {importMessage ? (
              <div className="book-source-hint">{importMessage}</div>
            ) : (
              <div className="book-source-hint">
                已导入 {sources.length} 个书源，启用{" "}
                {sources.filter((item) => item.enabled).length} 个
              </div>
            )}
          </div>

          <div className="book-source-section">
            <div className="book-source-section-title">书源列表</div>
            <div className="book-source-list">
              {sources.length === 0 ? (
                <div className="book-source-empty">还没有书源</div>
              ) : (
                sources.map((source) => (
                  <div className="book-source-item" key={source.bookSourceUrl}>
                    <input
                      type="checkbox"
                      checked={source.enabled}
                      onChange={() => handleToggle(source)}
                    />
                    <div className="book-source-item-main">
                      <div className="book-source-item-name">
                        {source.bookSourceName}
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
            </div>
            {stats.length > 0 ? (
              <div className="book-source-stats">
                命中 {results.length} 条，搜索 {stats.length} 个书源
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
              <div className="book-source-results">
                {results.map((item) => (
                  <div className="book-source-item" key={item.id}>
                    <div className="book-source-item-main">
                      <div className="book-source-item-name">{item.name}</div>
                      <div className="book-source-item-sub">
                        {item.author || "佚名"} · {item.originName}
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
                ))}
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
};

export default BookSourceDialog;