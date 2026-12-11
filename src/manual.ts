import type { StateStore } from "./db.js";
import { fetchAll } from "./rss.js";
import { formatMessage, publish } from "./telegram.js";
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
  kind: SlotType;
  /** rss: tanlangan elementning id'si (eksportdagi) — qayta chiqmasligi uchun belgilanadi. */
  itemId?: string;
  source?: string;
  title: string;
  body: string;
  hashtags: string[];
  link?: { url: string; label: string };
  imageUrl?: string;
}

export async function channelPublish(store: StateStore, p: ManualPost): Promise<number | undefined> {
  if (!p.title?.trim() || !p.body?.trim()) throw new Error("title va body bo'sh bo'lmasin");
  if (/[Ѐ-ӿ]/.test(`${p.title} ${p.body}`)) throw new Error("Matnda kirill harflari bor — faqat lotin");
  const s = effective(store);
  const text = formatMessage(
    { title: p.title.trim(), body: p.body.trim(), hashtags: (p.hashtags ?? []).map((h) => h.replace(/^#/, "")) },
    p.link,
    s.signature
  );
  const id = await publish(text, p.imageUrl || undefined);
  if (id) store.setSetting("last_message_id", String(id));
  const markId =
    p.kind === "rss" && p.itemId ? p.itemId : `${p.kind === "project" ? "project" : "original"}:${Date.now()}`;
  const source = p.kind === "rss" ? p.source ?? "RSS" : p.kind === "project" ? "Project" : "Original";
  store.markPosted(markId, source, p.title.trim());
  store.setSeq(store.getSeq() + 1);
  return id;
}
