# Notion ↔ Google Calendar — Real-Time 2-Way Sync

A Node.js service that keeps a Notion database and a Google Calendar in sync in **real time** using webhooks and push notifications — no polling required.

---

## How it works

| Direction | Trigger | Mechanism |
|---|---|---|
| Notion → GCal | Page created / updated / deleted | Notion webhook (HTTP POST to your server) |
| GCal → Notion | Event created / updated / deleted | Google Calendar Push Notifications (`events.watch`) |

Changes are detected within seconds of being made. A **SQLite database** records every sync operation and all errors for auditing.

**Loop prevention:** When this service writes to one system (e.g. creating a GCal event because a Notion page was edited), the resulting change notification from the destination system is suppressed using short-lived sync locks.

**Conflict resolution:** Most-recent edit wins. If both sides have changed since the last sync, the one with the newer timestamp takes precedence.

---

## Prerequisites

- Node.js 18+
- A **Notion integration** with access to your database
- A **Google Cloud project** with the Calendar API enabled

---

## Setup

### 1 — Clone and install

```bash
cp .env.example .env
npm install
```

---

### 2 — Notion integration

1. Go to **https://www.notion.so/my-integrations** → **New integration**
2. Give it a name (e.g. *Calendar Sync*) and select your workspace
3. Under **Capabilities**, enable: Read content, Update content, Insert content
4. Copy the **Internal Integration Token** → paste it into `.env` as `NOTION_TOKEN`
5. Open your Notion database → click **⋯** (top right) → **Connections** → add your integration
6. Copy the database ID from the URL:
   ```
   notion.so/workspace/{DATABASE_ID}?v=...
   ```
   Paste it into `.env` as `NOTION_DATABASE_ID`

> **Property names:** The sync uses standard property names (`Name`, `Date`, `Description`, `Status`, `Tags`). If your database uses different names, update the `NOTION_*_PROPERTY` variables in `.env`.

---

### 3 — Google Calendar OAuth credentials

1. Go to **https://console.cloud.google.com/apis/credentials**
2. Click **Create Credentials → OAuth client ID**
3. Application type: **Web application**
4. Add an authorised redirect URI: `http://localhost:3001/auth/callback`
5. Copy the **Client ID** and **Client Secret** → paste into `.env`

**Enable the API:**
- In Google Cloud Console → APIs & Services → **Enable APIs** → search for *Google Calendar API* → Enable

**Get your refresh token** (run once):
```bash
npm run auth
```
Follow the prompts. Copy the printed `GOOGLE_REFRESH_TOKEN` value into `.env`.

---

### 4 — ngrok (local development)

1. Sign up at **https://ngrok.com** (free tier is fine)
2. Copy your auth token from **https://dashboard.ngrok.com/get-started/your-authtoken**
3. Paste it into `.env` as `NGROK_AUTHTOKEN`
4. Ensure `USE_NGROK=true` in `.env`

> **Moving to the cloud?** Set `USE_NGROK=false` and `PUBLIC_URL=https://your-server.com` instead. The rest of the code is unchanged.

---

### 5 — Start the server

```bash
npm start
# or for development with auto-restart:
npm run dev
```

On startup the server will:
- Open an ngrok tunnel (in dev mode)
- Automatically register a Google Calendar push channel
- Print the **Notion webhook URL** that you need to register manually (see next step)

---

### 6 — Register the Notion webhook (one-time, manual)

Notion does not support programmatic webhook registration — this step is done via their UI.

1. Go to **https://www.notion.so/my-integrations** → select your integration
2. Click **Webhooks** → **Add webhook**
3. Paste the URL printed on startup:
   ```
   https://xxxx.ngrok.io/webhooks/notion
   ```
4. Subscribe to: **page.created**, **page.updated**, **page.deleted**, **page.unarchived**
5. Copy the **webhook secret** shown → paste it into `.env` as `NOTION_WEBHOOK_SECRET`
6. Restart the server: `npm start`

