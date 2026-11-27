/**
 * Unified translation engine preference ("default" system translator vs "ai" LLM translator)
 * and optional browser-native Chrome Translator API integration.
 */

export type TranslateEngine = "default" | "ai";

const TRANSLATE_ENGINE_KEY = "pb:translate-engine";

export function readTranslateEngine(): TranslateEngine {
  try {
    const raw = localStorage.getItem(TRANSLATE_ENGINE_KEY);
    if (raw === "ai" || raw === "default") return raw;
  } catch {
    // ignore
  }
  return "default";
}

export function saveTranslateEngine(engine: TranslateEngine): void {
  try {
    localStorage.setItem(TRANSLATE_ENGINE_KEY, engine);
  } catch {
    // ignore
  }
}

interface BrowserTranslatorInstance {
  translate: (text: string) => Promise<string>;
  destroy?: () => void;
}

interface BrowserTranslatorApi {
  availability?: (opts: { sourceLanguage: string; targetLanguage: string }) => Promise<string>;
  create: (opts: { sourceLanguage: string; targetLanguage: string }) => Promise<BrowserTranslatorInstance>;
}

/**
 * Use the browser's built-in on-device translation system (Chrome Translator API)
 * when available and ready, avoiding any AI parsing/LLM calls.
 */
export async function tryBrowserNativeTranslate(text: string): Promise<string | null> {
  if (typeof window === "undefined") return null;
  const cleaned = text.trim();
  if (!cleaned) return "";

  const win = window as unknown as {
    Translator?: BrowserTranslatorApi;
    translation?: { createTranslator?: BrowserTranslatorApi["create"] };
  };

  try {
    if (win.Translator && typeof win.Translator.create === "function") {
      if (typeof win.Translator.availability === "function") {
        const avail = await win.Translator.availability({
          sourceLanguage: "en",
          targetLanguage: "zh",
        });
        if (avail !== "available" && avail !== "readily") {
          return null;
        }
      }
      const translator = await win.Translator.create({
        sourceLanguage: "en",
        targetLanguage: "zh",
      });
      try {
        const res = (await translator.translate(cleaned)).trim();
        return res || null;
      } finally {
        translator.destroy?.();
      }
    }
  } catch {
    // Browser native translator unavailable or not downloaded; fall back cleanly to backend
  }
  return null;
}
