import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import toast from "react-hot-toast";
import {
  ConfigService,
  CollectionUtil,
} from "../../assets/lib/kookit-extra-browser.min";
import { useAppStore } from "../../store/useAppStore";
import { scanDuplicateBooks, DedupScanProgress } from "../../utils/bookDedup/scan";
import { buildDuplicateGroups, DuplicateGroup } from "../../utils/bookDedup/dedupe";
import "./index.css";

const collectionUtil = new CollectionUtil(ConfigService);

const INITIAL_VISIBLE_GROUPS = 20;
const GROUP_CHUNK_SIZE = 20;

let scanInFlight = false;

const formatSize = (size: number): string => {
  if (!size || size <= 0) return "0 B";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(2)} MB`;
};

const formatChars = (chars: number): string => {
  if (!chars || chars <= 0) return "0 字";
  if (chars < 10000) return `${chars} 字`;
  return `${(chars / 10000).toFixed(1)} 万字`;
};

const pickTopKeepKey = (group: DuplicateGroup): string => {
  let bestKey = "";
  let best: any = null;
  group.members.forEach((member) => {
    if (member.role !== "keep") return;
    const book = member.book;
    if (
      !best ||
      book.chapterCount > best.chapterCount ||
      (book.chapterCount === best.chapterCount &&
        book.totalChars > best.totalChars) ||
      (book.chapterCount === best.chapterCount &&
        book.totalChars === best.totalChars &&
        book.size > best.size)
    ) {
      best = book;
      bestKey = book.key;
    }
  });
  return bestKey;
};

const DuplicateBookCleaner = () => {
  const handleFetchBooks = useAppStore((s) => s.handleFetchBooks);
  const [scanning, setScanning] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [progress, setProgress] = useState<DedupScanProgress | null>(null);
  const [groups, setGroups] = useState<DuplicateGroup[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [partial, setPartial] = useState(false);
  const [visibleGroups, setVisibleGroups] = useState(INITIAL_VISIBLE_GROUPS);
  const cancelRef = useRef(false);
  const mountedRef = useRef(true);
  const startedRef = useRef(false);
  const lastProgressAtRef = useRef(0);

  const runScan = useCallback(async () => {
    if (scanInFlight) return;
    scanInFlight = true;
    cancelRef.current = false;
    setScanning(true);
    setPartial(false);
    setProgress(null);
    setVisibleGroups(INITIAL_VISIBLE_GROUPS);
    try {
      const result = await scanDuplicateBooks({
        shouldCancel: () => cancelRef.current,
        onProgress: (item) => {
          const now = Date.now();
          if (now - lastProgressAtRef.current < 120 && item.current < item.total) {
            return;
          }
          lastProgressAtRef.current = now;
          if (mountedRef.current) setProgress(item);
        },
      });
      if (!mountedRef.current) return;
      const nextGroups = buildDuplicateGroups(result.info);
      setGroups(nextGroups);
      setPartial(result.cancelled);
      const defaults = new Set<string>();
      nextGroups.forEach((group) => {
        group.members.forEach((member) => {
          if (member.role === "remove") defaults.add(member.book.key);
        });
      });
      setSelected(defaults);
      if (result.cancelled) {
        toast("已停止扫描，仅显示已检查的部分结果");
      }
    } catch (error: any) {
      console.error("扫描重复书失败:", error);
      if (mountedRef.current) {
        toast.error("扫描失败：" + String(error?.message || error || ""));
      }
    } finally {
      scanInFlight = false;
      if (mountedRef.current) setScanning(false);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    let disposed = false;
    const start = async () => {
      // 上一次扫描（如离开页面时被取消）还在收尾时，等它结束再开始
      while (scanInFlight) {
        await new Promise((resolve) => setTimeout(resolve, 200));
        if (disposed) return;
      }
      if (disposed || !mountedRef.current) return;
      if (!startedRef.current) {
        startedRef.current = true;
        runScan();
      }
    };
    start();
    return () => {
      disposed = true;
      mountedRef.current = false;
      // 离开页面时停止扫描；指纹已逐本缓存，再次进入会从断点继续
      cancelRef.current = true;
    };
  }, [runScan]);

  const allRemovableKeys = useMemo(() => {
    const keys: string[] = [];
    (groups || []).forEach((group) => {
      group.members.forEach((member) => {
        if (member.role === "remove") keys.push(member.book.key);
      });
    });
    return keys;
  }, [groups]);

  const toggleSelect = (key: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleCancelScan = () => {
    cancelRef.current = true;
  };

  const handleClean = async () => {
    if (cleaning || scanning) return;
    const keys = Array.from(selected);
    if (!keys.length) return;
    setCleaning(true);
    const toastId = "dup-book-clean";
    toast.loading(`正在把 ${keys.length} 本书移到回收站…`, { id: toastId });
    let cleaned = 0;
    try {
      for (const key of keys) {
        try {
          ConfigService.setListConfig(key, "deletedBooks");
          ConfigService.deleteListConfig(key, "favoriteBooks");
          collectionUtil.removeBooksFromAllCollections([key]);
          cleaned += 1;
        } catch (error) {
          console.error("清理重复书失败:", key, error);
        }
      }
      await handleFetchBooks();
      toast.success(
        `已清理 ${cleaned} 本重复书，可在「我的回收」恢复或彻底删除`,
        { id: toastId }
      );
      const cleanedSet = new Set(keys);
      setGroups((prev) => {
        if (!prev) return prev;
        return prev
          .map((group) => {
            const members = group.members.filter(
              (member) =>
                !(member.role === "remove" && cleanedSet.has(member.book.key))
            );
            return {
              ...group,
              members,
              removableCount: members.filter(
                (member) => member.role === "remove"
              ).length,
            };
          })
          .filter((group) => group.removableCount > 0);
      });
      setSelected(new Set());
    } catch (error: any) {
      toast.error("清理失败：" + String(error?.message || error || ""), {
        id: toastId,
      });
    } finally {
      setCleaning(false);
    }
  };

  const percent =
    progress && progress.total > 0
      ? Math.min(100, Math.round((progress.current / progress.total) * 100))
      : 0;
  const totalRemovable = allRemovableKeys.length;
  const visibleGroupList = (groups || []).slice(0, visibleGroups);
  const hasMoreGroups = (groups || []).length > visibleGroupList.length;

  return (
    <div className="dup-book-panel" role="region" aria-label="重复书整理">
      <div className="dup-book-header">
        <div>
          <div className="dup-book-title">重复书整理</div>
          <div className="dup-book-subtitle">
            按章节与正文判断：所有章节都一样，或一本的章节更多且正文完整覆盖其他本时，只保留最全的一本
          </div>
        </div>
        <div className="dup-book-header-actions">
          {scanning ? (
            <button
              type="button"
              className="dup-book-btn danger"
              onClick={handleCancelScan}
            >
              停止扫描
            </button>
          ) : (
            <button
              type="button"
              className="dup-book-btn ghost"
              onClick={runScan}
              disabled={cleaning}
            >
              重新扫描
            </button>
          )}
        </div>
      </div>

      <div className="dup-book-body">
        {(scanning || progress) && (
          <div className="dup-book-progress">
            <div className="dup-book-progress-head">
              <span>
                {scanning
                  ? "正在检查同名书籍的章节…"
                  : partial
                    ? "扫描已停止（部分结果）"
                    : "扫描完成"}
              </span>
              <span>
                {progress ? `${progress.current} / ${progress.total}` : ""}
              </span>
            </div>
            <div className="dup-book-progress-track">
              <div
                className="dup-book-progress-bar"
                style={{ width: `${percent}%` }}
              />
            </div>
            {progress && scanning ? (
              <div className="dup-book-progress-note">
                当前：{progress.bookName}　缓存命中 {progress.fromCache} 　
                跳过/失败 {progress.failed}
              </div>
            ) : null}
          </div>
        )}

        {groups ? (
          <div className="dup-book-summary">
            <span className="dup-book-chip">重复组 {groups.length}</span>
            <span className="dup-book-chip accent">可清理 {totalRemovable} 本</span>
            <span className="dup-book-chip">已勾选 {selected.size} 本</span>
            <span className="dup-book-spacer" />
            <button
              type="button"
              className="dup-book-btn small ghost"
              onClick={() => setSelected(new Set(allRemovableKeys))}
              disabled={!totalRemovable || scanning || cleaning}
            >
              全选
            </button>
            <button
              type="button"
              className="dup-book-btn small ghost"
              onClick={() => setSelected(new Set())}
              disabled={!selected.size || scanning || cleaning}
            >
              全不选
            </button>
          </div>
        ) : null}

        {!scanning && groups && groups.length === 0 ? (
          <div className="dup-book-empty">
            <div className="dup-book-empty-title">没有发现可明确判定为重复的书</div>
            <div className="dup-book-empty-desc">
              只比较同名书籍：章节全部相同，或一本书的章节更多且正文覆盖其他本时，才会列为重复。
            </div>
          </div>
        ) : null}

        {visibleGroupList.map((group) => {
          const topKeepKey = pickTopKeepKey(group);
          return (
          <div className="dup-book-group" key={group.id}>
            <div className="dup-book-group-head">
              <div className="dup-book-group-name" title={group.name}>
                {group.name}
              </div>
              <div className="dup-book-group-meta">
                {group.members.length} 本 · 保留 {group.keepKeys.length} 本 · 清理{" "}
                {group.removableCount} 本
              </div>
            </div>
            {group.members.map((member) => (
              <label
                key={member.book.key}
                className={`dup-book-row ${member.role}`}
              >
                <div className="dup-book-row-check">
                  {member.role === "keep" ? (
                    <span className="dup-book-badge keep">保留</span>
                  ) : (
                    <input
                      type="checkbox"
                      checked={selected.has(member.book.key)}
                      onChange={() => toggleSelect(member.book.key)}
                      disabled={cleaning}
                    />
                  )}
                </div>
                <div className="dup-book-row-main">
                  <div className="dup-book-row-title">
                    {member.role === "keep"
                      ? member.book.key === topKeepKey
                        ? "最全版本"
                        : "保留（与其他保留版本内容不同）"
                      : member.relation === "identical"
                        ? "与保留本完全相同"
                        : `被保留本覆盖（少 ${member.missingChapters || 0} 章）`}
                  </div>
                  <div className="dup-book-row-meta">
                    {member.book.format} · {formatSize(member.book.size)} ·{" "}
                    {member.book.chapterCount} 章 ·{" "}
                    {formatChars(member.book.totalChars)}
                    {member.book.hasReading ? " · 有阅读记录" : ""}
                  </div>
                </div>
                <div className="dup-book-row-key" title="书籍 ID">
                  {member.book.key}
                </div>
              </label>
            ))}
          </div>
          );
        })}

        {hasMoreGroups ? (
          <div className="dup-book-load-more">
            <button
              type="button"
              className="dup-book-btn small ghost"
              onClick={() =>
                setVisibleGroups((prev) => prev + GROUP_CHUNK_SIZE)
              }
            >
              显示更多重复组（还有 {groups!.length - visibleGroupList.length} 组）
            </button>
          </div>
        ) : null}
      </div>

      <div className="dup-book-footer">
        <div className="dup-book-footer-note">
          清理会把勾选的书移到「我的回收」，可在那里恢复或彻底删除；每本都会保留最全的版本
        </div>
        <button
          type="button"
          className="dup-book-btn primary"
          disabled={!selected.size || cleaning || scanning}
          onClick={handleClean}
        >
          {cleaning ? "正在清理…" : `清理已勾选的 ${selected.size} 本`}
        </button>
      </div>
    </div>
  );
};

export default DuplicateBookCleaner;