> **Important for local dev:** Your ngrok URL changes every restart (unless you have a paid ngrok plan with a fixed domain). You will need to update the Notion webhook URL each time. With a paid ngrok static domain or cloud deployment, this is a one-time setup.

---

## Environment variables reference

| Variable | Required | Description |
|---|---|---|
| `PORT` | No | Server port (default: 3000) |
| `USE_NGROK` | Yes | `true` for local dev, `false` for cloud |
| `NGROK_AUTHTOKEN` | If ngrok | Your ngrok auth token |
| `PUBLIC_URL` | If no ngrok | Your server's public HTTPS URL |
| `NOTION_TOKEN` | Yes | Notion integration secret |
| `NOTION_DATABASE_ID` | Yes | Target database ID |
| `NOTION_WEBHOOK_SECRET` | Yes | HMAC secret from webhook settings |
| `NOTION_TITLE_PROPERTY` | No | Title property name (default: `Name`) |
| `NOTION_DATE_PROPERTY` | No | Date property name (default: `Date`) |
| `NOTION_DESCRIPTION_PROPERTY` | No | Description property name (default: `Description`) |
| `NOTION_STATUS_PROPERTY` | No | Status property name (default: `Status`) |
| `NOTION_TAGS_PROPERTY` | No | Tags property name (default: `Tags`) |
| `GOOGLE_CLIENT_ID` | Yes | Google OAuth client ID |
| `GOOGLE_CLIENT_SECRET` | Yes | Google OAuth client secret |
| `GOOGLE_REFRESH_TOKEN` | Yes | OAuth refresh token (from `npm run auth`) |
| `GOOGLE_CALENDAR_ID` | No | Calendar ID (default: `primary`) |

---

## Monitoring & logs

The server exposes several endpoints:

| Endpoint | Description |
|---|---|
| `GET /health` | Server health check |
| `GET /logs` | Last 50 sync operations (pass `?limit=N` to change) |
| `GET /logs/errors` | Failed sync operations only |
| `GET /logs/entity/:id` | All log entries for a Notion page ID or GCal event ID |
| `GET /sync-map` | All known Notion ↔ GCal entity mappings |

Log files are also written to `./logs/`:
- `sync.log` — all operations (rotated at 5 MB, 5 files kept)
- `errors.log` — errors only (rotated at 2 MB, 3 files kept)

The SQLite database lives at `./data/sync.db`. You can inspect it directly with any SQLite browser (e.g. [DB Browser for SQLite](https://sqlitebrowser.org)).

---

## Data mapping

| Notion property | Google Calendar field |
|---|---|
| Name (title) | Event summary |
| Date (start + end) | start / end |
| Description (rich text) | description |
| Status (select) | Appended to description |
| Tags (multi-select) | Appended to description |

Events without a **Date** property in Notion are not synced to Google Calendar.

---

## Troubleshooting

**Webhook not receiving events**
- Check that your ngrok URL is reachable: `curl https://xxxx.ngrok.io/health`
- Ensure the Notion webhook subscription shows as **Active** in integration settings
- Verify `NOTION_WEBHOOK_SECRET` matches what Notion shows

**Google Calendar push not working**
- Confirm the Calendar API is enabled in Google Cloud Console
- Check that your OAuth scopes include `https://www.googleapis.com/auth/calendar`
- Look at `/logs/errors` for the specific error message

**Duplicate events appearing**
- This would indicate a sync lock failure. Check `/logs` to trace the sequence of operations and confirm locks are being set

**Refresh token issues**
- Re-run `npm run auth`. If you still don't get a refresh token, revoke app access at https://myaccount.google.com/permissions then try again

---

## Deploying to the cloud

1. Set `USE_NGROK=false` in `.env`
2. Set `PUBLIC_URL=https://your-domain.com`
3. Deploy to Railway, Render, Fly.io, or any Node.js host
4. Update the Notion webhook URL in integration settings to point to your new domain
5. The Google Calendar push channel is re-registered automatically on startup

The `./data/` directory (SQLite database) should be persisted across deployments using a persistent volume if your host supports it.
