import type { StateStore } from "./db.js";
import { fetchAll } from "./rss.js";
import { formatMessage, publish, escapeHtml } from "./telegram.js";
import { effective, type SlotType } from "./settings.js";

/**
 * Kanalni tashqi agent (Claude) yuritadi — Gemini kaliti yo'q paytda.
 *   --channel-export   → navbatdagi slot turi + material (JSON, hech narsa yozilmaydi)
 *   --channel-publish  → stdin'dagi tayyor postni kanalga chiqaradi, belgilaydi, navbatni suradi
 * Post shakli, imzo, havola va navbat — avtomatik rejim (poster.runOnce) bilan bir xil.
 */

const POST_TYPES = [
  "foydali maslahat yoki lifehack — biror vosita/texnologiyadan qanday samaraliroq foydalanish",
  "tushuntiruvchi post — biror tushuncha yoki atamani sodda tilda yoritish (masalan LLM, RAG, kesh, API)",
  "qisqa trend-tahlil — sohadagi bir yo'nalish haqida o'z fikring bilan",
  "taqqoslash yoki tavsiya — 2 ta vosita/til/yondashuvni qisqa solishtirish",
  "'bilarmidingiz' — texnologiya tarixidan qiziqarli fakt yoki statistika",
  "amaliy mini-qo'llanma — 3-4 qadamli aniq ish jarayoni",
];

export async function channelExport(store: StateStore) {
  const s = effective(store);
  const seq = store.getSeq() + 1;
  let type: SlotType = s.pattern[(seq - 1) % s.pattern.length];
  const base = {
    seq,
    signature: s.signature,
    recentOriginal: store.recentTitles("Original", 15),
    recentProject: store.recentTitles("Project", 15),
  };

  if (type === "rss") {
    const items = (await fetchAll(store.listSources())).filter((it) => !store.isPosted(it.id)).slice(0, 6);
    if (items.length > 0) {
      return {
        ...base,
        type,
        postType: null,
        rss: items.map((it) => ({
          id: it.id,
          source: it.source,
          title: it.title,
          link: it.link,
          summary: it.summary,
          imageUrl: it.imageUrl ?? null,
        })),
        project: null,
      };
    }
    type = "original"; // RSS bo'sh — avtomatik rejimdagidek originalga tushadi
  }

  if (type === "project") {
    const projects = store.listProjects();
    if (projects.length > 0) {
      const p = projects[store.countBySource("Project") % projects.length];
      return { ...base, type, postType: null, rss: [], project: p };
    }
    type = "original";
  }

  return { ...base, type, postType: POST_TYPES[seq % POST_TYPES.length], rss: [], project: null };
}

export interface ManualPost {
  /** digest — kunlik yangiliklar jamlanmasi: body tayyor HTML (faqat <b>, <i>, <a href>), navbatga ta'sir qilmaydi. */
  kind: SlotType | "digest";
  /** digest: bir kunda bir marta; qayta chiqarish kerak bo'lsa true. */
  force?: boolean;
  /** rss: tanlangan elementning id'si (eksportdagi) — qayta chiqmasligi uchun belgilanadi. */
  itemId?: string;
  source?: string;
  title: string;
  body: string;
  hashtags: string[];
  link?: { url: string; label: string };
  imageUrl?: string;
}

function tashkentDate(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tashkent" }).format(new Date());
}

/** Tayyor kanal xabari: matn (HTML), rasm, belgilash ma'lumoti. */
export interface RenderedPost {
  text: string;
  imageUrl: string | null;
  markId: string;
  source: string;
  title: string;
  /** true — navbat (seq) suriladi; jamlanma uchun false. */
  advanceSeq: boolean;
}

/** Postni kanal formatiga keltiradi (imzo, hashtag, havola) — yubormaydi va belgilamaydi. */
export function channelRender(store: StateStore, p: ManualPost): RenderedPost {
  if (!p.title?.trim() || !p.body?.trim()) throw new Error("title va body bo'sh bo'lmasin");
  if (/[Ѐ-ӿ]/.test(`${p.title} ${p.body}`)) throw new Error("Matnda kirill harflari bor — faqat lotin");
  const s = effective(store);
  if (p.kind === "digest") {
    const day = tashkentDate();
    const markId = `digest:${day}`;
    if (store.isPosted(markId) && !p.force) throw new Error(`Bugungi (${day}) jamlanma allaqachon chiqqan`);
    const body = p.body.trim();
    const tags = body.match(/<\/?[a-z][^>]*>/gi) ?? [];
    const bad = tags.filter((t) => !/^<\/?(b|i)>$|^<a href="https?:\/\/[^"<>]+">$|^<\/a>$/i.test(t));
    if (bad.length) throw new Error(`Ruxsat etilmagan HTML: ${bad.slice(0, 3).join(" ")}`);
    const hashtags = (p.hashtags ?? [])
      .map((h) => `#${h.replace(/^#/, "").replace(/[^\p{L}\p{N}_]/gu, "")}`)
      .join(" ");
    const parts = [`<b>${escapeHtml(p.title.trim())}</b>`, "", body];
    if (hashtags) parts.push("", hashtags);
    if (s.signature) parts.push("", escapeHtml(s.signature));
    const text = parts.join("\n");
    if (text.length > 4096) throw new Error(`Matn juda uzun (${text.length} > 4096)`);
    return { text, imageUrl: null, markId, source: "Digest", title: p.title.trim(), advanceSeq: false };
  }
  const text = formatMessage(
    { title: p.title.trim(), body: p.body.trim(), hashtags: (p.hashtags ?? []).map((h) => h.replace(/^#/, "")) },
    p.link,
    s.signature
  );
  const markId =
    p.kind === "rss" && p.itemId ? p.itemId : `${p.kind === "project" ? "project" : "original"}:${Date.now()}`;
  const source = p.kind === "rss" ? p.source ?? "RSS" : p.kind === "project" ? "Project" : "Original";
  return { text, imageUrl: p.imageUrl || null, markId, source, title: p.title.trim(), advanceSeq: true };
}

/** Tashqaridan (masalan egasining akkauntidan) chiqarilgan postni belgilaydi va navbatni suradi. */
export function channelMark(store: StateStore, r: RenderedPost, messageId?: number): void {
  if (messageId) store.setSetting("last_message_id", String(messageId));
  if (!store.isPosted(r.markId)) store.markPosted(r.markId, r.source, r.title);
  if (r.advanceSeq) store.setSeq(store.getSeq() + 1);
}

/** Bot orqali chiqarish (eski yo'l): render → publish → belgilash. */
export async function channelPublish(store: StateStore, p: ManualPost): Promise<number | undefined> {
  const r = channelRender(store, p);
  const id = await publish(r.text, r.imageUrl ?? undefined);
  channelMark(store, r, id);
  return id;
}
