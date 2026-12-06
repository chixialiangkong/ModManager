import fs from 'node:fs';
import path from 'node:path';
import { smartFetch } from './httpClient';

const MAX_CACHE_ENTRIES = 5000;

function hasMostlyChinese(text: string): boolean {
  const cleaned = text.replace(/[\s\d\p{P}\p{S}]/gu, '');
  if (!cleaned) return true;
  const cjk = (cleaned.match(/[\u4e00-\u9fff]/g) ?? []).length;
  return cjk / cleaned.length >= 0.35;
}

export function cleanModTextForTranslation(raw: string): string {
  return raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/\[(?:\/?(?:b|i|u|s|size|color|font|center|left|right|url|img|quote|code|list|spoiler|\*)[^\]]*)\]/gi, '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export class TranslatorService {
  private cachePath: string;
  private cache = new Map<string, string>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(userDataDir: string) {
    this.cachePath = path.join(userDataDir, 'translation-cache.json');
    this.loadCache();
  }

  private loadCache(): void {
    try {
      if (!fs.existsSync(this.cachePath)) return;
      const raw = JSON.parse(fs.readFileSync(this.cachePath, 'utf-8')) as Record<string, string>;
      if (raw && typeof raw === 'object') {
        for (const [k, v] of Object.entries(raw)) {
          if (typeof v === 'string' && v) this.cache.set(k, v);
        }
      }
    } catch {
      // ignore corrupt cache
    }
  }

  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      try {
        while (this.cache.size > MAX_CACHE_ENTRIES) {
          const oldestKey = this.cache.keys().next().value;
          if (!oldestKey) break;
          this.cache.delete(oldestKey);
        }
        fs.mkdirSync(path.dirname(this.cachePath), { recursive: true });
        fs.writeFileSync(
          this.cachePath,
          JSON.stringify(Object.fromEntries(this.cache.entries())),
          'utf-8'
        );
      } catch {
        // non-fatal
      }
    }, 600);
  }

  private async translateBatchGoogle(
    texts: string[],
    targetLang: string
  ): Promise<string[] | null> {
    if (texts.length === 0) return [];
    const body = new URLSearchParams();
    for (const t of texts) body.append('q', t);

    const res = await smartFetch(
      `https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=auto&tl=${encodeURIComponent(targetLang)}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        },
        body: body.toString(),
        timeoutMs: 12000,
      }
    );

    if (!res.ok) return null;
    const json = (await res.json()) as unknown;
    if (!Array.isArray(json)) return null;

    // Single input sometimes returns [["translated", "en"]] or ["translated"]
    if (texts.length === 1 && typeof json[0] === 'string') {
      return [json[0]];
    }

    const out: string[] = [];
    for (let i = 0; i < texts.length; i++) {
      const entry = json[i];
      if (typeof entry === 'string') {
        out.push(entry);
      } else if (Array.isArray(entry) && typeof entry[0] === 'string') {
        out.push(entry[0]);
      } else {
        out.push(texts[i]);
      }
    }
    return out;
  }

  private async translateSingleMyMemory(
    text: string,
    langPair: string
  ): Promise<string | null> {
    try {
      const res = await smartFetch(
        `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text.slice(0, 480))}&langpair=${encodeURIComponent(langPair)}`,
        {
          headers: { 'User-Agent': 'Star_Modmanager/1.0.0' },
          timeoutMs: 8000,
        }
      );
      if (!res.ok) return null;
      const json = (await res.json()) as {
        responseStatus?: number;
        responseData?: { translatedText?: string };
      };
      const translated = json.responseData?.translatedText?.trim();
      if (json.responseStatus === 200 && translated && !/MYMEMORY WARNING/i.test(translated)) {
        return translated;
      }
    } catch {
      // non-fatal
    }
    return null;
  }

  async translateTexts(
    inputs: string[],
    targetLang: 'zh-CN' | 'en' = 'zh-CN'
  ): Promise<Record<string, string>> {
    const result: Record<string, string> = {};
    const toFetch: Array<{ original: string; cleaned: string; cacheKey: string }> = [];
    const seenPending = new Set<string>();

    for (const raw of inputs) {
      if (typeof raw !== 'string') continue;
      const trimmed = raw.trim();
      if (!trimmed) continue;

      const cleaned = cleanModTextForTranslation(trimmed).slice(0, 1800);
      if (!cleaned) {
        result[raw] = raw;
        continue;
      }

      // Skip already-localized strings cleanly
      if (targetLang === 'zh-CN' && hasMostlyChinese(cleaned)) {
        result[raw] = cleaned;
        continue;
      }
      if (targetLang === 'en' && !/[\u4e00-\u9fff]/.test(cleaned)) {
        result[raw] = cleaned;
        continue;
      }

      const cacheKey = `${targetLang}::${cleaned}`;
      const cached = this.cache.get(cacheKey);
      if (cached) {
        result[raw] = cached;
        continue;
      }

      if (!seenPending.has(cacheKey)) {
        seenPending.add(cacheKey);
        toFetch.push({ original: raw, cleaned, cacheKey });
      }
    }

    if (toFetch.length === 0) return result;

    // Group into safe batches (max 14 items or ~3200 chars per POST request)
    const batches: Array<typeof toFetch> = [];
    let currentBatch: typeof toFetch = [];
    let currentChars = 0;

    for (const item of toFetch) {
      if (
        currentBatch.length >= 14 ||
        (currentBatch.length > 0 && currentChars + item.cleaned.length > 3200)
      ) {
        batches.push(currentBatch);
        currentBatch = [];
        currentChars = 0;
      }
      currentBatch.push(item);
      currentChars += item.cleaned.length;
    }
    if (currentBatch.length > 0) batches.push(currentBatch);

    // Execute up to 2 batches in parallel for snappy UI updates
    const langPair = targetLang === 'zh-CN' ? 'en|zh-CN' : 'zh-CN|en';
    const processBatch = async (batch: typeof toFetch) => {
      let translatedList: string[] | null = null;
      try {
        translatedList = await this.translateBatchGoogle(
          batch.map((b) => b.cleaned),
          targetLang
        );
      } catch {
        translatedList = null;
      }

      if (translatedList && translatedList.length === batch.length) {
        for (let i = 0; i < batch.length; i++) {
          const t = translatedList[i]?.trim();
          if (t) {
            this.cache.set(batch[i].cacheKey, t);
            result[batch[i].original] = t;
          }
        }
        this.scheduleSave();
        return;
      }

      // Automatic fallback to MyMemory if Google Translate fails/rate-limits
      for (const item of batch.slice(0, 8)) {
        const fb = await this.translateSingleMyMemory(item.cleaned, langPair);
        if (fb) {
          this.cache.set(item.cacheKey, fb);
          result[item.original] = fb;
        }
      }
      this.scheduleSave();
    };

    for (let i = 0; i < batches.length; i += 2) {
      await Promise.all(batches.slice(i, i + 2).map(processBatch));
    }

    // Fill any duplicate inputs sharing the same cleaned text
    for (const raw of inputs) {
      if (result[raw] || typeof raw !== 'string') continue;
      const cleaned = cleanModTextForTranslation(raw.trim()).slice(0, 1800);
      const cached = this.cache.get(`${targetLang}::${cleaned}`);
      if (cached) result[raw] = cached;
    }

    return result;
  }

  async translateQueryToEnglish(query: string): Promise<string> {
    const trimmed = query.trim();
    if (!trimmed || !/[\u4e00-\u9fff]/.test(trimmed)) return trimmed;
    const map = await this.translateTexts([trimmed], 'en');
    return (map[trimmed] || trimmed).replace(/[.。!！?？]+$/, '').trim();
  }
}
