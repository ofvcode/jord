import { codeToTokens, isSupportedLanguage } from "@pierre/highlights";
import dark from "@pierre/highlights/themes/pierre-dark";
import light from "@pierre/highlights/themes/pierre-light";

export function highlight(code: string, lang: string) {
  if (!isSupportedLanguage(lang)) return null;
  return codeToTokens(code, {
    lang,
    themes: { light, dark },
    defaultColor: false,
    cssVariablePrefix: "--token-",
    tokenizeMaxLineLength: 2000,
  }).tokens;
}
