import React, { useEffect, useRef, useState } from "react";
import DOMPurify from "dompurify";
import "./index.css";
import {
  getNetworkBook,
  invokeBookSource,
  NetworkBookMeta,
  NetworkChapter,
  NetworkChapterContent,
  updateNetworkBook,
} from "../../utils/networkBook/client";

declare var window: any;

function parseBookKey(): string {
  const hash = (window.location && window.location.hash) || "";
  const after = hash.split("/network/")[1] || "";
  const raw = after.split("?")[0].replace(/\/+$/, "");
  try {
    return decodeURIComponent(raw || "");
  } catch {
    return raw || "";
  }
}

function findContentIndex(
  list: NetworkChapter[],
  start: number,
  dir: 1 | -1
): number {
  if (!list.length) return -1;
  let i = start;
  while (i >= 0 && i < list.length) {
    if (!list[i].isVolume) return i;
    i += dir;
  }
  return -1;
}

function resolveInitialIndex(list: NetworkChapter[], rawIndex: number): number {
  if (!list.length) return -1;
  let idx = rawIndex;
  if (!Number.isFinite(idx) || idx < 0 || idx >= list.length) idx = 0;
  if (!list[idx].isVolume) return idx;
  const forward = findContentIndex(list, idx, 1);
  if (forward >= 0) return forward;
  return findContentIndex(list, idx, -1);
}

