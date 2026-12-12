import Parser from "rss-parser";
import { config } from "./config.js";
import type { StateStore } from "./db.js";
import { summarizeDigest, type DigestInput } from "./gemini.js";
import { escapeHtml } from "./telegram.js";

/**
 * Shaxsiy dayjest: AI kompaniyalari, taniqli shaxslar va tadqiqotlar yangiliklarini yig'ib,
 * Gemini bilan o'zbekcha qisqa xulosa qilib, egasiga shaxsiy chatda yuboradi (kanalga EMAS).
 *
 * Bepul manbalar (X API ishlatilmaydi): rasmiy RSS'lar, Anthropic yangiliklar sahifasi,
 * Hugging Face kunlik maqolalari va RSS'i yo'q shaxslar/kompaniyalar uchun Google News qidiruvi.
 * Har manbaning birinchi o'qilishida eski elementlar yuborilmaydi — faqat "ko'rildi" deb belgilanadi.
 */

type Kind = "rss" | "anthropic" | "hf_papers";

/** Mavzu — dayjestda bo'limlarga ajratish uchun. */
type Topic = "kompaniya" | "shaxs" | "tadqiqot" | "trend" | "talim" | "siyosat" | "ozbekiston";

interface DigestSource {
  name: string;
  kind: Kind;
  url: string;
  topic: Topic;
  /** Berilsa — faqat sarlavha/matni shunga mos elementlar olinadi (umumiy yangilik saytlari uchun). */
  match?: RegExp;
  /** Shovqinli manba (Google News): AI faqat muhimlarini qoldiradi. */
  curate?: boolean;
  /** Bir ishda shu manbadan ko'pi bilan nechta element olinadi. */
  max?: number;
}

function gnews(query: string, lang: "en" | "ru" = "en"): string {
  const q = encodeURIComponent(`${query} when:1d`);
  return lang === "ru"
    ? `https://news.google.com/rss/search?q=${q}&hl=ru&gl=UZ&ceid=UZ:ru`
    : `https://news.google.com/rss/search?q=${q}&hl=en-US&gl=US&ceid=US:en`;
}

