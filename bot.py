"""Comment-to-DM bot for Instagram (a free, self-hosted take on ManyChat's keyword comments).

Every run: look at your latest reels, find new comments that contain a keyword,
reply publicly ("Check your DMs"), and send the commenter a private DM.
A comment is skipped if your account has already replied to it, so no database is needed.

Env:
  IG_ACCESS_TOKEN  Facebook-login token with instagram_manage_comments + instagram_manage_messages
  IG_USER_ID       your Instagram business account id
  keywords.json    which words trigger a reply, and the Instagram DM / YouTube reply for each
  YT_CLIENT_ID, YT_CLIENT_SECRET, YT_REFRESH_TOKEN  optional: also answer keyword comments on YouTube
  PUBLIC_REPLY     optional, the public comment reply
  MEDIA_LIMIT      optional, how many recent posts to watch (default 10)
  DRY_RUN=1        only print what would happen
"""
import json, os, re, sys, time, urllib.parse, urllib.request

API = "https://graph.facebook.com/v21.0"
TOKEN = os.environ["IG_ACCESS_TOKEN"]; ME = os.environ["IG_USER_ID"]
HERE = os.path.dirname(os.path.abspath(__file__))
# keywords.json: {"KEY1|KEY2": {"dm": "...", "youtube": "..."}}, {name} = the commenter
RULES = json.load(open(os.path.join(HERE, "keywords.json")))

def rule_for(text):
    """The reply rule whose keyword appears as a whole word in the comment (any case), or None."""
    for keys, rule in RULES.items():
        if any(re.search(r"(?<![A-Za-z])" + re.escape(k) + r"(?![A-Za-z])", text or "", re.I) for k in keys.split("|")):
            return rule
    return None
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
            user = (c.get("username") or ""); rule = rule_for(c.get("text"))
            if user.lower() == me or not rule:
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
            body = rule["dm"].replace("{name}", user)
            dm = call("POST", f"{ME}/messages", recipient={"comment_id": c["id"]}, message={"text": body})
            if "error" in dm:
                print("  DM failed:", dm["error"].get("message")); continue
            rp = call("POST", f"{c['id']}/replies", message=PUBLIC_REPLY)
            print("  DM sent" + ("" if "error" not in rp else f", public reply failed: {rp['error'].get('message')}"))
            sent += 1
    print(f"done: {sent} sent, {skipped} already handled, {len(media)} posts checked" + (" (dry run)" if DRY else ""))

# ---------------- YouTube: reply publicly to keyword comments ----------------
def yt_token():
    data = urllib.parse.urlencode({"client_id": os.environ["YT_CLIENT_ID"], "client_secret": os.environ["YT_CLIENT_SECRET"],
                                   "refresh_token": os.environ["YT_REFRESH_TOKEN"], "grant_type": "refresh_token"}).encode()
    return json.load(urllib.request.urlopen(urllib.request.Request("https://oauth2.googleapis.com/token", data), timeout=30))["access_token"]

def yt(method, path, at, body=None, **params):
    url = "https://www.googleapis.com/youtube/v3/" + path + "?" + urllib.parse.urlencode(params)
    req = urllib.request.Request(url, data=json.dumps(body).encode() if body else None, method=method,
                                 headers={"Authorization": "Bearer " + at, "Content-Type": "application/json"})
    try:
        return json.load(urllib.request.urlopen(req, timeout=60))
    except urllib.error.HTTPError as e:
        return {"error": e.read().decode()[:300]}

def youtube():
    if not os.environ.get("YT_REFRESH_TOKEN"):
        return
    at = yt_token()
    me = yt("GET", "channels", at, part="id", mine="true")["items"][0]["id"]
    threads = yt("GET", "commentThreads", at, part="snippet,replies", allThreadsRelatedToChannelId=me, maxResults=50, order="time").get("items", [])
    sent = 0
    for th in threads:
        top = th["snippet"]["topLevelComment"]; sn = top["snippet"]
        if sn.get("authorChannelId", {}).get("value") == me:
            continue
        rule = rule_for(sn.get("textOriginal", ""))
        if not rule:
            continue
        replies = th.get("replies", {}).get("comments", [])
        if th["snippet"].get("totalReplyCount", 0) > len(replies):
            replies = yt("GET", "comments", at, part="snippet", parentId=top["id"], maxResults=100).get("items", [])
        if any(r["snippet"].get("authorChannelId", {}).get("value") == me for r in replies):
            continue
        name = sn.get("authorDisplayName", "").lstrip("@")
        print(f"YouTube match {name}: {sn.get('textOriginal')!r}")
        if DRY:
            continue
        res = yt("POST", "comments", at, {"snippet": {"parentId": top["id"], "textOriginal": rule["youtube"].replace("{name}", name)}}, part="snippet")
        print("  reply failed:", res["error"]) if "error" in res else print("  replied")
        sent += 1
    print(f"youtube done: {sent} replied, {len(threads)} threads checked" + (" (dry run)" if DRY else ""))

if __name__ == "__main__":
    main()
    youtube()
