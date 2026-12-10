"""Comment-to-DM bot for Instagram (a free, self-hosted take on ManyChat's keyword comments).

Every run: look at your latest reels, find new comments that contain a keyword,
reply publicly ("Check your DMs"), and send the commenter a private DM.
A comment is skipped if your account has already replied to it, so no database is needed.

Env:
  IG_ACCESS_TOKEN  Facebook-login token with instagram_manage_comments + instagram_manage_messages
  IG_USER_ID       your Instagram business account id
  KEYWORDS         optional, comma list (default AUTOMATE,CONTENT,WORKFLOW,LINK)
  DM_TEXT          optional, the DM to send ({name} = their username)
  PUBLIC_REPLY     optional, the public comment reply
  MEDIA_LIMIT      optional, how many recent posts to watch (default 10)
  DRY_RUN=1        only print what would happen
"""
import json, os, sys, time, urllib.parse, urllib.request

API = "https://graph.facebook.com/v21.0"
TOKEN = os.environ["IG_ACCESS_TOKEN"]; ME = os.environ["IG_USER_ID"]
KEYWORDS = [k.strip().lower() for k in os.environ.get("KEYWORDS", "AUTOMATE,CONTENT,WORKFLOW,LINK,BOT,BOARD").split(",") if k.strip()]
# Keyword-specific DMs; any other keyword gets DM_TEXT.
KEYWORD_DMS = {
    "bot": "Hey {name}! Here's the free comment-to-DM bot 🤖\n\nhttps://github.com/Devmbm2/insta-comment-bot\n\nThe README walks you through setup step by step. Stuck anywhere? Just reply here.\n\n— Hamza, Sanwar Technologies",
    "board": "Hey {name}! Here's your free Daily Task Board 🎁\n\nhttps://devmbm2.github.io/daily-task-board/\n\nNo sign-up needed, it opens right in your browser. Questions? Just reply here.\n\n— Hamza, Sanwar Technologies",
}
DM_TEXT = os.environ.get("DM_TEXT") or ("Hey {name}! Thanks for commenting 🙌\n\nHere's the automation I talked about in the reel. "
    "Tell me a little about your business and I'll show you exactly how it would work for you.\n\n— Hamza, Sanwar Technologies")
PUBLIC_REPLY = os.environ.get("PUBLIC_REPLY") or "Sent! Check your DMs 👀"
LIMIT = int(os.environ.get("MEDIA_LIMIT", "10"))
DRY = os.environ.get("DRY_RUN") == "1"
WINDOW = 7 * 24 * 3600 - 3600  # Instagram allows a private reply within 7 days of the comment

def call(method, path, **params):
    params["access_token"] = TOKEN
    url = f"{API}/{path}"
    data = None
    if method == "GET":
        url += "?" + urllib.parse.urlencode(params)
    else:
        data = json.dumps(params).encode()
    req = urllib.request.Request(url, data=data, method=method, headers={"Content-Type": "application/json"})
    try:
        return json.load(urllib.request.urlopen(req, timeout=60))
    except urllib.error.HTTPError as e:
        return {"error": json.loads(e.read().decode() or "{}").get("error", {"message": str(e)})}

def my_username():
    return call("GET", ME, fields="username").get("username", "")

def main():
    me = my_username().lower()
    media = call("GET", f"{ME}/media", fields="id,permalink,timestamp", limit=LIMIT).get("data", [])
    now = time.time(); sent = skipped = 0
    for m in media:
        comments = call("GET", f"{m['id']}/comments", fields="id,text,username,timestamp,replies{username}", limit=50).get("data", [])
        for c in comments:
            text = (c.get("text") or "").lower(); user = (c.get("username") or "")
            if user.lower() == me or not any(__import__("re").search(rf"\b{k}\b", text) for k in KEYWORDS):
                continue
            ts = time.mktime(time.strptime(c["timestamp"][:19], "%Y-%m-%dT%H:%M:%S")) - time.timezone
            if now - ts > WINDOW:
                continue
            replied = any((r.get("username") or "").lower() == me for r in c.get("replies", {}).get("data", []))
            if replied:
                skipped += 1; continue
            print(f"match @{user}: {c['text']!r} on {m['permalink']}")
            if DRY:
                continue
            import re
            hit = next((k for k in KEYWORD_DMS if re.search(rf"\b{k}\b", text)), None)
            body = (KEYWORD_DMS[hit] if hit else DM_TEXT).replace("{name}", user)
            dm = call("POST", f"{ME}/messages", recipient={"comment_id": c["id"]}, message={"text": body})
            if "error" in dm:
                print("  DM failed:", dm["error"].get("message")); continue
            rp = call("POST", f"{c['id']}/replies", message=PUBLIC_REPLY)
            print("  DM sent" + ("" if "error" not in rp else f", public reply failed: {rp['error'].get('message')}"))
            sent += 1
    print(f"done: {sent} sent, {skipped} already handled, {len(media)} posts checked" + (" (dry run)" if DRY else ""))

if __name__ == "__main__":
    main()
