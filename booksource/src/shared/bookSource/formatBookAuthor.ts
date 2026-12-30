/**
 * 对齐 Legado AppPattern.nameRegex / authorRegex 与 BookHelp.formatBookName/Author。
 * Java/Kotlin 的 `\s` 与 `trim { it <= ' ' }` 只处理 ASCII 控制/空白字符，
 * 不包含 \u3000/NBSP 等 Unicode 空白；JS 的 `\s`/`trim()` 会误删，导致作者合并键与手机不一致。
 */
const ASCII_WS = "\\t\\n\\v\\f\\r ";
const ASCII_NON_WS = "^\\t\\n\\v\\f\\r ";

/** Legado AppPattern.nameRegex = `\s+作\s*者.*|\s+\S+\s+著` */
const LEGADO_NAME_REGEX = new RegExp(
  `[${ASCII_WS}]+作[${ASCII_WS}]*者.*|[${ASCII_WS}]+[${ASCII_NON_WS}]+[${ASCII_WS}]+著`,
  "g",
);

/** Legado AppPattern.authorRegex = `^\s*作\s*者[:：\s]+|\s+著` */
const LEGADO_AUTHOR_REGEX = new RegExp(
  `^[${ASCII_WS}]*作[${ASCII_WS}]*者[:：${ASCII_WS}]+|[${ASCII_WS}]+著`,
  "g",
);

/** Legado `trim { it <= ' ' }`：仅裁剪码点 <= 0x20 的字符 */
export function trimLegadoAsciiWhitespace(value: string): string {
  return value.replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, "");
}

/** 净化书名：去掉「作者…」「xxx 著」等尾缀，对齐 BookHelp.formatBookName */
export function formatLegadoBookName(name: string | undefined | null): string {
  if (name == null) return "";
  const raw = String(name);
  if (!raw) return "";
  return trimLegadoAsciiWhitespace(raw.replace(LEGADO_NAME_REGEX, ""));
}

/** 净化作者名：去掉「作　者：」「作者：」等标签及尾部「 著」，对齐 BookHelp.formatBookAuthor */
export function formatLegadoBookAuthor(author: string | undefined | null): string {
  if (author == null) return "";
  const raw = String(author);
  if (!raw) return "";
  return trimLegadoAsciiWhitespace(raw.replace(LEGADO_AUTHOR_REGEX, ""));
}