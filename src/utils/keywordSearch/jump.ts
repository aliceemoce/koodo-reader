import {
  ConfigService,
  HighlightUtil,
} from "../../assets/lib/kookit-extra-browser.min";
import { isReadingRawPDF } from "../common";
import type { KeywordJumpTarget } from "./types";

const normalizeForCompare = (text: string): string =>
  (text || "")
    .replace(/^…+|…+$/g, "")
    .replace(/\s+/g, "")
    .toLocaleLowerCase();

const collectBigrams = (text: string): Map<string, number> => {
  const map = new Map<string, number>();
  for (let i = 0; i < text.length - 1; i += 1) {
    const key = text.slice(i, i + 2);
    map.set(key, (map.get(key) || 0) + 1);
  }
  return map;
};

const countSharedBigrams = (a: string, b: string): number => {
  if (a.length < 2 || b.length < 2) return 0;
  const aMap = collectBigrams(a);
  const bMap = collectBigrams(b);
  let shared = 0;
  aMap.forEach((count, key) => {
    shared += Math.min(count, bMap.get(key) || 0);
  });
  return shared;
};

interface ParsedSearchResult {
  item: any;
  location: any;
}

interface DomJumpCandidate {
  el: HTMLElement;
  doc: Document;
  iframe: HTMLIFrameElement;
  score: number;
  exact: boolean;
}

const BLOCK_TAG_PATTERN =
  /^(P|DIV|LI|BLOCKQUOTE|H[1-6]|SECTION|ARTICLE|UL|OL|TABLE|TR|TD)$/;

// Only used when the reader's own doSearch() cannot produce a result.
const findBestBlockElementInDocument = (
  doc: Document,
  keyword: string,
  snippetText?: string
): { el: HTMLElement; score: number; exact: boolean } | null => {
  const keywordLower = (keyword || "").toLocaleLowerCase();
  const targetNorm = normalizeForCompare(snippetText || "");
  if (!doc?.body) return null;
  const elements = Array.from(
    doc.querySelectorAll("p,li,blockquote,h1,h2,h3,h4,h5,h6,pre,div")
  ) as HTMLElement[];
  let best: { el: HTMLElement; score: number; exact: boolean } | null =
    null;
  elements.forEach((el) => {
    const text = (el.textContent || "").trim();
    if (!text) return;
    const maxLen = Math.max(4000, (snippetText || "").length * 4);
    if (text.length > maxLen) return;
    if (
      Array.from(el.children).some((child) =>
        BLOCK_TAG_PATTERN.test(child.tagName)
      )
    ) {
      return;
    }
    const lower = text.toLocaleLowerCase();
    if (keywordLower && !lower.includes(keywordLower)) {
      return;
    }
    let score = 0;
    let exact = false;
    if (targetNorm) {
      const norm = normalizeForCompare(text);
      if (
        norm.includes(targetNorm) ||
        (targetNorm.includes(norm) &&
          norm.length >= Math.min(20, targetNorm.length * 0.6))
      ) {
        score += 1_000_000 + Math.min(norm.length, targetNorm.length);
        exact = true;
      } else {
        score += countSharedBigrams(norm, targetNorm) * 8;
      }
    } else {
      score += 1;
      exact = true;
    }
    if (
      score > 0 &&
      (!best ||
        (exact && !best.exact) ||
        (exact === best.exact && score > best.score))
    ) {
      best = { el, score, exact };
    }
  });
  return best;
};

const collectDomJumpCandidates = (
  keyword: string,
  snippetText?: string
): DomJumpCandidate[] => {
  const frames = Array.from(document.querySelectorAll("iframe"));
  const candidates: DomJumpCandidate[] = [];
  frames.forEach((frame) => {
    const iframe = frame as HTMLIFrameElement;
    let doc: Document | null = null;
    try {
      doc = iframe.contentDocument;
    } catch (error) {
      return;
    }
    if (!doc?.body) return;
    const best = findBestBlockElementInDocument(doc, keyword, snippetText);
    if (best) {
      candidates.push({
        el: best.el,
        doc,
        iframe,
        score: best.score,
        exact: best.exact,
      });
    }
  });
  candidates.sort((a, b) => b.score - a.score);
  return candidates;
};

const clearJumpHighlights = () => {
  const frames = Array.from(document.querySelectorAll("iframe"));
  frames.forEach((frame) => {
    try {
      const doc = (frame as HTMLIFrameElement).contentDocument;
      if (!doc) return;
      doc
        .querySelectorAll('span[data-keyword-jump="1"]')
        .forEach((span) => {
          const parent = span.parentNode;
          if (!parent) return;
          while (span.firstChild) {
            parent.insertBefore(span.firstChild, span);
          }
          parent.removeChild(span);
          (parent as HTMLElement).normalize?.();
        });
    } catch (error) {
      // ignore cross-frame cleanup failures
    }
  });
};

