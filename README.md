# Instagram comment-to-DM bot

A free, self-hosted version of ManyChat's "comment a keyword, get a DM" feature, for Sanwar Technologies.

Every 30 minutes GitHub Actions runs `bot.py`, which:
1. reads comments on the 10 most recent posts,
2. finds comments containing a keyword (default `AUTOMATE, CONTENT, WORKFLOW, LINK`),
3. sends the commenter a private DM (Instagram private reply) and replies publicly "Sent! Check your DMs 👀".

A comment the account has already replied to is skipped, so nobody is messaged twice. Instagram only allows a private reply within 7 days of the comment.

## Setup
Settings → Secrets and variables → Actions:
- **Secrets**: `IG_ACCESS_TOKEN`, `IG_USER_ID`
- **Variables** (optional): `KEYWORDS` (comma list), `DM_TEXT` (`{name}` = their username), `PUBLIC_REPLY`

Run it by hand any time: Actions → Comment to DM → Run workflow.

Test locally without sending anything: `DRY_RUN=1 IG_ACCESS_TOKEN=... IG_USER_ID=... python3 bot.py`
