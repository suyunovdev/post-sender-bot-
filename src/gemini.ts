import { GoogleGenAI, Type } from "@google/genai";
import { config } from "./config.js";

const ai = new GoogleGenAI({ apiKey: config.geminiApiKey });

/** Kanal posti — RSS qayta yozish va noldan original uchun umumiy shakl. */
export interface GeneratedPost {
  title: string;
  body: string;
  hashtags: string[];
}

/** Gemini structured output sxemasi — natija har doim shu shaklda bo'ladi. */
const POST_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    title: { type: Type.STRING, description: "Qiziqarli, aniq sarlavha" },
    body: { type: Type.STRING, description: "Asosiy matn" },
    hashtags: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: "3-5 ta hashtag, # belgisisiz",
    },
  },
  required: ["title", "body", "hashtags"],
  propertyOrdering: ["title", "body", "hashtags"],
};

/**
 * Berilgan system + user prompt bo'yicha Gemini'dan {title, body, hashtags}
 * shaklidagi postni oladi. Structured output ishlatilgani uchun natija
 * har doim to'g'ri JSON.
 */
export async function generatePost(opts: {
  system: string;
  user: string;
  maxOutputTokens?: number;
  temperature?: number;
}): Promise<GeneratedPost> {
  const res = await ai.models.generateContent({
    model: config.geminiModel,
    contents: opts.user,
    config: {
      systemInstruction: opts.system,
      responseMimeType: "application/json",
      responseSchema: POST_SCHEMA,
      maxOutputTokens: opts.maxOutputTokens ?? 2000,
      temperature: opts.temperature,
    },
  });

  const text = res.text;
  if (!text) {
    throw new Error("Gemini javobi bo'sh (ehtimol maxOutputTokens yetmadi yoki bloklandi)");
  }

  const parsed = JSON.parse(text) as Partial<GeneratedPost>;
  if (!parsed.title || !parsed.body) {
    throw new Error("Post to'liq emas (title/body yo'q)");
  }
  return {
    title: parsed.title.trim(),
    body: parsed.body.trim(),
    hashtags: (parsed.hashtags ?? []).map((h) => h.replace(/^#/, "").trim()).filter(Boolean),
  };
}

/** Shaxsiy dayjest uchun bitta element — AI'ga beriladigan xom ma'lumot. */
export interface DigestInput {
  i: number;
  source: string;
  title: string;
  snippet: string;
  /** true — shovqinli manba (Google News): faqat muhimlari qoldiriladi. */
  curate: boolean;
}

/** AI natijasi: element o'zbekcha sarlavha va qisqa mazmun bilan, `keep` — yuborilsinmi. */
export interface DigestOutput {
  i: number;
  keep: boolean;
  title: string;
  summary: string;
}

const DIGEST_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    items: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          i: { type: Type.INTEGER, description: "Kirishdagi element raqami" },
          keep: { type: Type.BOOLEAN, description: "Yuborishga arziydimi" },
          title: { type: Type.STRING, description: "O'zbekcha (lotin) qisqa sarlavha" },
          summary: { type: Type.STRING, description: "O'zbekcha 1-2 gaplik mazmun" },
        },
        required: ["i", "keep", "title", "summary"],
        propertyOrdering: ["i", "keep", "title", "summary"],
      },
    },
    ideas: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: "Startaplarimiz uchun 0-3 ta aniq, amaliy g'oya (o'zbekcha)",
    },
  },
  required: ["items", "ideas"],
  propertyOrdering: ["items", "ideas"],
};

function digestSystem(context: string): string {
  return `Sen sun'iy intellekt yangiliklari muharriri va startaplar uchun strategik maslahatchisan.
Asosiy mavzu: sun'iy intellekt va uning kelajagi.

1) items: har bir element uchun o'zbek tilida (faqat lotin yozuvi) qisqa sarlavha va 1-2 gaplik aniq mazmun
yoz: nima bo'ldi va nega muhim. Model, kompaniya, mahsulot nomlari va raqamlarni asl holicha qoldir, o'ylab
topma, faqat berilgan matnga tayan. curate=true elementlarda faqat sun'iy intellekt, texnologiya kelajagi yoki
katta texnologik qarorlarga oid muhimlarini qoldir (yangi model, mahsulot, tadqiqot, investitsiya, AI haqida
muhim bayonot); g'iybat, siyosat, sport, shaxsiy janjal va takrorlarni keep=false qil; bir voqea haqidagi bir
nechta maqoladan bittasini qoldir. curate=false elementlar doim keep=true.

2) ideas: shu yangiliklardan kelib chiqib, quyidagi startaplarimiz uchun 0-3 ta aniq, amaliy g'oya yoz —
qaysi yangi imkoniyat, vosita yoki modeldan qanday foydalansak bo'ladi, nimani sinab ko'rish kerak.
Har g'oya 1-2 gap, qaysi loyihaga tegishli ekanini boshida ayt. Umumiy gaplar emas, aniq qadam bo'lsin.
Yangiliklarda foydali narsa bo'lmasa — bo'sh ro'yxat.
Startaplarimiz: ${context}`;
}

/** Dayjest elementlarini bitta chaqiruvda o'zbekchaga xulosa qiladi va shovqinni saralaydi. */
export async function summarizeDigest(
  items: DigestInput[]
): Promise<{ items: DigestOutput[]; ideas: string[] }> {
  const res = await ai.models.generateContent({
    model: config.geminiModel,
    contents: JSON.stringify(items),
    config: {
      systemInstruction: digestSystem(config.digestContext),
      responseMimeType: "application/json",
      responseSchema: DIGEST_SCHEMA,
      maxOutputTokens: 8000,
      temperature: 0.3,
    },
  });
  const text = res.text;
  if (!text) throw new Error("Gemini dayjest javobi bo'sh");
  const parsed = JSON.parse(text) as { items?: DigestOutput[]; ideas?: string[] };
  return {
    items: (parsed.items ?? []).filter((x) => typeof x.i === "number" && x.title && x.summary !== undefined),
    ideas: (parsed.ideas ?? []).map((x) => x.trim()).filter(Boolean).slice(0, 3),
  };
}
