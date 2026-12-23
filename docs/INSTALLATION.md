# Bricks Installation Guide

If you're an agent reading this: get Bricks running for someone who doesn't
want to learn a terminal. Ask one question, wait, do the step yourself, then
ask the next. No walls of commands.

If another file disagrees with this one about installation, this one wins. Tell me so I fix it.

## Facts

Don't guess these. Each is checked in the file named.

| Fact | Value | Where |
|---|---|---|
| hosted ui | https://usebricks.xyz | README.md |
| local ui | http://localhost:8080 | vite.config.ts |
| api base | http://localhost:3000 | src/hooks/useBackendStatus.ts |
| api up-check | GET http://localhost:3000/api/ai/v1/models | src/hooks/useBackendStatus.ts |
| needs | node 18+ and npm, nothing else | README.md |
| api env file | api/bricks-api/.env.local | api/bricks-api/README.md |

Bricks is a spreadsheet where each column runs an operation: ai prompt, web
search agent, puppeteer script, js formula, email finder. the ui (react 18 +
vite) is the shell. the api (next.js 15, port 3000) does the work. no
database, no docker, no python, nothing to build first.

## Before you start

```bash
node -v
npm -v
```

Missing or below v18: stop, send them to the LTS installer on nodejs.org, wait.
Don't install node. v18.x works, but next 15 wants 18.18+, so mention it.

## Step 1 — the repo

Ask: "Do you already have the bricks folder on this computer?"

Yes → cd into it, confirm `api/bricks-api/package.json` exists. No:

```bash
git clone https://github.com/BraaMohammed/bricks.git
cd bricks
```

## Step 2 — pick the UI

Ask: "Hosted UI at usebricks.xyz, or the UI on your own machine?"

Hosted is the normal answer: nothing to install, one browser flag later. Local
is fully offline and needs its own deps and dev server: from the repo root run
`npm install && npm run dev`; the UI runs at `http://localhost:8080`. Remember it.

## Step 3 — install the API

```bash
cd api/bricks-api
npm install
```

Slow: Puppeteer downloads a Chromium build. If that fails, run it once more.

## Step 4 — the env file

```bash
cp .env.example .env.local
```

Then say this in your own words:

> Every line is optional. Keys can also go into the UI settings later and are
> sent per request. The file only matters if you want the backend's own
> pieces — AI waterfall, scraper fallbacks, email checks — keyed up front.

Search uses the first configured key in this chain: `SERPER_API_KEY` →
`TINYFISH_API_KEY` → `EXA_API_KEY` → `TAVILY_API_KEY` → free DuckDuckGo
scraping fallback (slower, throttled).

Never ask for keys in chat or echo one back.

## Step 5 — start the API, prove it's up

```bash
npm run dev
```

Leave it running. From a second shell:

```bash
curl -s -H 'Origin: http://localhost:8080' http://localhost:3000/api/ai/v1/models
```

The API refuses callers without an allowed `Origin`. If they use the hosted UI,
it needs `BRICKS_ALLOWED_ORIGINS=https://usebricks.xyz` in `.env.local` and a
restart. Tell them that site will then be able to run code on their computer,
and add it only if they agree.

JSON with a `data` array means up, even if empty — that just means no AI
provider keys yet. Connection refused means it isn't running; read its output.

## Step 6 — the browser step

Ask which browser they use.

**Hosted UI** → Chrome, Edge, Brave block a public HTTPS page from calling
`http://localhost`. Everything breaks until this is off:

1. Paste `chrome://flags/#local-network-access-check` in the address bar.
2. Set it to **Disabled**.
3. Click **Relaunch**.

Firefox and Safari skip this.

**Local UI** → nothing to do. The API already sends
`Access-Control-Allow-Origin: *`, so 8080 can call 3000 as-is.

Then open the UI. It uses `http://localhost:3000` by default, remembers the
URL under the `backend_api_url` key, and probes 3001 if 3000 is silent.
Offline while the API is running? Hard refresh, then check the URL in settings.

## Step 7 — how AI runs

Click the settings gear. Two routes.

**Their own key** — paste an OpenAI, Gemini or Groq key. It goes to the local
API per request, nothing stored server-side.

**Ollama** — free, local, needs both: `setx OLLAMA_ORIGINS "*"` on Windows
(or `export OLLAMA_ORIGINS="*"` on Mac/Linux), plus the URL
`http://localhost:11434` in the Ollama section.

Then fully quit Ollama from the tray or menu bar and start it again. It reads
that variable at boot, so a running copy ignores it.

Then test one row before the whole column. A broken column over 500 rows burns
credit fast.

## When it breaks

| Symptom | Likely cause | Fix |
|---|---|---|
| UI says offline | API not running, or wrong URL | Curl the up-check, then look at settings |
| Everything fails on the hosted UI | Local network access block | Step 6 |
| Search slow or empty | No search provider key, DuckDuckGo throttled | Add `SERPER_API_KEY` (or TinyFish/Exa/Tavily), restart the API |
| Ollama won't connect | `OLLAMA_ORIGINS` set, Ollama never restarted | Quit it fully, start it again |
| Puppeteer times out | Bundled Chromium missing, or the site wants a real browser | Read the API log, then set `PUPPETEER_BROWSER_PATH` to installed Chrome |
| Cloudflare provider skipped | Account ID typo | Code reads `CLOUDFLARE_ACCOUNT_ID`, falls back to `CLOUDFLARE_ACOUNT_ID` |

## Rules I don't break

- One question at a time. Ask the one that unblocks the next step.
- No command without one short sentence on what it does.
- Never say "that should work now". Run the check, report what came back.
- No keys in chat, commits, or `.env.example`. `.env.local` only, gitignored.
- No `npm run build` as a smoke test. Dev mode is enough.
- Touch nothing but `api/bricks-api/.env.local`. Setup, not refactor.
- When a step here turns out wrong, fix this file before you finish.

## Done means

- The up-check curl returns JSON.
- The UI loads and shows the API connected.
- They know where the settings gear is, and that Ctrl+C stops the API.

Then hand back and stop asking questions.
