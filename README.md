# InduNote AI — Quick, local PDF-friendly editor with AI

InduNote AI is a lightweight, Notion-like block editor built for easy PDF creation and fast local workflows. The editor (single-file `index.html`) runs entirely in your browser; a tiny local proxy (`proxy.js`) enables optional AI features by routing requests to OpenAI, Anthropic, or GitHub Copilot.

![InduNote AI](https://img.shields.io/badge/version-1.0.0-blue) ![Node](https://img.shields.io/badge/node-%3E%3D18-green) ![License](https://img.shields.io/badge/license-MIT-lightgrey)

--

Preview Screenshots of Generated PDF Output:

<p>
  <a href="https://drive.google.com/file/d/1GLKocXeWpyWPFi0d6mB1RmcoSIqlMapP/view?usp=drive_link" target="_blank">
    <img src="Showcase/preview_2.png" alt="Preview 1" style="max-width:48%;height:auto;border-radius:6px;margin-right:8px;border:1px solid #eee;" />
  </a>
  <a href="https://drive.google.com/file/d/1GLKocXeWpyWPFi0d6mB1RmcoSIqlMapP/view?usp=drive_link" target="_blank">
    <img src="Showcase/preview_3.png" alt="Preview 2" style="max-width:48%;height:auto;border-radius:6px;border:1px solid #eee;" />
  </a>
</p>

Demo videos (place real links or files):
- PDF creation video: https://drive.google.com/file/d/1GLKocXeWpyWPFi0d6mB1RmcoSIqlMapP/view?usp=drive_link
- Downloading (Export walkthrough): https://drive.google.com/file/d/1h16yn4iHqxhgzojlNwPyUPaXM60F61d5/view?usp=drive_link
## 📁 Project Files

All project files and assets are available in this [Google Drive folder](https://drive.google.com/drive/folders/1zUDMKJe_5pVFHBzAzNjNW2XZHLS0uwQO?usp=drive_link).


---

## Why I built this

Fed up with application asking money for PDF export and AI features,

I built InduNote AI to make producing clean, **printable PDFs fast**, **simple** and **AI Native**. This project is open-source — the editor is intentionally packed into a single, portable `index.html` so anyone can download it and start authoring without a complex build step. When you want AI help (rewrite, summarize, or insert blocks), start the tiny proxy and the editor will connect to your preferred provider.

Although I would recommend using a **GitHub Copilot** plan(Students) for free using the github auth token. Log in with `gh auth login` and the proxy will call `gh auth token` to get a token for Copilot requests — no manual key management needed.

- with Free Subscription(github student pack): you now create edit and export PDFs with AI assistance for free, use the **gpt-5-mini**, for unlimited usage.
- I hope you guys like and Iterate upon this one to create your own custom editor or add more funtionality to this eg.:
  - Add google drive support
  - Add mermaid rendering support
  - File/Image attachment support 
  - etc. (whatever you desire: beauty of open source)

PS: Do PRs if you add features or make improvements, I would love to see what you build on top of this!

## What you need

- A folder with these two files: [index.html](index.html) and [proxy.js](proxy.js)
- Node.js 18+ installed (required to run the proxy)
- (Optional, recommended) GitHub CLI (`gh`) and a GitHub account with an active Copilot plan — this is the Best way to use Copilot. The proxy will call `gh auth token` to get a token for Copilot requests, so you don't have to manage tokens manually.
- API key(s) for AI providers if you plan to use OpenAI or Anthropic

Notes on authentication:
- Recommended: Install GitHub CLI and run `gh auth login`. The proxy will call `gh auth token` to obtain a token for Copilot (no token file saved).
- Alternatively: create a `.env` file and set `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, or `GH_TOKEN`.

## Quick setup (3 steps)

1) Download the files

   Save `index.html` and `proxy.js` into a folder on your machine.
---

2) Open the editor

   - You can open `index.html` directly from Finder / File Explorer (double-click). The editor works as a static HTML file — no frontend server required for writing content.
---
3) Start the proxy (only required for AI features)

   Make sure Node.js is installed, then in the same folder run:
---

```bash
npm install        # installs dependencies declared in package.json (first-time only)
node proxy.js      # starts the local proxy on 127.0.0.1:3456 by default
```

When the proxy is running you can enable AI features in the editor's Settings and either paste an API key or rely on CLI-based Copilot auth.

### .env (optional)

Copy the example and add keys:

```bash
cp .env.example .env
# edit .env and set OPENAI_API_KEY, ANTHROPIC_API_KEY, or GH_TOKEN
```

You can also enter keys directly in the UI; the proxy does not save keys to disk unless you place them in `.env` yourself.

---

## Architecture & rationale

This project favors a monolithic `index.html` for ease of use:

- Single-file deployment: copy one HTML file and an optional proxy, open it anywhere.
- Offline-first editing: the editor does not require a server to create content — only AI features need the proxy.
- Simple export paths: export to HTML, Markdown, or PDF (multiple page sizes supported) without external tooling.

The proxy (`proxy.js`) runs locally on `127.0.0.1` and normalizes streaming responses from different providers so the frontend receives a consistent token stream. Local proxying avoids CORS issues and keeps your API keys on your machine.

---

## Features (highlights)

- Editing
  - Rich text block editor with headings, paragraphs, lists, todos, toggles, callouts, code blocks, tables, images, bookmarks, and table-of-contents
  - Markdown shortcuts and slash commands for fast composition
  - Drag-and-drop block reordering and block handles
  - Page-level icon and cover image, page width control
  - Undo / redo and autosave to localStorage

- Export / Import
  - Export to HTML, Markdown, PDF (A4, Letter, Legal, etc.)
  - PDF export via html2pdf with configurable page sizes and clean print styling

- AI Integration (optional via proxy)
  - Chat sidebar with streaming tokens (OpenAI, Anthropic, Copilot)
  - Inline `/ai` generation and selection-based transformations (improve, shorten, expand, translate, rewrite)
  - Provider-aware truncation to avoid "request body too large"
  - Option to enter API keys in UI or use server-side `.env` values

- UX & Utility
  - Light / dark themes with system preference detection
  - Keyboard shortcuts for formatting and navigation
  - Simple, modern UI optimized for reading and PDF layout

---

## Using AI (short checklist)

1. Start the proxy (`node proxy.js`).
2. Open Settings in the editor and choose a provider.
3. Provide keys via `.env` or paste them into the UI (or authenticate `gh` for Copilot).
4. Toggle the AI sidebar and ask the assistant to edit or generate blocks.

Tip: If you see a "request body too large" error, choose a larger model or reduce the document context the AI receives (Settings → Max Tokens or clear history in the chat).

---

## Troubleshooting

- Proxy won't start: change the port or ensure Node.js 18+ is installed.
- Editor can't reach proxy: verify proxy is running on `http://localhost:3456` and the proxy status indicator in the top bar shows Connected.
- No API key / 401: supply a key in Settings or in `.env`.
- Rate limits: try a different model or retry after a short wait.

If you'd like, I can add step-by-step screenshots for each stage of setup (placing images into `Showcase/`) or embed the demo videos directly into this README — tell me which screenshots/videos you want included and I will add them.

---

## Contributing

This project is open-source — contributions, fixes, and documentation improvements are welcome. Open a pull request or an issue with any ideas.

----

The proxy starts on **http://localhost:3456**. The editor will auto-detect it.

> **Tip:** You can also enter API keys directly in the editor's Settings panel — no `.env` file needed.

---

## 🏗 Architecture

```
┌─────────────────────────┐
│   Browser (index.html)  │
│                         │
│  Block Editor + AI UI   │
└───────────┬─────────────┘
            │ fetch("http://localhost:3456/v1/chat", {...})
            ▼
┌─────────────────────────┐
│  Node.js Proxy (proxy.js)│
│  Port 3456 (127.0.0.1)  │
└─────┬───────────┬───────┘
      │           │
      ▼           ▼
┌──────────┐ ┌──────────────┐
│  OpenAI  │ │  Anthropic   │
│   API    │ │     API      │
└──────────┘ └──────────────┘
```

- **All editor features work offline** — no proxy needed for writing.
- **AI features require the proxy** to be running.
- The proxy runs on `127.0.0.1` only and never exposes your keys externally.

---

## 🔌 Proxy API Endpoints

### `GET /health`

Health check. Returns:

```json
{
  "status": "ok",
  "version": "1.0.0",
  "timestamp": "2025-01-01T00:00:00.000Z"
}
```

### `POST /v1/chat`

Unified AI chat completion. Supports streaming (SSE) and non-streaming modes.

**Request body:**

```json
{
  "provider": "openai",
  "model": "gpt-4o",
  "apiKey": "sk-...",
  "messages": [
    { "role": "system", "content": "You are a helpful assistant." },
    { "role": "user", "content": "Hello!" }
  ],
  "stream": true,
  "maxTokens": 4096,
  "temperature": 0.7
}
```

| Field         | Type                        | Required | Description                            |
| ------------- | --------------------------- | -------- | -------------------------------------- |
| `provider`    | `"openai"` \| `"anthropic"` | ✅        | AI provider                            |
| `model`       | string                      | ✅        | Model identifier                       |
| `apiKey`      | string \| null              | ❌        | API key (falls back to `.env`)         |
| `messages`    | array                       | ✅        | Chat messages                          |
| `stream`      | boolean                     | ❌        | Enable SSE streaming (default: `true`) |
| `maxTokens`   | number                      | ❌        | Max output tokens (default: `4096`)    |
| `temperature` | number                      | ❌        | Sampling temperature `0`–`2`           |

**Streaming response** (SSE, normalized):

```
data: {"type":"content","text":"Hello"}
data: {"type":"content","text":" there!"}
data: {"type":"done","finishReason":"stop"}
data: [DONE]
```

**Non-streaming response:**

```json
{
  "content": "Hello there!",
  "model": "gpt-4o",
  "provider": "openai",
  "usage": { "inputTokens": 12, "outputTokens": 5 }
}
```

### `POST /v1/models`

List available models for a provider.

**Request body:**

```json
{
  "provider": "openai",
  "apiKey": "sk-..."
}
```

---

## ⌨️ Keyboard Shortcuts

| Shortcut                     | Action                  |
| ---------------------------- | ----------------------- |
| `Ctrl/Cmd + B`               | Bold                    |
| `Ctrl/Cmd + I`               | Italic                  |
| `Ctrl/Cmd + U`               | Underline               |
| `Ctrl/Cmd + Shift + S`       | Strikethrough           |
| `Ctrl/Cmd + E`               | Inline code             |
| `Ctrl/Cmd + K`               | Insert link             |
| `Ctrl/Cmd + Z`               | Undo                    |
| `Ctrl/Cmd + Shift + Z`       | Redo                    |
| `Ctrl/Cmd + S`               | Manual save             |
| `Ctrl/Cmd + /`               | Show keyboard shortcuts |
| `Ctrl/Cmd + Shift + L`       | Toggle AI sidebar       |
| `/`                          | Slash commands menu     |
| `Enter`                      | New block               |
| `Shift + Enter`              | Soft line break         |
| `Tab`                        | Indent block            |
| `Shift + Tab`                | Outdent block           |
| `Backspace` (on empty block) | Delete block            |

### Markdown Shortcuts

Type at the start of a new block:

| Input        | Result           |
| ------------ | ---------------- |
| `# `         | Heading 1        |
| `## `        | Heading 2        |
| `### `       | Heading 3        |
| `- ` or `* ` | Bulleted list    |
| `1. `        | Numbered list    |
| `[] `        | To-do / checkbox |
| `> `         | Quote            |
| `---`        | Divider          |
| ` ``` `      | Code block       |

---

## 🎨 Themes

InduNote AI supports **light** and **dark** themes:

- Toggle with the 🌓 button in the top bar
- Auto-detects your system preference on first load
- Preference is saved across sessions

---

## 🔒 Security

- The proxy listens on **127.0.0.1 only** — not accessible from the network
- API keys sent from the browser are **never logged** or stored to disk
- Rate limiting: **60 requests/minute**
- Optional server-side keys via `.env` (never committed to version control)

---

## 🛠 Troubleshooting

### Proxy won't start

```
Error: listen EADDRINUSE :::3456
```

Port 3456 is already in use. Either stop the other process or change the port:

```bash
PORT=4000 npm start
```

### "Disconnected" indicator in the editor

- Make sure the proxy is running (`npm start`)
- Check the proxy URL in Settings (default: `http://localhost:3456`)
- Look at the proxy terminal for error messages

### AI returns errors

| Error                     | Solution                                  |
| ------------------------- | ----------------------------------------- |
| "No API key provided"     | Enter your key in Settings or `.env`      |
| "Invalid API key" (401)   | Check that your key is correct and active |
| "Rate limited" (429)      | Wait a moment and try again               |
| "Failed to connect" (502) | Check your internet connection            |

### Editor doesn't load

- Use a modern browser (Chrome 90+, Firefox 90+, Safari 15+, Edge 90+)
- Open the browser console (`F12`) for error details
- Try clearing localStorage: `localStorage.clear()` in the console

---

## 📁 Project Structure

```
InduNote-ai/
├── index.html      ← The entire editor (open in browser)
├── proxy.js        ← AI proxy server
├── package.json    ← Node.js dependencies
├── .env.example    ← API key template
└── README.md       ← This file
```

---
All four files are complete, production-ready, and fully functional. The proxy server:

- **Listens on 127.0.0.1:3456** only (secure)
- **Normalizes SSE streams** from both OpenAI and Anthropic into a unified `{"type":"content","text":"..."}` format
- **Validates all input** with clear error messages
- **Resolves API keys** from request body → `.env` fallback → 401 error
- **Rate limits** at 60 req/min
- **Logs every request** with color-coded status, timing, and token usage (never logs keys)
- **Handles all error cases**: network failures, upstream API errors, invalid requests, timeouts
