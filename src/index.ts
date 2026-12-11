import { config, SOURCES } from "./config.js";
import { StateStore } from "./db.js";
import { PROJECTS } from "./projects.js";
import { runOnce } from "./poster.js";
import { checkAccess } from "./telegram.js";
import { notifyAdmins } from "./alerts.js";
import { runDigest, exportDigest } from "./digest.js";
import { channelExport, channelPublish, channelRender, channelMark, type ManualPost, type RenderedPost } from "./manual.js";

/**
 * CLI (qo'lda ishlatish uchun). Doimiy xizmat: `node dist/service.js`.
 *   node dist/index.js --healthcheck   → bot+kanal ulanishini tekshirish
 *   node dist/index.js --once          → hoziroq bir ish (post qo'yadi)
 */
async function main(): Promise<void> {
  const args = process.argv.slice(2);

  // systemd OnFailure yoki qo'lda: adminga ogohlantirish yuborib chiqadi.
  if (args[0] === "--alert") {
    const msg = args.slice(1).join(" ") || "🔴 tg-news-bot ogohlantirish";
    await notifyAdmins(msg);
    return;
  }

  if (args.includes("--healthcheck")) {
    await checkAccess();
    console.log("[healthcheck] Bot va kanal ulanishi OK ✅");
    return;
  }

  // Kanalni tashqi agent yuritadi: navbatdagi slot materiali (JSON) / tayyor postni chiqarish (stdin JSON)
  if (
    args.includes("--channel-export") ||
    args.includes("--channel-publish") ||
    args.includes("--channel-render") ||
    args.includes("--channel-mark")
  ) {
    const store = new StateStore(config.dbPath);
    store.seedIfEmpty(SOURCES, PROJECTS);
    try {
      if (args.includes("--channel-export")) {
        console.log(JSON.stringify(await channelExport(store)));
      } else {
        const chunks: Buffer[] = [];
        for await (const c of process.stdin) chunks.push(c as Buffer);
        const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (args.includes("--channel-render")) {
          // Egasining akkauntidan yuborish uchun: tayyor matn + belgilash ma'lumoti (hech narsa yozilmaydi)
          console.log(JSON.stringify(channelRender(store, input as ManualPost)));
        } else if (args.includes("--channel-mark")) {
          // {rendered: RenderedPost, messageId}: tashqarida chiqarilgan postni belgilash
          const { rendered, messageId } = input as { rendered: RenderedPost; messageId?: number };
          channelMark(store, rendered, messageId);
          console.log(`[channel] ✅ belgilandi (${rendered.markId}), navbat=${store.getSeq()}`);
        } else {
          const id = await channelPublish(store, input as ManualPost);
          console.log(`[channel] ✅ chiqdi, message_id=${id ?? "?"}, navbat=${store.getSeq()}`);
        }
      }
    } finally {
      store.close();
    }
    return;
  }

  // Dayjest eksporti (AI'siz): yangi elementlar JSON qilib stdout'ga, "ko'rildi" deb belgilanadi
  if (args.includes("--digest-export")) {
    const store = new StateStore(config.dbPath);
    try {
      console.log(JSON.stringify(await exportDigest(store)));
    } finally {
      store.close();
    }
    return;
  }

  // Shaxsiy dayjest: --digest (hoziroq bir ish), --digest-test (har manbadan eng yangi 1 ta, belgilamaydi)
  if (args.includes("--digest") || args.includes("--digest-test")) {
    const store = new StateStore(config.dbPath);
    try {
      const r = await runDigest(store, { test: args.includes("--digest-test") });
      console.log(
        `[digest] yangi ${r.fresh}, yuborildi ${r.sent}, saralandi ${r.skipped}` +
          (r.seeded.length ? `, birinchi o'qish: ${r.seeded.join(", ")}` : "")
      );
    } finally {
      store.close();
    }
    return;
  }

  if (args.includes("--once")) {
    const store = new StateStore(config.dbPath);
    store.seedIfEmpty(SOURCES, PROJECTS);
    try {
      const r = await runOnce(store);
      console.log(r.lines.join("\n"));
      console.log(`[once] Yakun: ${r.sent} ta post.`);
    } finally {
      store.close();
    }
    return;
  }

  console.log(`Foydalanish:
  node dist/service.js               # doimiy xizmat (rejalashtiruvchi + admin-bot)
  node dist/index.js --healthcheck   # bot+kanal ulanishini tekshirish
  node dist/index.js --once          # hoziroq bir marta post qo'yish
  node dist/index.js --digest        # shaxsiy dayjest: hoziroq bir ish
  node dist/index.js --digest-test   # dayjest formatini sinash (har manbadan 1 ta, belgilamaydi)
  node dist/index.js --digest-export # yangi elementlar JSON (AI'siz, xulosani tashqi agent qiladi)
  node dist/index.js --channel-export   # kanal: navbatdagi slot materiali (JSON)
  node dist/index.js --channel-publish  # kanal: stdin'dagi tayyor post JSON'ini bot orqali chiqarish
  node dist/index.js --channel-render   # kanal: post JSON → tayyor matn (egasining akkauntidan yuborish uchun)
  node dist/index.js --channel-mark     # kanal: {rendered, messageId} — tashqarida chiqqan postni belgilash`);
}

main()
  // CLI bir martalik: ochiq qolgan HTTP ulanishlar (keep-alive) jarayonni ushlab turmasin.
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[fatal]", (err as Error).message);
    process.exit(1);
  });
