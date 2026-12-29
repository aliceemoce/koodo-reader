export const DEFAULT_AI_POLISH_PROMPT = `你是资深中文编辑。请润色下面这段文字：修正语病、错别字与不通顺之处，让表达更流畅自然，保持原意与原有风格，不扩写，不添加原文没有的事件、信息或解释。只输出润色后的文字，不要任何解释或前后缀。

Text: {text}`;

export const getDefaultPromptForType = (type: string, defaults: any): string => {
  if (type === "aiPolish") {
    return DEFAULT_AI_POLISH_PROMPT;
  }
  return defaults && defaults[type] ? defaults[type] : "";
};