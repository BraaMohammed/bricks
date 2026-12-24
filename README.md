


# Bricks 🧱

> Bricks is the open-source Clay.com alternative for lead enrichment, cold email and outreach automation, running entirely on your own machine. No credits, no subscriptions, no data leaving your computer.


https://github.com/user-attachments/assets/f6c35e6b-27b9-49b7-8903-c6c340203fb7


Most data enrichment platforms charge $200–400/month in base fees, then charge again per enrichment run in their own credit system. You also hand over your entire lead list to a cloud server just to run what is essentially a web search and an AI call.

Bricks runs the same workflows — web scraping, AI agents, browser automation, data synthesis — entirely on your own machine, using your own API keys at wholesale prices. Or run local models via Ollama for $0.

---

## What It Does

### Autonomous Web Research Agent
Give a column an instruction: *"Find this company's most recent funding round and who led it."*

Bricks spins up a search agent that creates queries, hits the `/api/search` and `/api/reader` backend endpoints, reads the parsed markdown of the pages, and writes the answer directly into your cell. It keeps searching until it finds something concrete.

### AI Email Finder
No third-party email tool needed. The agent takes the lead's data, systematically generates likely email patterns, then validates each one through an enrichment waterfall of validation APIs (Hunter → MillionVerifier → QuickEmailVerification). It returns only confirmed, deliverable emails.

Using the free tiers of the validation stack, you can find and verify roughly 2,000–3,000 emails/month at $0.

### Provider Mode
A table column can call your configured data providers directly — no LLM required. Provider Mode offers four options: **Find People**, **Find Email**, **Find Phone Number**, and **Verify Email**. Each option is a server-side waterfall route (`/api/find-people`, `/api/find-email`, `/api/find-phone`, `/api/validate-email`) that reads provider keys from the backend `.env.local`, so keys stay off the browser. Icypeas powers the email search, phone search, and people search routes; Tomba is an optional last-resort fallback for email search, phone search, and email verification when both `TOMBA_API_KEY` and `TOMBA_SECRET_KEY` are set (Tomba has no people search). The validate-email waterfall includes Icypeas and Tomba verification alongside the existing validation providers.

The frontend asks `GET /api/provider-tools` which options are available and only offers those as agent tools. An option is available when its `FIND_PEOPLE_ENABLED` / `FIND_EMAIL_ENABLED` / `FIND_PHONE_ENABLED` / `VERIFY_EMAIL_ENABLED` flag is enabled (default `true`) and at least one provider key for that route is set.

Provider Mode is deterministic (no AI ranking). Find People filters include Job title, Company, Company domain, Company LinkedIn / ID, Location, Keyword, and optional Advanced Query JSON; it always returns one most-relevant lead per row as normalized plain text (`Name — Headline`, `Company: ...`, `Location: ...`, `LinkedIn: ...`), never JSON. Find Email outputs each candidate as `email + status` using normalized statuses (`verified`, `catch_all`, `risky`, `invalid`, `unknown`).

### Dual-Agent Outreach System
Standard AI outreach tools use a single prompt and return a draft. This is different.

Two agents run in a loop:
1. **Writer agent** — receives the lead data and your prompt, writes a message
2. **Prospect agent** — receives the lead data and role-plays as that specific lead, reads the message, and critiques it

They loop — writer revises, prospect reviews — until the prospect agent approves the message. The result is outreach that has been pressure-tested against the actual persona before it ever reaches your clipboard.

You can run the writer on OpenAI and the prospect on a free local Ollama model to keep costs down.

### Built-in Puppeteer Stealth Engine
Sites that block standard APIs, require JavaScript rendering, or serve different content to known scraper IPs are handled by a local Puppeteer instance running from your own machine with your own IP.

The browser pool includes stealth plugins, smart queueing, connection pooling, and human-like delays. It blocks 30+ analytics/tracker domains at the network layer so `networkidle2` doesn't hang on background requests. No scraping API subscription needed.

### Unified Formula Editor
Every column is programmable. Click a column header to open the Formula Editor, which supports:
- Raw JavaScript (data cleaning, formatting, transformation)
- Direct AI prompts
- Puppeteer script mapping
- Autonomous web search agents
- AI email finder
- Provider Mode (find people, find email, find phone number, verify email)
- Firecrawl integrations

