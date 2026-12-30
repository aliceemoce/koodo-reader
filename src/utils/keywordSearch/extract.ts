import JSZip from "jszip";
import localforage from "localforage";
import { BookHelper } from "../../assets/lib/kookit.min";
import * as Kookit from "../../assets/lib/kookit.min";
import BookUtil from "../file/bookUtil";
import { getPdfPassword, getTextRules } from "../common";
import { BookChapterText, KeywordSearchBook } from "./types";
import { normalizeSearchText } from "./matcher";

const INDEX_VERSION = 1;
const UNSUPPORTED_FORMATS = new Set(["NETWORK", "CBZ", "CBT", "DJVU"]);

const indexStore = localforage.createInstance({
  name: "koodo-reader-keyword-search",
  storeName: "book_text_index",
});

interface StoredBookIndex {
  version: number;
  signature: string;
  chapters: BookChapterText[];
  indexedAt: number;
}

export const getBookIndexSignature = (book: KeywordSearchBook): string =>
  [
    book.key,
    book.md5 || "",
    book.size || 0,
    (book.format || "").toUpperCase(),
    book.charset || "",
    INDEX_VERSION,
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

  const chapters: BookChapterText[] = [];
  for (let i = 0; i < chapterPaths.length; i += 1) {
    const file = zip.file(chapterPaths[i]);
    if (!file) continue;
    const html = await file.async("string");
    const text = htmlToPlainText(html);
    if (!text) continue;
    chapters.push({
      label: labels[i] || `第 ${i + 1} 节`,
      text,
    });
  }
  return chapters;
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
        chapters,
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