/** Sun'iy intellektga oid so'zlar (o'zbekcha lotin/kirill, ruscha, inglizcha). */
const AI_RE =
  /sun['ʼ’‘`]?iy\s+intellekt|сунъий\s+интеллект|искусственн\S*\s+интеллект|нейросет|\bИИ\b|\bAI\b(?!-\d)|ChatGPT|OpenAI|Anthropic|Claude|Gemini|artificial intelligence|machine learning/i;

export const DIGEST_SOURCES: DigestSource[] = [
  { name: "Anthropic", topic: "kompaniya", kind: "anthropic", url: "https://www.anthropic.com/news", max: 5 },
  { name: "OpenAI", topic: "kompaniya", kind: "rss", url: "https://openai.com/news/rss.xml", max: 5 },
  { name: "Google AI", topic: "kompaniya", kind: "rss", url: "https://blog.google/technology/ai/rss/", max: 5 },
  { name: "Google DeepMind", topic: "kompaniya", kind: "rss", url: "https://deepmind.google/blog/rss.xml", max: 5 },
  { name: "Microsoft", topic: "kompaniya", kind: "rss", url: "https://blogs.microsoft.com/feed/", curate: true, max: 5 },
  { name: "Microsoft Research", topic: "tadqiqot", kind: "rss", url: "https://www.microsoft.com/en-us/research/feed/", max: 3 },
  { name: "Hugging Face", topic: "kompaniya", kind: "rss", url: "https://huggingface.co/blog/feed.xml", max: 3 },
  { name: "Import AI", topic: "trend", kind: "rss", url: "https://importai.substack.com/feed", max: 2 },
  { name: "Latent Space", topic: "trend", kind: "rss", url: "https://www.latent.space/feed", max: 2 },
  { name: "Tadqiqotlar", topic: "tadqiqot", kind: "hf_papers", url: "https://huggingface.co/api/daily_papers?limit=50", max: 3 },
  {
    name: "Elon Musk",
    topic: "shaxs",
    kind: "rss",
    url: gnews('"Elon Musk" (xAI OR Grok OR AI OR Tesla OR SpaceX OR Neuralink OR Starlink)'),
    curate: true,
    max: 8,
  },
  { name: "xAI", topic: "kompaniya", kind: "rss", url: gnews("xAI Grok"), curate: true, max: 5 },
  { name: "Bill Gates", topic: "shaxs", kind: "rss", url: gnews('"Bill Gates"'), curate: true, max: 5 },
  // --- Ta'limda AI ---
  { name: "EdSurge", topic: "talim", kind: "rss", url: "https://www.edsurge.com/articles_rss", match: AI_RE, max: 3 },
  { name: "The 74", topic: "talim", kind: "rss", url: "https://www.the74million.org/feed/", match: AI_RE, max: 3 },
  { name: "Hechinger Report", topic: "talim", kind: "rss", url: "https://hechingerreport.org/feed/", match: AI_RE, max: 2 },
  {
    name: "Maktablarda AI",
    topic: "talim",
    kind: "rss",
    url: gnews('("AI" OR "artificial intelligence") (schools OR students OR classroom OR curriculum)'),
    curate: true,
    max: 6,
  },
  {
    name: "AI kompaniyalari ta'limda",
    topic: "talim",
    kind: "rss",
    url: gnews("(Anthropic OR Claude OR OpenAI OR ChatGPT OR Gemini) (education OR schools OR students OR teachers)"),
    curate: true,
    max: 6,
  },
  // --- Davlat siyosati ---
  {
    name: "AI ta'lim siyosati",
    topic: "siyosat",
    kind: "rss",
    url: gnews('"AI literacy" OR "AI education policy" OR "AI curriculum"'),
    curate: true,
    max: 5,
  },
  // --- Tadqiqot va trendlar ---
  {
    name: "arXiv: LLM va ta'lim",
    topic: "tadqiqot",
    kind: "rss",
    url: "http://export.arxiv.org/api/query?search_query=abs:%22large%20language%20model%22%20AND%20abs:education&sortBy=submittedDate&sortOrder=descending&max_results=20",
    max: 3,
  },
  { name: "MIT Technology Review", topic: "trend", kind: "rss", url: "https://www.technologyreview.com/topic/artificial-intelligence/feed", max: 3 },
  // --- O'zbekiston (faqat AI'ga oidlari) ---
  { name: "Kun.uz", topic: "ozbekiston", kind: "rss", url: "https://kun.uz/news/rss", match: AI_RE, max: 3 },
  { name: "Kun.uz (ru)", topic: "ozbekiston", kind: "rss", url: "https://kun.uz/ru/news/rss", match: AI_RE, max: 3 },
  { name: "Gazeta.uz", topic: "ozbekiston", kind: "rss", url: "https://www.gazeta.uz/oz/rss/", match: AI_RE, max: 3 },
  { name: "Daryo", topic: "ozbekiston", kind: "rss", url: "https://daryo.uz/feed/", match: AI_RE, max: 3 },
  { name: "UzA", topic: "ozbekiston", kind: "rss", url: "https://uza.uz/oz/rss", match: AI_RE, max: 3 },
  {
    name: "O'zbekistonda AI va ta'lim",
    topic: "ozbekiston",
    kind: "rss",
    url: gnews("искусственный интеллект (школа OR образование OR Мирзиёев OR постановление) Узбекистан", "ru"),
    curate: true,
    max: 5,
  },
];

interface RawItem {
  id: string;
  source: string;
  topic: Topic;
  title: string;
  link: string;
  snippet: string;
  curate: boolean;
}

const UA = "Mozilla/5.0 (compatible; shaxsiy-dayjest/1.0)";
const parser = new Parser({ timeout: 20000, headers: { "User-Agent": UA } });

function clean(s: string): string {
  return s
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;|&apos;|&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

async function getText(url: string): Promise<string> {
  const res = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

async function fetchRss(src: DigestSource): Promise<RawItem[]> {
  const feed = await parser.parseURL(src.url);
  return (feed.items ?? [])
    .map((it) => {
      const link = it.link?.trim();
      const title = it.title?.trim();
      if (!link || !title) return null;
      return {
        id: `${src.name}:${(it.guid ?? link).trim()}`,
        source: src.name,
        topic: src.topic,
        title: clean(title),
        link,
        snippet: clean(it.contentSnippet ?? it.content ?? "").slice(0, 600),
        curate: !!src.curate,
        date: it.isoDate ? Date.parse(it.isoDate) : 0,
      };
    })
    .filter((x): x is RawItem & { date: number } => x !== null)
    .filter((x) => !src.match || src.match.test(`${x.title} ${x.snippet}`))
    .sort((a, b) => b.date - a.date);
}

/** Anthropic'da RSS yo'q — yangiliklar sahifasidagi /news/<slug> havolalari, sarlavha maqoladan olinadi. */
async function fetchAnthropic(src: DigestSource, store: StateStore): Promise<RawItem[]> {
  const html = await getText(src.url);
  const slugs = [...new Set([...html.matchAll(/href="\/news\/([a-z0-9-]+)"/g)].map((m) => m[1]))].filter(
    (s) => s !== "announcements"
  );
  const out: RawItem[] = [];
  for (const slug of slugs) {
    const link = `https://www.anthropic.com/news/${slug}`;
    const id = `${src.name}:${link}`;
    // Ko'rilganlarni qayta ochmaymiz; birinchi ishga tushishda sahifalarni ochish shart emas.
    if (store.digestSeen(id) || !store.digestHasSource(src.name)) {
      out.push({ id, source: src.name, topic: src.topic, title: slug, link, snippet: "", curate: false });
      continue;
    }
    try {
      const page = await getText(link);
      const title = page.match(/<meta property="og:title" content="([^"]+)"/)?.[1] ?? slug;
      const desc = page.match(/<meta (?:name|property)="(?:og:)?description" content="([^"]+)"/)?.[1] ?? "";
      out.push({ id, source: src.name, topic: src.topic, title: clean(title), link, snippet: clean(desc).slice(0, 600), curate: false });
    } catch {
      out.push({ id, source: src.name, topic: src.topic, title: slug, link, snippet: "", curate: false });
    }
  }
  return out;
}

/** Hugging Face kunlik maqolalari — eng ko'p ovoz olganlari birinchi. */
async function fetchHfPapers(src: DigestSource): Promise<RawItem[]> {
  const data = JSON.parse(await getText(src.url)) as Array<{
    paper?: { id?: string; title?: string; summary?: string; upvotes?: number };
    title?: string;
  }>;
  return data
    .map((d) => ({
      id: d.paper?.id ?? "",
      title: d.paper?.title ?? d.title ?? "",
      summary: d.paper?.summary ?? "",
      upvotes: d.paper?.upvotes ?? 0,
    }))
    .filter((p) => p.id && p.title)
    .sort((a, b) => b.upvotes - a.upvotes)
    .map((p) => ({
      id: `${src.name}:${p.id}`,
      source: src.name,
      topic: src.topic,
      title: clean(p.title),
      link: `https://huggingface.co/papers/${p.id}`,
      snippet: clean(p.summary).slice(0, 600),
      curate: false,
    }));
}

async function fetchSource(src: DigestSource, store: StateStore): Promise<RawItem[]> {
  try {
    if (src.kind === "anthropic") return await fetchAnthropic(src, store);
    if (src.kind === "hf_papers") return await fetchHfPapers(src);
    return await fetchRss(src);
  } catch (err) {
    console.error(`[digest] ${src.name} o'qilmadi:`, (err as Error).message);
    return [];
  }
}

/** Telegram'ga yuborish (dayjest boti, bo'lmasa asosiy bot). Xabar 4096 belgidan oshmasligi kerak. */
async function sendToOwner(html: string): Promise<void> {
  const token = config.digestBotToken || config.telegramBotToken;
  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: config.digestChatId,
      text: html,
      parse_mode: "HTML",
      disable_web_page_preview: true,
    }),
  });
  const body = (await res.json()) as { ok: boolean; description?: string };
  if (!body.ok) throw new Error(`Telegram: ${body.description ?? res.status}`);
}

