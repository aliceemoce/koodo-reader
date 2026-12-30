import {
  getConfiguredAIModel,
  requestAICompletion,
  ResolvedAIModelConfig,
} from "../request/aiCompletion";
import { KeywordSearchResultPayload } from "./types";

const AI_MODEL_SLOTS = [
  "aiAssistanceModel",
  "aiTranslateModel",
  "aiPolishModel",
  "aiDictModel",
] as const;

export const getSearchAIModel = (): ResolvedAIModelConfig | null => {
  for (const slot of AI_MODEL_SLOTS) {
    const model = getConfiguredAIModel(slot);
    if (model) return model;
  }
  return null;
};

export const hasSearchAIModel = (): boolean => Boolean(getSearchAIModel());

const cleanKeywordToken = (token: string): string =>
  token
    .replace(/^[\s"'“”‘’`*•\-\d.、)）(（]+/, "")
    .replace(/[\s"'“”‘’`,，。；;：:、)）(（]+$/, "")
    .trim();

export const parseAIKeywordResponse = (response: string): string[] => {
  const cleaned = (response || "")
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/^(关键词|关键字|keywords?)\s*[:：]\s*/i, "")
    .trim();
  const pieces = cleaned
    .split(/[\s,，、;；\n]+/u)
    .map(cleanKeywordToken)
    .filter(
      (token) =>
        Boolean(token) &&
        !/^(关键词|关键字|keywords?)$/i.test(token)
    );
  const seen = new Set<string>();
  const result: string[] = [];
  for (const piece of pieces) {
    const key = piece.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(piece);
    if (result.length >= 8) break;
  }
  return result;
};

export const extractKeywordsWithAI = async (
  requirement: string
): Promise<string[]> => {
  const model = getSearchAIModel();
  if (!model) {
    throw new Error(
      "请先在 设置 → AI 服务 中配置本地模型或 API Key（可使用 AI 助手/翻译/润色任一槽位）"
    );
  }
  const input = requirement.trim();
  if (!input) {
    throw new Error("请先输入想搜索的内容或一句话描述");
  }
  const prompt = `你是电子书全文检索助手。请把下面的检索需求转换成适合在中文书籍正文中做“字面包含”匹配的关键词：
- 提取核心名词、人名、地名、专有名词，必要时补充常见同义词或别名
- 关键词之间只用空格分隔，数量 1 到 8 个
- 只输出关键词本身，不要解释、不要编号、不要引号、不要标点
检索需求：${input}`;
  const response = await requestAICompletion(model, prompt, {
    forceDisableThinking: true,
  });
  const keywords = parseAIKeywordResponse(response);
  if (keywords.length === 0) {
    throw new Error("AI 未返回可用关键词，请换个描述再试");
  }
  return keywords;
};

export const summarizeSearchResultsWithAI = async (
  payload: KeywordSearchResultPayload
): Promise<string> => {
  const model = getSearchAIModel();
  if (!model) {
    throw new Error(
      "请先在 设置 → AI 服务 中配置本地模型或 API Key（可使用 AI 助手/翻译/润色任一槽位）"
    );
  }
  if (!payload.results.length) {
    throw new Error("当前没有可总结的搜索结果");
  }
  const lines: string[] = [];
  lines.push(`搜索关键词：${payload.keywords.join(" ")}`);
  lines.push(
    `匹配模式：${payload.matchMode === "all" ? "同时包含全部关键词" : "包含任意关键词"}`
  );
  lines.push(
    `统计：书架共 ${payload.stats.totalBooks} 本，已扫描 ${payload.stats.scannedBooks} 本，命中 ${payload.stats.matchedBooks} 本，总命中 ${payload.stats.totalHits} 次`
  );
  lines.push("命中书籍（按命中次数排序，最多 12 本）：");
  payload.results.slice(0, 12).forEach((hit, index) => {
    const counts = Object.entries(hit.keywordHits)
      .map(([keyword, count]) => `${keyword} ${count} 次`)
      .join("，");
    lines.push(
      `${index + 1}. 《${hit.bookName}》${hit.author ? " 作者：" + hit.author : ""}，命中 ${hit.totalHits} 次（${counts}）`
    );
    hit.snippets.slice(0, 2).forEach((snippet) => {
      lines.push(
        `   片段[${snippet.chapter}]：${snippet.text.slice(0, 160)}`
      );
    });
  });
  const prompt = `请根据下面的全书关键词搜索结果，用中文给出简洁总结：
1. 哪些书命中、各自命中多少次；
2. 这些关键词在命中书中的主要语境；
3. 建议优先阅读哪些书及原因。
只能依据给出的结果，不要编造未出现的书名或情节。

${lines.join("\n")}`;
  const response = await requestAICompletion(model, prompt, {
    forceDisableThinking: true,
  });
  return response.trim();
};