// 滚动模式（分章滚动）整页翻页距离改写。
// 引擎 kookit 的 next()/prev() 固定按 element.clientHeight - 50 滚动：
// 50 是引擎自带的回看余量，但字号/行距一变大就不足一行，
// 页底被视口截断的末行翻页后会被裁在视口外（覆盖掉最后一行）；
// 视口底部还有行距/段距留白时，实际可读范围也小于 clientHeight。
// 这里在引擎 50px 的基础上再多留两行，让页底残行翻页后完整露出。

export const SCROLL_TURN_ENGINE_OVERLAP = 50;
export const SCROLL_TURN_EXTRA_LINES = 2;
export const SCROLL_TURN_FALLBACK_LINE_HEIGHT_RATIO = 1.25;
const SCROLL_TURN_MIN_VISIBLE_RATIO = 0.5;

// 解析元素的实际行高（px）：line-height 为 normal 等非像素值时，
// 与引擎估算口径一致按 fontSize × 1.25 计算
export const resolveLineHeightPx = (
  fontSize: number,
  lineHeight: number
): number | null => {
  if (Number.isFinite(lineHeight) && lineHeight > 0) return lineHeight;
  if (Number.isFinite(fontSize) && fontSize > 0) {
    return fontSize * SCROLL_TURN_FALLBACK_LINE_HEIGHT_RATIO;
  }
  return null;
};

export const calcScrollTurnOverlap = (lineHeight: number) => {
  const safeLineHeight =
    Number.isFinite(lineHeight) && lineHeight > 0 ? lineHeight : 0;
  return (
    SCROLL_TURN_ENGINE_OVERLAP +
    SCROLL_TURN_EXTRA_LINES * safeLineHeight
  );
};

export const calcScrollTurnDistance = (
  pageHeight: number,
  lineHeight: number
) => {
  if (!Number.isFinite(pageHeight) || pageHeight <= 0) return 0;
  const distance = pageHeight - calcScrollTurnOverlap(lineHeight);
  // 极端字号下至少保留半页的可读高度，避免翻页距离被行高吃掉
  const minDistance = Math.ceil(pageHeight * SCROLL_TURN_MIN_VISIBLE_RATIO);
  return Math.max(Math.round(distance), minDistance);
};

// 引擎整页翻页传给 scrollBy/scrollTo 的就是 { top: ±(clientHeight - 50) }；
// 章节跳转的 scrollTo({ top: scrollHeight - 20 }) 等其它位移不匹配，保持原样
export const isEngineScrollTurnTop = (top: unknown, pageHeight: number) => {
  if (typeof top !== "number" || !Number.isFinite(top) || top === 0) {
    return false;
  }
  const engineStep = pageHeight - SCROLL_TURN_ENGINE_OVERLAP;
  return engineStep > 0 && Math.abs(Math.abs(top) - engineStep) < 1;
};

export interface ScrollTurnRewriteConfig {
  pageHeight: number;
  lineHeight: number;
  // 翻页动画为「无」：把引擎的 smooth 滚动改成瞬时滚动
  instant: boolean;
  // 是否改写整页翻页距离（仅滚动模式）
  adjustDistance: boolean;
}

// 改写 scrollBy/scrollTo 的参数：支持 scrollBy(options) 与 scrollBy(x, y) 形态；
// 无匹配项时原样返回，不修改传入的 args
export const rewriteScrollTurnArgs = (
  args: any[],
  config: ScrollTurnRewriteConfig
): any[] => {
  const optionsIndex =
    args.length === 1 && typeof args[0] === "object" && args[0] !== null
      ? 0
      : args.length > 1 && typeof args[1] === "object" && args[1] !== null
        ? 1
        : -1;
  if (optionsIndex < 0) return args;
  const scrollOptions = args[optionsIndex];
  const matchesTurnStep =
    config.adjustDistance &&
    isEngineScrollTurnTop(scrollOptions.top, config.pageHeight);
  const needsInstant =
    config.instant && scrollOptions.behavior === "smooth";
  if (!matchesTurnStep && !needsInstant) return args;
  const nextOptions: Record<string, any> = { ...scrollOptions };
  if (needsInstant) {
    nextOptions.behavior = "auto";
  }
  if (matchesTurnStep) {
    const distance = calcScrollTurnDistance(
      config.pageHeight,
      config.lineHeight
    );
    nextOptions.top = scrollOptions.top > 0 ? distance : -distance;
  }
  const nextArgs = args.slice();
  nextArgs[optionsIndex] = nextOptions;
  return nextArgs;
};