interface Entry {
  raw: RawItem;
  title: string;
  summary: string;
}

function tashkentStamp(): string {
  return new Intl.DateTimeFormat("uz-UZ", {
    timeZone: "Asia/Tashkent",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date());
}

/** Manba bo'yicha guruhlangan HTML xabar(lar) — har biri 4000 belgidan oshmaydi. */
function render(entries: Entry[], ideas: string[] = []): string[] {
  const order = DIGEST_SOURCES.map((s) => s.name);
  const groups = new Map<string, Entry[]>();
  for (const e of entries) groups.set(e.raw.source, [...(groups.get(e.raw.source) ?? []), e]);
  const blocks = [...groups.entries()]
    .sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]))
    .map(([source, list]) =>
      [
        `<b>${escapeHtml(source)}</b>`,
        ...list.map(
          (e) =>
            `• <a href="${escapeHtml(e.raw.link)}">${escapeHtml(e.title)}</a>` +
            (e.summary ? `\n${escapeHtml(e.summary)}` : "")
        ),
      ].join("\n")
    );
  if (ideas.length) {
    blocks.push(["💡 <b>Startaplarimiz uchun g'oyalar</b>", ...ideas.map((x) => `• ${escapeHtml(x)}`)].join("\n"));
  }
  const header = `🗞 <b>AI yangiliklari</b> · ${tashkentStamp()}`;
  const messages: string[] = [];
  let cur = header;
  for (const b of blocks) {
    if ((cur + "\n\n" + b).length > 4000) {
      messages.push(cur);
      cur = b.length > 4000 ? b.slice(0, 3990) + "…" : b;
    } else {
      cur += "\n\n" + b;
    }
  }
  messages.push(cur);
  return messages;
}