const highlightJumpTarget = (
  candidate: DomJumpCandidate,
  keyword: string,
  styleText: string
) => {
  const keywordLower = (keyword || "").toLocaleLowerCase();
  if (!keywordLower) return;
  clearJumpHighlights();
  const { el, doc } = candidate;
  const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  while (walker.nextNode()) {
    textNodes.push(walker.currentNode as Text);
  }
  textNodes.forEach((node) => {
    const text = node.nodeValue || "";
    const lower = text.toLocaleLowerCase();
    let index = lower.indexOf(keywordLower);
    if (index === -1) return;
    const fragment = doc.createDocumentFragment();
    let position = 0;
    while (index !== -1) {
      if (index > position) {
        fragment.appendChild(doc.createTextNode(text.slice(position, index)));
      }
      const span = doc.createElement("span");
      span.className =
        "kookit-highlight-text keyword-search-jump-highlight";
      span.setAttribute("data-keyword-jump", "1");
      if (styleText) {
        span.setAttribute("style", styleText);
      }
      span.textContent = text.slice(index, index + keyword.length);
      fragment.appendChild(span);
      position = index + keyword.length;
      index = lower.indexOf(keywordLower, position);
    }
    if (position < text.length) {
      fragment.appendChild(doc.createTextNode(text.slice(position)));
    }
    node.parentNode?.replaceChild(fragment, node);
  });
};

const scrollDomTargetIntoView = (candidate: DomJumpCandidate) => {
  const { el, doc, iframe } = candidate;
  const scroller = (() => {
    let parent = iframe.parentElement;
    while (parent) {
      const style = parent.ownerDocument.defaultView?.getComputedStyle(parent);
      if (
        parent.scrollHeight > parent.clientHeight + 4 &&
        (parent.classList.contains("html-viewer-page") ||
          style?.overflowY === "auto" ||
          style?.overflowY === "scroll")
      ) {
        return parent;
      }
      parent = parent.parentElement;
    }
    return null;
  })();
  const rect = el.getBoundingClientRect();
  if (scroller) {
    const scrollerRect = scroller.getBoundingClientRect();
    const iframeRect = iframe.getBoundingClientRect();
    const targetTop =
      scroller.scrollTop + (iframeRect.top - scrollerRect.top) + rect.top;
    scroller.scrollTop = Math.max(
      0,
      targetTop - scroller.clientHeight * 0.3
    );
    return;
  }
  const win = doc.defaultView;
  if (win) {
    const targetTop = win.scrollY + rect.top;
    win.scrollTo({
      top: Math.max(0, targetTop - win.innerHeight * 0.3),
      behavior: "auto",
    });
  }
  try {
    el.scrollIntoView({ block: "center" });
  } catch (error) {
    // ignore
  }
};

const parseCfi = (item: any): any => {
  try {
    if (typeof item?.cfi === "string") {
      return JSON.parse(item.cfi) || {};
    }
    if (item?.cfi && typeof item.cfi === "object") {
      return item.cfi;
    }
  } catch (error) {
    // 忽略单条异常 cfi，继续匹配其它结果
  }
  return {};
};

