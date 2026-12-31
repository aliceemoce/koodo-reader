import JSZip from "jszip";
import localforage from "localforage";
import { unzlibSync, zlibSync } from "fflate";
import { BookHelper } from "../../assets/lib/kookit.min";
import * as Kookit from "../../assets/lib/kookit.min";
import BookUtil from "../file/bookUtil";
import { getPdfPassword, getTextRules } from "../common";
import { BookChapterText, KeywordSearchBook } from "./types";
import { normalizeSearchText } from "./matcher";

const INDEX_VERSION = 2;
const UNSUPPORTED_FORMATS = new Set(["NETWORK", "CBZ", "CBT", "DJVU"]);

const indexStore = localforage.createInstance({
  name: "koodo-reader-keyword-search",
  storeName: "book_text_index",
});

interface StoredBookIndex {
  version: number;
  signature: string;
  chapters?: BookChapterText[];
  compressedChapters?: Uint8Array;
  indexedAt: number;
}

const LEGACY_INDEX_VERSION = 1;

const utf8Decoder = new TextDecoder();
const utf8Encoder = new TextEncoder();
const ZIP_CHAPTER_CONCURRENCY = 8;

const decodeStoredChapters = (
  record: StoredBookIndex
): BookChapterText[] | null => {
  if (!record.compressedChapters) return null;
  try {
    const compressed =
      record.compressedChapters instanceof Uint8Array
        ? record.compressedChapters
        : new Uint8Array(record.compressedChapters as any);
    const encoded = unzlibSync(compressed);
    const parsed = JSON.parse(utf8Decoder.decode(encoded));
    return Array.isArray(parsed) ? parsed : null;
  } catch (error) {
    return null;
  }
};

const encodeChaptersForStorage = (
  chapters: BookChapterText[]
): Uint8Array => {
  const encoded = utf8Encoder.encode(JSON.stringify(chapters));
  return zlibSync(encoded, { level: 1 });
};

const readZipChapters = async (
  zip: JSZip,
  chapterPaths: string[],
  getLabel: (index: number, html: string) => string
): Promise<BookChapterText[]> => {
  const chapters: BookChapterText[] = [];
  for (
    let start = 0;
    start < chapterPaths.length;
    start += ZIP_CHAPTER_CONCURRENCY
  ) {
    const batch = chapterPaths.slice(start, start + ZIP_CHAPTER_CONCURRENCY);
    const parsed = await Promise.all(
      batch.map(async (path, offset) => {
        const file = zip.file(path);
        if (!file) return null;
        const html = await file.async("string");
        const text = htmlToPlainText(html);
        if (!text) return null;
        const index = start + offset;
        return {
          label: getLabel(index, html),
          text,
        };
      })
    );
    parsed.forEach((item) => {
      if (item) chapters.push(item);
    });
  }
  return chapters;
};

export const getBookIndexSignature = (
  book: KeywordSearchBook,
  version: number = INDEX_VERSION
): string =>
  [
    book.key,
    book.md5 || "",
    book.size || 0,
    (book.format || "").toUpperCase(),
    book.charset || "",
    version,
  ].join("|");

export const isUnsupportedKeywordSearchBook = (book: KeywordSearchBook) =>
  UNSUPPORTED_FORMATS.has((book.format || "").toUpperCase());

const toArrayBuffer = async (data: any): Promise<ArrayBuffer | null> => {
  if (!data || typeof data === "boolean") return null;
  if (data instanceof ArrayBuffer) return data;
  if (ArrayBuffer.isView(data)) {
    return data.buffer.slice(
      data.byteOffset,
      data.byteOffset + data.byteLength
    ) as ArrayBuffer;
  }
  if (typeof Blob !== "undefined" && data instanceof Blob) {
    return await data.arrayBuffer();
  }
  return null;
};

const readBookBuffer = async (
  key: string,
  format: string,
  bookPath: string
): Promise<ArrayBuffer | null> => {
  try {
    const data = await BookUtil.fetchBook(
      key,
      format.toLowerCase(),
      true,
      bookPath
    );
    return await toArrayBuffer(data);
  } catch (error) {
    console.warn("读取书籍文件失败:", key, error);
    return null;
  }
};