export interface DigestResult {
  fresh: number;
  sent: number;
  skipped: number;
  seeded: string[];
}

/**
 * Bir marta dayjest: yangi elementlarni yig'adi → AI xulosa/saralash → yuboradi → belgilaydi.
 * `test=true` — har manbadan eng yangi 1 tasini (ko'rilganligidan qat'i nazar) yuboradi va hech narsani
 * belgilamaydi (formatni tekshirish uchun).
 */
export async function runDigest(store: StateStore, opts: { test?: boolean } = {}): Promise<DigestResult> {
  if (!config.digestChatId) throw new Error("DIGEST_CHAT_ID berilmagan — dayjest o'chiq");
  const result: DigestResult = { fresh: 0, sent: 0, skipped: 0, seeded: [] };
  const batches = await Promise.all(DIGEST_SOURCES.map((s) => fetchSource(s, store).then((items) => ({ s, items }))));

  const fresh: RawItem[] = [];
  for (const { s, items } of batches) {
    if (opts.test) {
      fresh.push(...items.slice(0, 1));
      continue;
    }
    if (!store.digestHasSource(s.name)) {
      // Birinchi ishga tushish: eski yangiliklarni yubormaymiz, faqat eslab qolamiz.
      for (const it of items) store.markDigest(it.id, it.source, it.title, false);
      store.markDigest(`${s.name}:__seed__`, s.name, "", false); // bo'sh bo'lsa ham "o'qildi" belgisi
      if (items.length) result.seeded.push(`${s.name} (${items.length})`);
      continue;
    }
    fresh.push(...items.filter((it) => !store.digestSeen(it.id)).slice(0, s.max ?? 5));
  }
  result.fresh = fresh.length;
  if (fresh.length === 0) return result;

  const inputs: DigestInput[] = fresh.map((r, i) => ({
    i,
    source: r.source,
    title: r.title,
    snippet: r.snippet,
    curate: r.curate,
  }));

  let entries: Entry[];
  let ideas: string[] = [];
  try {
    const out = await summarizeDigest(inputs);
    ideas = out.ideas;
    const byIndex = new Map(out.items.map((o) => [o.i, o]));
    entries = [];
    fresh.forEach((raw, i) => {
      const o = byIndex.get(i);
      if (o && !o.keep && raw.curate) return; // shovqin — yubormaymiz
      entries.push({ raw, title: o?.title?.trim() || raw.title, summary: o?.summary?.trim() ?? "" });
    });
  } catch (err) {
    // AI ishlamasa ham rasmiy yangiliklar yo'qolmasin — asl sarlavhalar bilan yuboramiz. Saralanadigan
    // (shovqinli) manbalar esa AI'siz yuborilmaydi: ular "ko'rildi" deb belgilanadi, chat to'lib ketmasin.
    console.error("[digest] Gemini xatosi, asl sarlavhalar bilan:", (err as Error).message);
    entries = fresh.filter((raw) => !raw.curate).map((raw) => ({ raw, title: raw.title, summary: "" }));
  }

  if (entries.length > 0) {
    for (const msg of render(entries, ideas)) await sendToOwner(msg);
  }
  if (!opts.test) {
    const sentIds = new Set(entries.map((e) => e.raw.id));
    for (const r of fresh) store.markDigest(r.id, r.source, r.title, sentIds.has(r.id));
    store.pruneDigest();
  }
  result.sent = entries.length;
  result.skipped = fresh.length - entries.length;
  return result;
}

