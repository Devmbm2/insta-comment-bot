/**
 * Instant comment-to-DM webhook for Instagram (Cloudflare Worker, free plan).
 *
 * Instagram calls this URL the moment someone comments. If the comment contains a keyword,
 * the worker sends the commenter a private DM and replies publicly "Sent! Check your DMs".
 *
 * Secrets / vars (Cloudflare dashboard -> Worker -> Settings -> Variables and Secrets):
 *   IG_ACCESS_TOKEN  (secret)  same token used for posting
 *   IG_USER_ID       (var)     17841455588903425
 *   VERIFY_TOKEN     (secret)  any word you choose; type the same word into Meta's webhook setup
 *   APP_SECRET       (secret, optional) Meta app secret, to reject fake calls
 *   KEYWORDS, DM_TEXT, PUBLIC_REPLY (optional vars)
 */
const API = "https://graph.facebook.com/v21.0";

// Keyword-specific DMs. Any other keyword gets DEFAULT_DM (or the DM_TEXT variable).
const KEYWORD_DMS = {
  bot: "Hey {name}! Here's the free comment-to-DM bot 🤖\n\nhttps://github.com/Devmbm2/insta-comment-bot\n\nThe README walks you through setup step by step. Stuck anywhere? Just reply here.\n\n— Hamza, Sanwar Technologies",
  board: "Hey {name}! Here's your free Daily Task Board 🎁\n\nhttps://devmbm2.github.io/daily-task-board/\n\nNo sign-up needed, it opens right in your browser. Questions? Just reply here.\n\n— Hamza, Sanwar Technologies",
};

const DEFAULT_DM =
  "Hey {name}! Thanks for commenting 🙌\n\nHere's the automation I talked about in the reel. " +
  "Tell me a little about your business and I'll show you exactly how it would work for you.\n\n— Hamza, Sanwar Technologies";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // 1) Meta checks the URL once when you save the webhook
    if (request.method === "GET") {
      if (url.searchParams.get("hub.mode") === "subscribe" &&
          url.searchParams.get("hub.verify_token") === env.VERIFY_TOKEN) {
        return new Response(url.searchParams.get("hub.challenge") || "", { status: 200 });
      }
      return new Response("comment bot is running", { status: 200 });
    }
    if (request.method !== "POST") return new Response("ok");

    // 2) New comment notifications
    const raw = await request.text();
    if (env.APP_SECRET && !(await validSignature(raw, request.headers.get("x-hub-signature-256"), env.APP_SECRET))) {
      return new Response("bad signature", { status: 401 });
    }
    let body;
    try { body = JSON.parse(raw); } catch { return new Response("ok"); }

    // answer Meta straight away, do the work in the background
    ctx.waitUntil(handle(body, env));
    return new Response("EVENT_RECEIVED", { status: 200 });
  },
};

async function handle(body, env) {
  const keywords = (env.KEYWORDS || "AUTOMATE,CONTENT,WORKFLOW,LINK,BOT,BOARD")
    .split(",").map(k => k.trim().toLowerCase()).filter(Boolean);
  for (const entry of body.entry || []) {
    for (const change of entry.changes || []) {
      if (change.field !== "comments" && change.field !== "live_comments") continue;
      const v = change.value || {};
      const text = (v.text || "").toLowerCase();
      const from = v.from || {};
      if (!v.id || String(from.id) === String(env.IG_USER_ID)) continue; // ignore our own replies
      if (v.parent_id) continue;                                          // only top-level comments
      if (!keywords.some(k => new RegExp("\\b" + k + "\\b", "i").test(text))) continue;

      const name = from.username || "there";
      const hit = Object.keys(KEYWORD_DMS).find(k => new RegExp("\\b" + k + "\\b", "i").test(text));
      const dmText = (hit ? KEYWORD_DMS[hit] : (env.DM_TEXT || DEFAULT_DM)).replaceAll("{name}", name);
      const dm = await post(`${env.IG_USER_ID}/messages`, {
        recipient: { comment_id: v.id }, message: { text: dmText },
      }, env);
      if (dm.error) { console.log("DM failed", v.id, dm.error.message); continue; } // already answered, or too old
      const rp = await post(`${v.id}/replies`, { message: env.PUBLIC_REPLY || "Sent! Check your DMs 👀" }, env);
      console.log("DM sent to @" + name, rp.error ? "(public reply failed: " + rp.error.message + ")" : "");
    }
  }
}

async function post(path, payload, env) {
  const r = await fetch(`${API}/${path}?access_token=${encodeURIComponent(env.IG_ACCESS_TOKEN)}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
  });
  try { return await r.json(); } catch { return { error: { message: "HTTP " + r.status } }; }
}

async function validSignature(raw, header, secret) {
  if (!header || !header.startsWith("sha256=")) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(raw));
  const hex = [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, "0")).join("");
  return hex === header.slice(7);
}
