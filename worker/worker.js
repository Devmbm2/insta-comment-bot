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
import RULES from "../keywords.json";
const API = "https://graph.facebook.com/v21.0";

function ruleFor(text) {
  for (const [keys, rule] of Object.entries(RULES)) {
    if (keys.split("|").some(k => new RegExp("(?<![A-Za-z])" + k + "(?![A-Za-z])", "i").test(text || ""))) return rule;
  }
  return null;
}

// Keywords and the DM for each live in ../keywords.json (shared with bot.py).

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
  for (const entry of body.entry || []) {
    for (const change of entry.changes || []) {
      if (change.field !== "comments" && change.field !== "live_comments") continue;
      const v = change.value || {};
      const from = v.from || {};
      if (!v.id || String(from.id) === String(env.IG_USER_ID)) continue; // ignore our own replies
      if (v.parent_id) continue;                                          // only top-level comments
      const rule = ruleFor(v.text);
      if (!rule) continue;

      const name = from.username || "there";
      const dmText = rule.dm.replaceAll("{name}", name);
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