/**
 * AI'siz eksport: yangi elementlarni yig'adi (birinchi o'qishda faqat belgilaydi), "ko'rildi" deb belgilaydi va
 * JSON qilib qaytaradi. Xulosa va yuborishni tashqi agent (Claude) qiladi — Gemini kaliti yo'q paytda.
 */
export async function exportDigest(store: StateStore): Promise<{ items: Omit<RawItem, "id">[]; seeded: string[] }> {
  const batches = await Promise.all(DIGEST_SOURCES.map((s) => fetchSource(s, store).then((items) => ({ s, items }))));
  const seeded: string[] = [];
  const fresh: RawItem[] = [];
  for (const { s, items } of batches) {
    if (!store.digestHasSource(s.name)) {
      for (const it of items) store.markDigest(it.id, it.source, it.title, false);
      store.markDigest(`${s.name}:__seed__`, s.name, "", false); // bo'sh bo'lsa ham "o'qildi" belgisi
      if (items.length) seeded.push(`${s.name} (${items.length})`);
      continue;
    }
    fresh.push(...items.filter((it) => !store.digestSeen(it.id)).slice(0, s.max ?? 5));
  }
  for (const r of fresh) store.markDigest(r.id, r.source, r.title, false);
  store.pruneDigest();
  return { items: fresh.map(({ id: _id, ...rest }) => rest), seeded };
}

/** "8-22" → [8..22]: shu soatlarning :05 daqiqasida dayjest tekshiriladi (Toshkent). */
export function digestHours(): number[] {
  const m = config.digestHours.match(/^(\d{1,2})-(\d{1,2})$/);
  if (!m) return [];
  const from = Number(m[1]);
  const to = Number(m[2]);
  return Array.from({ length: Math.max(0, to - from + 1) }, (_, k) => from + k);
}
