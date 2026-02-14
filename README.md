# Video Call App V2.5 (Electron)

A desktop video calling client built with **Electron** and web technologies (HTML/CSS/JS).  
This repo contains the client-side app (`main.js`, `renderer.js`, `index.html`) and is run locally via Electron.

> Status: In active development

---

## Tech Stack

- **Electron**
- **JavaScript**
- **HTML**
- **Node.js / npm**

---

## Project Structure

Typical layout you’ll see in this repo:

- `main.js` — Electron main process (app lifecycle, window creation, etc.)
- `renderer.js` — Renderer/UI logic (client-side behavior)
- `index.html` — UI markup
- `package.json` / `package-lock.json` — dependencies and scripts
- `.gitignore` — ignores dependencies/build output (ex: `node_modules/`)

---

## Prerequisites

- **Node.js (LTS recommended)**
- **npm** (comes with Node)

Verify:

```bash
node -v
npm -v