export const htmlToPlainText = (html: string): string => {
  if (!html) return "";
  if (typeof DOMParser === "undefined") {
    return normalizeSearchText(
      html
        .replace(/<(script|style|noscript)[^>]*>[\s\S]*?<\/\1>/gi, " ")
        .replace(/<[^>]+>/g, " ")
    );
  }
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc
    .querySelectorAll("script,style,noscript,head")
    .forEach((node) => node.remove());
  const blockTags = new Set([
    "p",
    "div",
    "br",
    "li",
    "tr",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "section",
    "article",
    "blockquote",
    "pre",
  ]);
  const walk = (node: Node): string => {
    if (node.nodeType === 3) return node.textContent || "";
    if (node.nodeType !== 1) return "";
    const element = node as Element;
    const tag = element.tagName.toLowerCase();
    const inner = Array.from(element.childNodes)
      .map((child) => walk(child))
      .join("");
    return blockTags.has(tag) ? inner + "\n" : inner;
  };
  const text = walk(doc.body)
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
  return text;
};

export const extractChaptersFromZip = async (
  buffer: ArrayBuffer
): Promise<BookChapterText[]> => {
  const zip = await JSZip.loadAsync(buffer);
  const chapterPaths = Object.keys(zip.files)
    .filter((name) => /^chapters\/\d+\.html$/i.test(name))
    .sort((a, b) => {
      const ai = parseInt(a.match(/(\d+)/)?.[1] || "0", 10);
      const bi = parseInt(b.match(/(\d+)/)?.[1] || "0", 10);
      return ai - bi;
    });
  if (chapterPaths.length === 0) return [];

  let labels: string[] = [];
  try {
    const sectionsFile = zip.file("sections.json");
    if (sectionsFile) {
      const sections = JSON.parse(await sectionsFile.async("string"));
      if (Array.isArray(sections)) {
        labels = sections.map((item: any) =>
          typeof item?.label === "string" ? item.label.trim() : ""
        );
      }
    }
  } catch (error) {
    console.warn("解析缓存目录失败:", error);
  }

  const chapters = await readZipChapters(
    zip,
    chapterPaths,
    (i) => labels[i] || `第 ${i + 1} 节`
  );
  return chapters;
};

const decodeZipHref = (href: string): string => {
  const clean = (href || "").split("#")[0].replace(/\\/g, "/").trim();
  try {
    return decodeURIComponent(clean);
  } catch (error) {
    return clean;
  }
};

const resolveZipPath = (baseDir: string, href: string): string => {
  const decoded = decodeZipHref(href);
  const joined = decoded.startsWith("/")
    ? decoded.slice(1)
    : baseDir
    ? baseDir.replace(/\/+$/, "") + "/" + decoded
    : decoded;
  const parts: string[] = [];
  joined.split("/").forEach((part) => {
    if (!part || part === ".") return;
    if (part === "..") {
      parts.pop();
      return;
    }
    parts.push(part);
  });
  return parts.join("/");
};