### Ollama Compatible — Almost 100% Free
Plug in any local model (Qwen, DeepSeek, Llama) via Ollama and run AI columns for $0. For search and scraping fallbacks, Bricks stacks 6 free-tier services with automatic failover — when one runs out of credits, it moves to the next automatically.

### Free AI Waterfall Gateway
The backend ships an OpenAI-compatible gateway at `/api/ai/v1` that waterfalls every chat completion across 6 free-tier inference providers — Ollama → Nvidia NIM → Cloudflare → OpenRouter → Google AI Studio → Groq — until one succeeds.

Rate-limited or failing providers are automatically cooled down and skipped, and each provider's exact model IDs are mapped for you (`llama-3.1-8b`, `gpt-oss-120b`, `kimi-k2.6`, `glm-5.2`, `deepseek-v4-pro`, …). Point any OpenAI SDK at `http://localhost:3000/api/ai/v1` and get inference at $0 — no code changes needed.

---

## Bring Your Own Keys

Bricks doesn't mark up API costs. You connect directly:

- **Groq Cloud** — fast, cheap inference on Llama models
- **OpenAI / Google Gemini** — plug in your own key, pay provider prices directly
- **Local Ollama** — run models like DeepSeek R1 or Qwen locally, no API cost, data stays on your machine
- **Free-tier gateway providers** — Nvidia NIM, OpenRouter, Cloudflare AI Workers, and Google AI Studio all have usable free tiers; the backend's AI waterfall chains them together so one exhausted quota never stops a run

---

## Getting Started

