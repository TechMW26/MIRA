# MIRA — Multi-Intelligent Responsive Assistant

A conversational, research, vision, and media assistant backed by MIRA and DeepSeek models.

## Features

- **Provider-routed chat** — The server routes web chat through MIRA with DeepSeek Flash as the fallback
- **Automatic internet research** — Deterministic routing plus model-requested live search with citations
- **Chat Interface** — Streaming responses, markdown rendering, syntax-highlighted code
- **Permission-gated Chrome MCP inspection** — Agents can request structured website documentation only after user approval
- **Image Analysis** — Signed-in users can analyze attachments and approved screen captures. MIRA uses GPT-4o mini through its project gateway, or Pollinations when no gateway credential is configured.
- **Image Generation** — MAI-Image-2.7 creates images and edits a reference image through Vercel AI Gateway. FLUX.2 Max handles requests when the gateway model is unavailable to the team or MIRA uses its Pollinations connection. Each saved image records the model that produced it.
- **Project Management** — Organize conversations into projects
- **Authentication** — Email/password registration and login via Firebase
- **Chat History** — Full conversation persistence with Firebase Realtime Database

## Setup

1. Clone the repo and install dependencies:
   ```bash
   npm install
   ```

2. Configure `.env` using `.env.example`.

3. Configure Firebase Realtime Database rules for your environment. Do not use open read/write rules in production.

4. Run the dev server:
   ```bash
   npm run dev
   ```

## Environment Variables

Use these variables locally in `.env` and in Vercel Project Settings -> Environment Variables:

```bash
# Firebase / storage
VITE_FIREBASE_DATABASE_URL=
MIRA_AUTH_SECRET=
BLOB_READ_WRITE_TOKEN=

# Optional web search providers
BRAVE_SEARCH_API_KEY=
GOOGLE_SEARCH_API_KEY=
GOOGLE_SEARCH_CX=

# Pollinations image/video generation, standalone image analysis, and desktop coding fallback (server-side key)
POLLINATIONS_API_KEY=
POLLINATIONS_VIDEO_MODEL=wan-pro
POLLINATIONS_VISION_MODEL=openai

# Image generation and analysis use project OIDC on Vercel. For local gateway access, set a server-side key.
AI_GATEWAY_API_KEY=

# Primary web chat provider (OpenAI-compatible). Falls back to DeepSeek.
MIRA_BASE_URL=
MIRA_OPENAI_BASE_URL=
MIRA_API_TOKEN=
MIRA_CHAT_MODEL=MIRA:latest

# DeepSeek is the web chat fallback and desktop coding/workspace provider.
DEEPSEEK_API_URL=https://api.deepseek.com
DEEPSEEK_AGENT_MODEL=deepseek-v4-pro
DEEPSEEK_CHAT_MODEL=deepseek-v4-flash
DEEPSEEK_API_KEY=
MIRA_DESKTOP_CODING_PROVIDER=deepseek
```

## Deployment (Vercel)

1. Push to GitHub
2. Import into [Vercel](https://vercel.com)
3. Add all variables from the **Environment Variables** section above into Vercel's Environment Variables settings
4. Deploy

## Tech Stack

- **Frontend:** React 19, Vite, Tailwind CSS
- **Backend:** Vercel Serverless Functions (Edge Runtime)
- **Database:** Firebase Realtime Database
- **Auth:** Custom auth via Firebase RTB (SHA-256 hashed passwords)
- **AI:** MIRA (OpenAI-compatible endpoint) for primary chat with DeepSeek Flash as fallback, DeepSeek Pro plus Pollinations for coding workspaces, Vercel AI Gateway for image generation, edits and analysis, and Pollinations for video generation, standalone image analysis and fallback image generation

## Internet Search Orchestration

MIRA uses two complementary search triggers:

1. Deterministic routing for explicit searches, current information, prices, schedules, high-stakes facts, and other clearly time-sensitive requests.
2. A model-driven control signal. When MIRA determines that its existing knowledge is insufficient, it returns:

   ```text
   [MIRA_TOOL: {"name":"web.search","arguments":{"query":"concise standalone query"}}]
   ```

The application intercepts this signal—including when it appears in the provider's reasoning stream—runs `/api/search`, and regenerates the answer with live source snippets. Control signals are removed before responses are rendered, cached, or persisted.

For latest/current requests, the search layer applies provider recency filters, merges dated results, ranks them newest-first, and supplies only the freshest dated cohort to MIRA. Grounding instructions require the answer to state the newest evidence date and ignore older superseded claims.

Run the routing and control-protocol tests with:

```bash
npm test
```

## Chrome MCP Website Inspection

When a user explicitly asks MIRA to inspect, crawl, audit, or document a URL, the model can emit:

```text
[MIRA_TOOL: {"name":"browser.inspect","arguments":{"url":"https://example.com","task":"Document the page structure and source"}}]
```

The app removes this control signal from chat, asks the user for action-time permission, and delegates the request to a connected Chrome MCP host. The host can expose either `window.miraMcp.browser.inspectWebsite(request)` or the `mira:mcp-browser-request` / `mira:mcp-browser-response` event contract and set `window.__MIRA_MCP_BROWSER_CONNECTED__ = true`.

Alternatively, configure `MIRA_BROWSER_MCP_URL`, `MIRA_BROWSER_MCP_TOKEN`, and `MIRA_BROWSER_MCP_TOOL` for a server-side Streamable HTTP MCP gateway. MIRA sends a JSON-RPC `tools/call` request only after the user grants permission.

Returned page structure, accessibility information, links, metadata, and source are normalized into an `MCP CHROME WEBSITE DOCUMENTATION` block before the selected model continues. The legacy scraper panel and `/api/scrape` endpoint are intentionally removed.

### Automatic daily learning

With **Profile → Preferences → Adaptive learning** enabled (the default), new text exchanges in personal chats enter daily review automatically. MIRA checks the saved messages, ownership, completion and sensitivity. For an eligible pair, MIRA Fast evaluates whether the answer is accurate, useful and supported. An unavailable reviewer leaves the pair pending. Passing examples enter that account’s encrypted vector index and can inform future private answers.

Use **Exclude this exchange** under a reply to withdraw it. Exclusions persist across daily runs. Turning off **Adaptive learning** pauses automatic collection and retrieval. Previously approved examples retain their status. Automatic collection starts with new turns, including new turns in existing personal chats. It skips earlier untagged history, shared projects and Talio workplace content.

Vercel calls `/api/run-learning` every 15 minutes to process or resume a daily run per UTC date. The worker uses `CRON_SECRET`, `MIRA_AUTH_SECRET`, `BLOB_READ_WRITE_TOKEN`, the existing Firebase configuration and the server-side `SCRIPT_NINJA_KEY`. Chat can continue while background enrollment or review retries.