const getXmlAttr = (tag: string, name: string): string => {
  const match = tag.match(new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i"));
  return match ? match[2] ?? match[3] ?? "" : "";
};

const getEpubChapterLabel = (html: string, fallback: string): string => {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const headingMatch = html.match(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i);
  const raw = (headingMatch?.[1] || titleMatch?.[1] || "").trim();
  if (!raw) return fallback;
  const label = raw
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  return label ? label.slice(0, 80) : fallback;
};

export const extractChaptersFromEpub = async (
  buffer: ArrayBuffer
): Promise<BookChapterText[]> => {
  const zip = await JSZip.loadAsync(buffer);
  const entries = zip.files;
  const lowerPathMap: Record<string, string> = {};
  Object.keys(entries).forEach((name) => {
    lowerPathMap[name.replace(/^\/+/, "").toLowerCase()] = name.replace(/^\/+/, "");
  });
  const findZipFile = (path: string) => {
    const normalized = path.replace(/^\/+/, "");
    const exact = entries[normalized];
    if (exact && !exact.dir) return exact;
    const mapped = lowerPathMap[normalized.toLowerCase()];
    return mapped ? entries[mapped] : null;
  };

  let opfPath = "";
  const containerFile = findZipFile("META-INF/container.xml");
  if (containerFile) {
    const containerXml = await containerFile.async("string");
    const rootfileTag = (containerXml.match(/<rootfile\b[^>]*>/i) || [""])[0];
    opfPath = decodeZipHref(getXmlAttr(rootfileTag, "full-path"));
  }
  if (!opfPath) return [];

  const opfFile = findZipFile(opfPath);
  if (!opfFile) return [];
  const opfXml = await opfFile.async("string");
  const opfDir = opfPath.includes("/") ? opfPath.slice(0, opfPath.lastIndexOf("/")) : "";

  const manifest: Record<string, { href: string; mediaType: string }> = {};
  const itemTags = opfXml.match(/<item\b[^>]*>/gi) || [];
  itemTags.forEach((tag) => {
    const id = getXmlAttr(tag, "id");
    const href = getXmlAttr(tag, "href");
    if (id && href) {
      manifest[id] = {
        href,
        mediaType: getXmlAttr(tag, "media-type").toLowerCase(),
      };
    }
  });

  const orderedPaths: string[] = [];
  const seenPaths = new Set<string>();
  const itemrefTags = opfXml.match(/<itemref\b[^>]*>/gi) || [];
  itemrefTags.forEach((tag) => {
    const idref = getXmlAttr(tag, "idref");
    const item = idref ? manifest[idref] : null;
    if (!item) return;
    if (item.mediaType && !/html|xml/.test(item.mediaType)) return;
    const path = resolveZipPath(opfDir, item.href);
    const key = path.toLowerCase();
    if (seenPaths.has(key)) return;
    seenPaths.add(key);
    orderedPaths.push(path);
  });

  if (orderedPaths.length === 0) {
    Object.keys(entries)
      .filter((name) => /\.(x?html?|xhtml)$/i.test(name) && !entries[name].dir)
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }))
      .forEach((name) => {
        const key = name.toLowerCase();
        if (seenPaths.has(key)) return;
        seenPaths.add(key);
        orderedPaths.push(name);
      });
  }

  const resolvedPaths = orderedPaths.map((path) => {
    const exact = entries[path];
    if (exact && !exact.dir) return path;
    return lowerPathMap[path.toLowerCase()] || path;
  });
  return await readZipChapters(zip, resolvedPaths, (i, html) => {
    const fallbackLabel = `第 ${i + 1} 节`;
    return getEpubChapterLabel(html, fallbackLabel);
  });
};

const extractPdfChapters = async (
  buffer: ArrayBuffer,
  password: string
): Promise<BookChapterText[]> => {
  const pdfjsLib = (window as any).pdfjsLib;
  if (!pdfjsLib) {
    throw new Error("PDF 解析组件未加载");
  }
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(buffer),
    password: password || undefined,
  });
  const pdf = await loadingTask.promise;
  try {
    const chapters: BookChapterText[] = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      const text = normalizeSearchText(
        (content.items || [])
          .map((item: any) =>
            typeof item?.str === "string" ? item.str : ""
          )
          .join(" ")
      );
      if (text) {
        chapters.push({ label: `第 ${pageNumber} 页`, text });
      }
      if (typeof page.cleanup === "function") page.cleanup();
      if (pageNumber % 20 === 0) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }
    return chapters;
  } finally {
    if (typeof pdf.destroy === "function") {
      await pdf.destroy().catch(() => {});
    }
  }
};

const extractWithRendition = async (
  book: KeywordSearchBook,
  buffer: ArrayBuffer
): Promise<BookChapterText[]> => {
  const rendition = BookHelper.getRendition(
    buffer,
    {
      format: (book.format || "").toUpperCase(),
      readerMode: "",
      charset: book.charset || "",
      animation: "none",
      convertChinese: "",
      bookLayout: "",
      textRules: getTextRules(book.key),
      codeHighlight: "",
      fullTranslationMode: "no",
      textOrientation: "",
      parserRegex: "",
      isDarkMode: "no",
      isMobile: "no",
      password: getPdfPassword(book as any),
      isScannedPDF: "no",
      isKeepPDFBackground: "no",
    },
    Kookit
  );
  const cached = await rendition.preCache(buffer);
  if (cached instanceof ArrayBuffer && cached.byteLength > 0) {
    return await extractChaptersFromZip(cached);
  }
  return [];
};