> **The frontend is already deployed** at **[https://usebricks.xyz/](https://usebricks.xyz/)** — you still need to clone the repo and run the backend API locally, but you do **not** need to run the Vite dev server for the frontend.

**Prerequisites:** Node.js 18+ and `npm`

### 1. Clone the repo
```bash
git clone https://github.com/BraaMohammed/bricks.git
cd bricks
```

> **Rather not do it by hand?** Open this folder in Claude Code, Codex, Cursor or any agent that reads `AGENTS.md` and `docs/INSTALLATION.md`, and say *"set bricks up for me"*. It checks Node, installs the API, writes your `.env.local`, starts it, and proves the API is up before it tells you it's done.

### 2. Start the Backend API
```bash
cd api/bricks-api
npm install

# Create your env file (full template with comments):
cp .env.example .env.local
# Minimum needed: SERPER_API_KEY or TAVILY_API_KEY for web search
# If neither is set, falls back to free DuckDuckGo scraping automatically
# Using https://usebricks.xyz/? You must also allow it, see below

npm run dev
# API runs at http://localhost:3000
```

> **Optional — run the frontend locally:** If you want to develop or self-host the UI, run `npm install && npm run dev` from the repo root. The UI will be at `http://localhost:8080`.

### Allow the sites that may call your API

The API can run code on your computer (`/api/puppeteer`), so it only answers callers it trusts. By default that is the local UI, `http://localhost:8080` and `http://127.0.0.1:8080`. No website is allowed until you add it to `api/bricks-api/.env.local`:

```bash
# Comma-separated, exact origins (scheme + host + port). No wildcards.
BRICKS_ALLOWED_ORIGINS=https://usebricks.xyz,http://localhost:5173
```

Restart the API after changing it.

> ⚠️ **You own this risk.** Every origin in this list can run any code on your computer. Anyone who controls or compromises that site can too.

Scripts, `curl` and SDKs send no `Origin` header and are refused; send an allowed one, for example `Origin: http://localhost:8080`. The API also listens on `127.0.0.1` only, so other devices on your network cannot reach it.

### 3. Configure AI
1. Open **[https://usebricks.xyz/](https://usebricks.xyz/)** (or `http://localhost:8080` if running locally)
2. Click the **Settings gear**
3. Add your API keys (OpenAI, Gemini, Groq) or set your local Ollama URL (`http://localhost:11434`)
4. Upload a CSV and start enriching

---

## Required Browser Setup

Because the UI is served from `https://usebricks.xyz` (a public HTTPS page) and the backend API runs on your local machine, Chromium-based browsers (Chrome, Edge, Brave) will block those requests by default. **This affects every feature** — web search, the reader, Puppeteer, the email finder, and Ollama.

### Step 1 — Bypass Chrome's Local Network Block *(required for everything)*

1. Paste this URL into your browser's address bar:
   ```
   chrome://flags/#local-network-access-check
   ```
2. Change the highlighted setting to **Disabled**.
3. Click the **Relaunch** button at the bottom of the browser.

### Step 2 — Allow Cross-Origin Requests in Ollama *(only if using Ollama)*

If you want to use a local Ollama model, you also need to tell Ollama it is allowed to accept requests from Bricks.

**Windows** — open CMD and run:
```cmd
setx OLLAMA_ORIGINS "*"
```

**Mac / Linux:**
```bash
export OLLAMA_ORIGINS="*"
```

> ⚠️ **Critical:** You must completely quit Ollama from your system tray / menu bar and restart it for this change to take effect.

Once both steps are done, select **Ollama** in the Bricks settings and it will instantly connect.

---

## Tech Stack

**Frontend (`/src`)**
- React 18 + Vite
- Zustand — column config and API key state
- Tailwind CSS + shadcn/ui — data table and config panels

**Backend API (`/api/bricks-api`)**
- Next.js 15 App Router
- Custom Puppeteer browser pool with memory management and queue system
- Vercel AI SDK Core — structured generation, tool calling, streaming across providers

---

## FAQ

### What is the best open source alternative to Clay.com?

Bricks. It's a self-hosted table for data enrichment — every column runs an AI prompt, a web search agent, a Puppeteer script, or a JavaScript formula. It runs locally, with your own API keys or a local model.

### Is there a self-hosted Clay alternative?

Yes. Bricks runs entirely on your machine: the table, the search, the scraping, the email finder and the email verification. Nothing goes to a server you don't control.

### Can I enrich a CSV without Clay credits?

Yes. Bricks has no credit system. You upload a CSV, add columns, and pay only your own provider bills — or nothing at all if you run models through Ollama.

### Does Bricks work with local models?

Yes. Ollama, plus any OpenAI-compatible endpoint, plus free-tier providers. The backend ships an OpenAI-compatible gateway at `/api/ai/v1`, so any OpenAI SDK can point at it.

### How is Bricks different from Clay?

Clay is hosted and charges per credit. Bricks is local and charges nothing — you bring keys or a local model. Same idea of column-based enrichment, on your own machine.

### Is Bricks free?

The software is free and open source. You pay only for the API keys you choose to use, and free tiers or Ollama bring that to $0.

### What do I need to run Bricks?

Node 18+ and npm, and about five minutes. Search and scraping work with no keys at all; adding a model key or Ollama turns on the AI columns.

---

## ⚠️ Disclaimer — Responsible Use

Bricks is provided **as-is, for lawful and ethical purposes only**.

You are solely responsible for how you use this software. The authors and contributors **accept no legal or ethical accountability** for your actions, and we **do not endorse or recommend** using Bricks for any activity that is unethical, unlawful, or in violation of agreements you have accepted — including, but not limited to:

- **Breaking the Terms of Service** of websites, APIs, or data providers you agreed to
- Scraping or collecting data you are not authorized to access
- Sending unsolicited communications in violation of anti-spam laws (CAN-SPAM, GDPR, etc.)
- Any form of harassment, deception, fraud, or privacy violation

By using Bricks, you accept full responsibility for complying with all applicable laws, regulations, and contractual obligations in your jurisdiction. If you are unsure whether a use case is permitted, don't do it.

---

## Contributing

Open issues, pull requests, and forks are welcome. If you hit a site the Puppeteer engine can't handle, or find a case where the email finder breaks, open an issue with the details.

---

*Bricks — your data, your machine, your keys.*

## License

Bricks is [AGPL-3.0](LICENSE). Use it, self-host it, modify it — free, forever. If you run it as a network service, you must release your modified source (that's what keeps the alternative actually open).
