# Instagram comment-to-DM bot

A free, self-hosted version of ManyChat's "comment a keyword, get a DM" feature, for Sanwar Technologies.

Every 30 minutes GitHub Actions runs `bot.py`, which:
1. reads comments on the 10 most recent posts,
2. finds comments containing a keyword (default `AUTOMATE, CONTENT, WORKFLOW, LINK`),
3. sends the commenter a private DM (Instagram private reply) and replies publicly "Sent! Check your DMs 👀".

A comment the account has already replied to is skipped, so nobody is messaged twice. Instagram only allows a private reply within 7 days of the comment.

## Keywords and messages
`keywords.json` holds every keyword and what gets sent: `dm` is the Instagram DM, `youtube` is the public reply under a YouTube comment (YouTube has no DMs). Keywords match whole words in any case, so "bot" fires but "both" does not. Several keywords can share one reply: `"AUTOMATE|CONTENT"`.

## YouTube
With `YT_CLIENT_ID`, `YT_CLIENT_SECRET` and `YT_REFRESH_TOKEN` set as secrets, each run also replies to keyword comments on your YouTube channel, once per comment.

## Setup
Settings → Secrets and variables → Actions:
- **Secrets**: `IG_ACCESS_TOKEN`, `IG_USER_ID`
- **Variables** (optional): `KEYWORDS` (comma list), `DM_TEXT` (`{name}` = their username), `PUBLIC_REPLY`

Run it by hand any time: Actions → Comment to DM → Run workflow.

Test locally without sending anything: `DRY_RUN=1 IG_ACCESS_TOKEN=... IG_USER_ID=... python3 bot.py`

## Instant mode: webhook (worker/)
`worker/worker.js` is a Cloudflare Worker (free plan). Instagram calls it the moment someone comments,
and it sends the DM and public reply within seconds. The 30-minute GitHub run above stays on as a backup:
it skips any comment the worker already answered.

1. Cloudflare dashboard → Workers & Pages → Create → Worker → name it `insta-comment-bot` → Deploy → Edit code → paste `worker/worker.js` → Deploy.
2. Worker → Settings → Variables and Secrets: `IG_USER_ID` (text) = `17841455588903425`, `IG_ACCESS_TOKEN` (secret), `VERIFY_TOKEN` (secret, any word), optional `APP_SECRET`.
3. Meta app dashboard → Webhooks → object **Instagram** → callback URL = the worker address, verify token = your word → Verify and save → subscribe to **comments**.