export const extractBookChapters = async (
  book: KeywordSearchBook
): Promise<BookChapterText[]> => {
  const format = (book.format || "").toUpperCase();
  if (isUnsupportedKeywordSearchBook(book)) return [];
  const bookPath = book.path || "";

  // 优先使用已有的预缓存 zip（EPUB/TXT/MOBI 等导入后可预缓存）
  try {
    const cacheKey = "cache-" + book.key;
    const cacheExists = await BookUtil.isBookExist(cacheKey, "zip", bookPath);
    if (cacheExists) {
      const cacheBuffer = await readBookBuffer(cacheKey, "zip", bookPath);
      if (cacheBuffer) {
        const chapters = await extractChaptersFromZip(cacheBuffer);
        if (chapters.length > 0) return chapters;
      }
    }
  } catch (error) {
    console.warn("读取预缓存失败，改用原书解析:", book.key, error);
  }

  if (format === "PDF") {
    const pdfBuffer = await readBookBuffer(book.key, "pdf", bookPath);
    if (!pdfBuffer) throw new Error("PDF 文件不存在");
    return await extractPdfChapters(pdfBuffer, getPdfPassword(book as any));
  }

  if (format === "TXT") {
    const txtBuffer = await readBookBuffer(book.key, "txt", bookPath);
    if (!txtBuffer) throw new Error("TXT 文件不存在");
    try {
      const decoder = new TextDecoder(book.charset || "utf-8");
      const text = decoder
        .decode(new Uint8Array(txtBuffer))
        .replace(/^\uFEFF/, "")
        .trim();
      if (text) {
        return [{ label: "正文", text }];
      }
    } catch (error) {
      console.warn("TXT 直接解码失败，回退解析器:", book.key, error);
    }
  }

  const originalBuffer = await readBookBuffer(
    book.key,
    format.toLowerCase(),
    bookPath
  );
  if (!originalBuffer) {
    throw new Error("书籍文件不存在");
  }
  if (format === "EPUB") {
    try {
      return await extractChaptersFromEpub(originalBuffer);
    } catch (error) {
      console.warn("EPUB 直接解析失败，回退解析器:", book.key, error);
    }
  }
  return await extractWithRendition(book, originalBuffer);
};

export const getIndexedBookChapters = async (
  book: KeywordSearchBook,
  options: { forceReindex?: boolean } = {}
): Promise<{ chapters: BookChapterText[]; fromIndex: boolean }> => {
  const signature = getBookIndexSignature(book);
  if (!options.forceReindex) {
    try {
      const record = (await indexStore.getItem(
        book.key
      )) as StoredBookIndex | null;
      if (
        record &&
        record.version === INDEX_VERSION &&
        record.signature === signature &&
        record.compressedChapters
      ) {
        const storedChapters = decodeStoredChapters(record);
        if (storedChapters && storedChapters.length > 0) {
          return { chapters: storedChapters, fromIndex: true };
        }
      }
      // 兼容压缩索引之前留下的旧缓存，避免升级后把已索引书籍全部重新解析。
      if (
        record &&
        record.version === LEGACY_INDEX_VERSION &&
        record.signature ===
          getBookIndexSignature(book, LEGACY_INDEX_VERSION) &&
        Array.isArray(record.chapters) &&
        record.chapters.length > 0
      ) {
        return { chapters: record.chapters, fromIndex: true };
      }
    } catch (error) {
      console.warn("读取正文索引失败:", book.key, error);
    }
  }

  const chapters = await extractBookChapters(book);
  if (chapters.length > 0) {
    try {
      const record: StoredBookIndex = {
        version: INDEX_VERSION,
        signature,
        compressedChapters: encodeChaptersForStorage(chapters),
        indexedAt: Date.now(),
      };
      await indexStore.setItem(book.key, record);
    } catch (error) {
      console.warn("写入正文索引失败（不影响本次搜索）:", book.key, error);
    }
  }
  return { chapters, fromIndex: false };
};

export const clearBookTextIndex = async (): Promise<void> => {
  await indexStore.clear();
};

export const removeBookTextIndex = async (bookKey: string): Promise<void> => {
  await indexStore.removeItem(bookKey);
};