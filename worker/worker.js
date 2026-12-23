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
import QUIZ from "../quizzes.json";
const API = "https://graph.facebook.com/v21.0";

function ruleFor(text) {
  for (const [keys, rule] of Object.entries(RULES)) {
    if (keys.split("|").some(k => new RegExp("(?<![A-Za-z])" + k + "(?![A-Za-z])", "i").test(text || ""))) return rule;
  }
  return null;
}

// Keywords and the DM for each live in ../keywords.json (shared with bot.py).

// Guess reels (../quizzes.json): reply "right" or "wrong" to a comment that names a number.
function quizReply(key, text, name) {
  const q = QUIZ[key];
  if (!q || typeof q !== "object" || !q.answer) return null;
  const m = String(text || "").match(/(?<!\d)([1-9])(?!\d)/);
  if (!m) return null;
  return (m[1] === String(q.answer) ? q.right : q.wrong).replaceAll("{name}", name);
}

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

  // 3) Every 5 minutes (Cloudflare Cron Trigger): reply to YouTube comments that contain a keyword.
  //    YouTube has no comment webhook, and GitHub's scheduled runs were delayed by hours.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(youtube(env));
  },
};

async function youtube(env) {
  if (!env.YT_REFRESH_TOKEN || !env.YT_CLIENT_ID || !env.YT_CLIENT_SECRET) { console.log("youtube: secrets missing"); return; }
  const tok = await (await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: env.YT_CLIENT_ID, client_secret: env.YT_CLIENT_SECRET, refresh_token: env.YT_REFRESH_TOKEN, grant_type: "refresh_token" }),
  })).json();
  if (!tok.access_token) { console.log("youtube: token refresh failed", JSON.stringify(tok)); return; }
  const H = { Authorization: "Bearer " + tok.access_token };
  const get = async (path, q) => (await fetch("https://www.googleapis.com/youtube/v3/" + path + "?" + new URLSearchParams(q), { headers: H })).json();
  const me = (await get("channels", { part: "id", mine: "true" })).items?.[0]?.id;
  if (!me) { console.log("youtube: no channel"); return; }
  const threads = (await get("commentThreads", { part: "snippet,replies", allThreadsRelatedToChannelId: me, maxResults: "50", order: "time" })).items || [];
  let sent = 0;
  for (const th of threads) {
    const top = th.snippet.topLevelComment, sn = top.snippet;
    if (sn.authorChannelId?.value === me) continue;
    const name0 = (sn.authorDisplayName || "").replace(/^@/, "");
    const qr = quizReply("yt:" + (th.snippet.videoId || sn.videoId || ""), sn.textOriginal, name0);
    const rule = ruleFor(sn.textOriginal);
    if (!qr && (!rule || !rule.youtube)) continue;
    let replies = th.replies?.comments || [];
    if ((th.snippet.totalReplyCount || 0) > replies.length) replies = (await get("comments", { part: "snippet", parentId: top.id, maxResults: "100" })).items || [];
    if (replies.some(r => r.snippet.authorChannelId?.value === me)) continue;
    const name = (sn.authorDisplayName || "").replace(/^@/, "");
    const r = await (await fetch("https://www.googleapis.com/youtube/v3/comments?part=snippet", {
      method: "POST", headers: { ...H, "Content-Type": "application/json" },
      body: JSON.stringify({ snippet: { parentId: top.id, textOriginal: qr || rule.youtube.replaceAll("{name}", name) } }),
    })).json();
    console.log(r.error ? "youtube reply failed " + top.id + " " + r.error.message : "youtube replied to @" + name);
    if (!r.error) sent++;
  }
  console.log(`youtube: ${sent} replied, ${threads.length} threads checked`);
}

async function handle(body, env) {
  for (const entry of body.entry || []) {
    for (const change of entry.changes || []) {
      if (change.field !== "comments" && change.field !== "live_comments") continue;
      const v = change.value || {};
      const from = v.from || {};
      if (!v.id || String(from.id) === String(env.IG_USER_ID)) continue; // ignore our own replies
      if (v.parent_id) continue;                                          // only top-level comments
      const qr = quizReply(String(v.media?.id || ""), v.text, from.username || "there");
      if (qr) {
        const r = await post(`${v.id}/replies`, { message: qr }, env);
        console.log("quiz reply to @" + (from.username || "?"), r.error ? "failed: " + r.error.message : "ok");
        continue;
      }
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
