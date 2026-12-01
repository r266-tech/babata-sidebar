// Chromium's MHTML serializer includes stylesheets but can omit their font files.
// Add self-contained copies of the faces in use for the duration of capture.
export async function embedArchiveFonts(signal: AbortSignal): Promise<HTMLStyleElement | undefined> {
  signal = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
  const signature = (family: string, style: string, weight: string, range: string) =>
    [family.replace(/["']/g, ""), style || "normal", weight || "normal", range || "U+0-10FFFF"].join("|").toLowerCase().replace(/\s/g, "");
  const loaded = new Set(Array.from(document.fonts).filter(face => face.status === "loaded")
    .map(face => signature(face.family, face.style, face.weight, face.unicodeRange)));
  if (!loaded.size) return;

  const rules: string[] = [];
  const files = new Map<string, Promise<string>>();
  const seen = new Set<CSSStyleSheet>();
  const readable = async (sheet: CSSStyleSheet): Promise<CSSRuleList | undefined> => {
    try { return sheet.cssRules; } catch { /* A CORS-readable sheet can still be CSSOM-opaque. */ }
    if (!sheet.href || !/^https?:/.test(sheet.href)) return;
    try {
      const res = await fetch(sheet.href, { signal, cache: "force-cache", credentials: "omit" });
      if (!res.ok) return;
      const parsed = new CSSStyleSheet();
      parsed.replaceSync(await res.text());
      return parsed.cssRules;
    } catch { signal.throwIfAborted(); }
  };
  const fontData = async (url: string): Promise<string> => {
    const res = await fetch(url, { signal, cache: "force-cache", credentials: "same-origin" });
    if (!res.ok) throw new Error("网页字体无法保存，请重试");
    const blob = await res.blob();
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error("读取网页字体失败"));
      reader.readAsDataURL(blob);
    });
  };
  const visit = async (sheet: CSSStyleSheet) => {
    if (seen.has(sheet) || sheet.disabled) return;
    seen.add(sheet);
    const items = await readable(sheet);
    if (!items) return;
    for (const rule of items) {
      signal.throwIfAborted();
      if (rule instanceof CSSImportRule && rule.styleSheet) { await visit(rule.styleSheet); continue; }
      if (!(rule instanceof CSSFontFaceRule)) continue;
      const css = rule.style;
      if (!loaded.has(signature(css.fontFamily, css.fontStyle, css.fontWeight, css.getPropertyValue("unicode-range")))) continue;
      const src = css.getPropertyValue("src");
      const match = /url\(["']?([^)"']+)["']?\)/i.exec(src);
      if (!match) continue;
      const url = new URL(match[1], sheet.href || document.baseURI);
      if (!/^https?:$/.test(url.protocol)) continue;
      let file = files.get(url.href);
      if (!file) { file = fontData(url.href); files.set(url.href, file); }
      // Preserve weight, style, stretch, variation settings and unicode range.
      rules.push(rule.cssText.replace(match[0], `url("${await file}")`));
    }
  };
  for (const sheet of document.styleSheets) await visit(sheet);
  if (!rules.length) return;
  signal.throwIfAborted();
  const style = document.createElement("style");
  style.textContent = rules.join("\n");
  document.head.appendChild(style);
  return style;
}