export const pickBestSearchResult = (
  searchResults: any[],
  target: { chapter?: string; snippetText?: string }
): ParsedSearchResult | null => {
  if (!Array.isArray(searchResults) || searchResults.length === 0) {
    return null;
  }
  const targetChapter = (target.chapter || "").trim().toLocaleLowerCase();
  const targetText = normalizeForCompare(target.snippetText || "");
  let best: ParsedSearchResult | null = null;
  let bestScore = -1;

  for (const item of searchResults) {
    const location = parseCfi(item);
    const chapter = String(location.chapterTitle || "")
      .trim()
      .toLocaleLowerCase();
    let score = 0;
    // 内置 doSearch() 的 text 是完整段落。优先选中包含本次摘要的段落，
    // 章节标题只用于同一段文字出现多次时的次级排序。
    if (targetText) {
      const paragraphText = normalizeForCompare(
        location.text || item?.excerpt || ""
      );
      if (paragraphText) {
        if (
          paragraphText.includes(targetText) ||
          (targetText.includes(paragraphText) &&
            paragraphText.length >=
              Math.min(20, targetText.length * 0.6))
        ) {
          score += 1_000_000 + Math.min(paragraphText.length, targetText.length);
        } else {
          score += countSharedBigrams(paragraphText, targetText) * 8;
        }
      }
    } else {
      score += 1;
    }
    if (targetChapter && chapter) {
      if (chapter === targetChapter) {
        score += 1000;
      } else if (
        chapter.includes(targetChapter) ||
        targetChapter.includes(chapter)
      ) {
        score += 500;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      best = { item, location };
    }
  }

  return best;
};

export const resolveSnippetKeyword = (
  snippet: { keyword?: string; text?: string },
  keywords: string[] = []
): string => {
  if (snippet.keyword) return snippet.keyword;
  const lowerText = (snippet.text || "").toLocaleLowerCase();
  return (
    keywords.find((keyword) =>
      lowerText.includes(keyword.toLocaleLowerCase())
    ) ||
    keywords[0] ||
    ""
  );
};

const hasUsableLocation = (location: any): boolean => {
  if (!location || typeof location !== "object") return false;
  return (
    location.chapterDocIndex !== undefined ||
    Boolean(location.chapterHref) ||
    Boolean(location.cfi) ||
    Boolean(location.text)
  );
};

export const jumpToKeywordInBook = async (options: {
  htmlBook: any;
  currentBook?: any;
  target: KeywordJumpTarget;
  keywords?: string[];
}): Promise<boolean> => {
  const { htmlBook, currentBook, target, keywords = [] } = options;
  const rendition = htmlBook?.rendition;
  const keyword =
    target.keyword ||
    resolveSnippetKeyword({ text: target.snippetText }, keywords) ||
    keywords[0] ||
    "";
  if (!keyword) return false;
  let jumpStyle = "";
  try {
    const highlightUtil = new HighlightUtil(ConfigService);
    jumpStyle = highlightUtil.buildSearchHighlightStyle(
      currentBook?.format ? isReadingRawPDF(currentBook) : false,
      ConfigService.getReaderConfig("textOrientation") === "vertical"
    );
  } catch (styleError) {
    jumpStyle = "";
  }
  clearJumpHighlights();
  try {
    // 直接复用阅读器原本的“书内搜索 → 定位 → 高亮”链路，
    // 与左侧导航面板搜索结果的点击行为保持一致。
    if (rendition && typeof rendition.doSearch === "function") {
      try {
        const searchResults = await rendition.doSearch(keyword);
        const matched = pickBestSearchResult(searchResults, target);
        if (matched && hasUsableLocation(matched.location)) {
          const bookLocation = matched.location;
          await rendition.goToPosition(
            JSON.stringify({
              text: bookLocation.text,
              chapterTitle: bookLocation.chapterTitle,
              chapterDocIndex: bookLocation.chapterDocIndex,
              chapterHref: bookLocation.chapterHref,
              count: Object.prototype.hasOwnProperty.call(bookLocation, "cfi")
                ? "ignore"
                : bookLocation.count,
              percentage: bookLocation.percentage,
              cfi: bookLocation.cfi,
              page: bookLocation.page,
            })
          );
          rendition.highlightSearchNode?.(
            bookLocation.keyword || keyword,
            jumpStyle
          );
          return true;
        }
      } catch (searchError) {
        console.warn("调用阅读器搜索定位关键词失败:", searchError);
      }
    }
    // 仅当阅读器自身搜索不可用或没有返回结果时，才退回到当前渲染 DOM 的
    // 关键词查找与高亮。
    const fallback = collectDomJumpCandidates(keyword, target.snippetText)[0];
    if (fallback) {
      scrollDomTargetIntoView(fallback);
      highlightJumpTarget(fallback, keyword, jumpStyle);
      return true;
    }
    return false;
  } catch (error) {
    console.warn("跳转到全书搜索关键词位置失败:", error);
    const fallback = collectDomJumpCandidates(keyword, target.snippetText)[0];
    if (fallback) {
      scrollDomTargetIntoView(fallback);
      highlightJumpTarget(fallback, keyword, jumpStyle);
      return true;
    }
    return false;
  }
};

export const parseKeywordJumpFromHash = (
  hash: string,
  bookKey?: string
): KeywordJumpTarget | null => {
  if (!hash) return null;
  const match = hash.match(/[?&]keywordJump=([^&#]*)/);
  if (!match?.[1]) return null;
  try {
    const parsed = JSON.parse(decodeURIComponent(match[1]));
    if (!parsed || typeof parsed !== "object") return null;
    if (bookKey && parsed.bookKey && parsed.bookKey !== bookKey) return null;
    return {
      bookKey: String(parsed.bookKey || bookKey || ""),
      keyword: String(parsed.keyword || ""),
      chapter: parsed.chapter ? String(parsed.chapter) : undefined,
      snippetText: parsed.snippetText ? String(parsed.snippetText) : undefined,
    };
  } catch (error) {
    console.warn("解析全书搜索跳转参数失败:", error);
    return null;
  }
};