const NetworkReader = () => {
  const keyRef = useRef<string>(parseBookKey());
  const requestRef = useRef(0);
  const mainRef = useRef<HTMLDivElement | null>(null);

  const [meta, setMeta] = useState<NetworkBookMeta | null>(null);
  const [chapters, setChapters] = useState<NetworkChapter[]>([]);
  const [chapterIndex, setChapterIndex] = useState(0);
  const [content, setContent] = useState("");
  const [displayTitle, setDisplayTitle] = useState("");
  const [fallbackSource, setFallbackSource] = useState("");
  const [loadingMeta, setLoadingMeta] = useState(true);
  const [loadingList, setLoadingList] = useState(false);
  const [loadingContent, setLoadingContent] = useState(false);
  const [error, setError] = useState("");
  const [showCatalog, setShowCatalog] = useState(false);
  const [fontSize, setFontSize] = useState(18);

  useEffect(() => {
    let cancelled = false;
    const init = async () => {
      const key = keyRef.current;
      if (!key) {
        setError("缺少书籍标识");
        setLoadingMeta(false);
        return;
      }
      setLoadingMeta(true);
      try {
        const book = await getNetworkBook(key);
        if (cancelled) return;
        if (!book) {
          setError("网络书不存在（可能已被删除）");
          return;
        }
        setMeta(book);
        let list: NetworkChapter[] = Array.isArray(book.chapters)
          ? book.chapters
          : [];
        if (!list.length) {
          setLoadingList(true);
          try {
            const fetched = await invokeBookSource<NetworkChapter[]>(
              "getChapterList",
              { sourceUrl: book.sourceUrl, book }
            );
            if (cancelled) return;
            const updated = await updateNetworkBook(book.key, {
              chapters: fetched,
              chaptersFetchedAt: Date.now(),
            });
            if (cancelled) return;
            setMeta(updated.meta);
            list = updated.meta.chapters || fetched;
          } catch (listError) {
            if (!cancelled) {
              setError(
                "目录加载失败：\n" +
                  (listError instanceof Error
                    ? listError.message
                    : String(listError))
              );
            }
          } finally {
            if (!cancelled) setLoadingList(false);
          }
        }
        if (cancelled) return;
        setChapters(list);
        const initial = resolveInitialIndex(
          list,
          typeof book.chapterIndex === "number" ? book.chapterIndex : 0
        );
        if (initial < 0) {
          if (!list.length) {
            setError((prev) => prev || "目录为空，无法阅读");
          }
          return;
        }
        setChapterIndex(initial);
      } catch (initError) {
        if (!cancelled) {
          setError(
            initError instanceof Error ? initError.message : String(initError)
          );
        }
      } finally {
        if (!cancelled) setLoadingMeta(false);
      }
    };
    void init();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!meta || !chapters.length) return;
    if (chapterIndex < 0 || chapterIndex >= chapters.length) return;
    const chapter = chapters[chapterIndex];
    if (!chapter || chapter.isVolume) return;
    const token = ++requestRef.current;
    setLoadingContent(true);
    setError("");
    setContent("");
    setDisplayTitle(chapter.title);
    setFallbackSource("");
    invokeBookSource<NetworkChapterContent>("getChapterContent", {
      sourceUrl: meta.sourceUrl,
      book: { ...meta, chapters },
      chapterIndex,
    })
      .then((data) => {
        if (token !== requestRef.current) return;
        setContent(data.content || "");
        setDisplayTitle(data.displayTitle || chapter.title);
        setFallbackSource(data.fallbackSourceName || "");
      })
      .catch((contentError) => {
        if (token !== requestRef.current) return;
        setError(
          "正文加载失败：\n" +
            (contentError instanceof Error
              ? contentError.message
              : String(contentError))
        );
      })
      .finally(() => {
        if (token === requestRef.current) setLoadingContent(false);
      });
  }, [meta?.key, meta?.sourceUrl, chapters, chapterIndex]);

  useEffect(() => {
    const bookName = meta?.name || "";
    document.title = bookName
      ? (displayTitle ? displayTitle + " - " : "") + bookName
      : "网络书";
  }, [meta?.name, displayTitle]);

  useEffect(() => {
    if (!showCatalog) return;
    const timer = setTimeout(() => {
      const el = document.getElementById("nb-catalog-item-" + chapterIndex);
      if (el && el.scrollIntoView) {
        el.scrollIntoView({ block: "center" });
      }
    }, 60);
    return () => clearTimeout(timer);
  }, [showCatalog, chapterIndex]);

  const goToIndex = (index: number) => {
    if (!meta) return;
    const valid = findContentIndex(chapters, index, 1);
    if (valid < 0) return;
    setChapterIndex(valid);
    setShowCatalog(false);
    if (mainRef.current) mainRef.current.scrollTop = 0;
    updateNetworkBook(meta.key, { chapterIndex: valid }).catch((err) => {
      console.warn("[network-reader] save progress failed:", err);
    });
  };

  const handleExit = () => {
    try {
      window.electronAPI?.invoke("exit-reader");
    } catch (err) {
      console.warn("[network-reader] exit-reader failed:", err);
    }
    setTimeout(() => {
      if (window.closed) return;
      if (window.history.length > 1) window.history.back();
      else window.location.hash = "#/manager/home";
    }, 200);
  };

  const prevIndex =
    chapters.length && chapterIndex > 0
      ? findContentIndex(chapters, chapterIndex - 1, -1)
      : -1;
  const nextIndex =
    chapters.length && chapterIndex + 1 < chapters.length
      ? findContentIndex(chapters, chapterIndex + 1, 1)
      : -1;

  return (
    <div className="network-reader-root">
      <div className="network-reader-toolbar">
        <button className="network-reader-btn" onClick={handleExit}>
          返回
        </button>
        <button
          className="network-reader-btn"
          disabled={prevIndex < 0}
          onClick={() => goToIndex(prevIndex)}
        >
          上一章
        </button>
        <button
          className="network-reader-btn"
          onClick={() => setShowCatalog((prev) => !prev)}
        >
          {showCatalog ? "收起目录" : "目录"}
        </button>
        <div className="network-reader-title">
          {displayTitle || (loadingMeta ? "加载中…" : meta?.name || "网络书")}
        </div>
        <div className="network-reader-progress">
          {chapters.length
            ? `第 ${chapterIndex + 1} / ${chapters.length} 章`
            : ""}
        </div>
        <button
          className="network-reader-btn"
          onClick={() => setFontSize((size) => Math.max(14, size - 1))}
        >
          A-
        </button>
        <button
          className="network-reader-btn"
          onClick={() => setFontSize((size) => Math.min(32, size + 1))}
        >
          A+
        </button>
        <button
          className="network-reader-btn"
          disabled={nextIndex < 0}
          onClick={() => goToIndex(nextIndex)}
        >
          下一章
        </button>
      </div>

      <div className="network-reader-main" ref={mainRef}>
        {showCatalog ? (
          <div className="network-reader-catalog">
            <div className="network-reader-catalog-header">
              <span>目录（共 {chapters.length} 章）</span>
              <span
                className="network-reader-btn"
                onClick={() => setShowCatalog(false)}
              >
                关闭
              </span>
            </div>
            <div className="network-reader-catalog-list">
              {chapters.map((chapter, index) => (
                <div
                  key={chapter.url + "-" + index}
                  id={"nb-catalog-item-" + index}
                  className={
                    "network-reader-catalog-item" +
                    (chapter.isVolume ? " volume" : "") +
                    (index === chapterIndex ? " active" : "")
                  }
                  onClick={() => {
                    if (!chapter.isVolume) goToIndex(index);
                  }}
                >
                  {chapter.title}
                </div>
              ))}
            </div>
          </div>
        ) : null}

        <div className="network-reader-content-wrap">
          {loadingMeta || loadingList ? (
            <div className="network-reader-status">
              {loadingMeta ? "正在加载书籍信息…" : "正在拉取章节目录…"}
            </div>
          ) : error ? (
            <div className="network-reader-error">{error}</div>
          ) : loadingContent ? (
            <div className="network-reader-status">正在加载本章正文…</div>
          ) : (
            <>
              <h1 className="network-reader-chapter-title">
                {displayTitle}
              </h1>
              {fallbackSource ? (
                <div className="network-reader-fallback-source">
                  已切换来源：{fallbackSource}
                </div>
              ) : null}
              {content ? (
                <div
                  className="network-reader-content"
                  style={{ fontSize }}
                  dangerouslySetInnerHTML={{
                    __html: DOMPurify.sanitize(content),
                  }}
                />
              ) : (
                <div className="network-reader-status">本章正文为空</div>
              )}
              <div className="network-reader-bottom">
                <button
                  className="network-reader-btn"
                  disabled={prevIndex < 0}
                  onClick={() => goToIndex(prevIndex)}
                >
                  上一章
                </button>
                <button
                  className="network-reader-btn"
                  onClick={() => setShowCatalog(true)}
                >
                  目录
                </button>
                <button
                  className="network-reader-btn"
                  disabled={nextIndex < 0}
                  onClick={() => goToIndex(nextIndex)}
                >
                  下一章
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

export default NetworkReader;