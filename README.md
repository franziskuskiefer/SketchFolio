# SketchFolio

Visual note-taking workspace powered by Excalidraw with notebooks, locked paper/diagram templates, pen width tuning, pinch-to-zoom in Pen Mode, autosave, Google Drive storage, and installable PWA support.

Authentication uses **Google Identity Services** directly in the browser (no Firebase or backend server required).

## Local Development

```bash
npm install
npm run dev
```

## Deploying to `https://www.franziskuskiefer.de/SketchFolio/`

This repository is set up for GitHub Pages (`franziskuskiefer/SketchFolio`) via `.github/workflows/deploy.yml`, which automatically reads your GitHub Pages base path (`/SketchFolio/` — case-sensitive) and deploys `dist/` on every push to `main`.

### 1. Push to GitHub

Create an empty repository named **`SketchFolio`** (exact case) under **`franziskuskiefer`** on GitHub, then push the existing local `main` branch:

```bash
git remote add origin https://github.com/franziskuskiefer/SketchFolio.git
git branch -M main
git push -u origin main
```

### 2. Enable GitHub Pages

1. Open your GitHub repository **Settings → Pages**.
2. Under **Build and deployment → Source**, select **GitHub Actions**.
3. Ensure **Enforce HTTPS** is enabled (required for both Google Sign-In and PWA installation).
4. Re-run the **Deploy to GitHub Pages** workflow under the **Actions** tab if needed; it will publish to `https://www.franziskuskiefer.de/SketchFolio/`.

*(If you ever deploy to a repository with a different name or copy `dist/` manually into a `/SketchFolio` folder, build with `VITE_BASE_PATH=/SketchFolio/ npm run build`.)*

### 3. Configure Google Cloud OAuth (Project `gen-lang-client-0966030261`)

1. **Add your site to Authorized JavaScript origins (Required):**
   - Open [Google Cloud Console](https://console.cloud.google.com/) (`gen-lang-client-0966030261`) → **APIs & Services → Credentials**.
   - Click the OAuth 2.0 Web Client (`259490906564-u7sbgs8mm8rbie5e4vjen1gtoo2dj0b0.apps.googleusercontent.com`).
   - Under **Authorized JavaScript origins**, add:
     - `https://www.franziskuskiefer.de`
     - *(Optional for local dev: `http://localhost:3000`)*
   - *(Note: If you ever create your own OAuth Client ID, set `VITE_GOOGLE_CLIENT_ID` in a `.env` or GitHub Actions variable to override the default.)*

2. **Allow anyone to sign in without listing Test Users:**
   - Open **Google Cloud Console** → **Google Auth Platform → Audience** (or **APIs & Services → OAuth consent screen**).
   - Click **Publish app** so **Publishing status** changes from **Testing** to **In production**.
   - Because SketchFolio only requests the non-sensitive `drive.file` scope (accessing only files and notebooks created by the app itself), any Google user can sign in without being added to a Test Users list.
   - *(Note: If the app hasn't gone through Google's optional brand verification, new users may see Google's one-time "Google hasn't verified this app" prompt and can click **Advanced → Go to SketchFolio** to proceed.)*

### 4. Installing as a PWA

- **Desktop / Android (Chrome, Edge):** Click **Install App** in the SketchFolio header (or the browser address bar install icon).
- **iPad / iPhone (Safari):** Open `https://www.franziskuskiefer.de/SketchFolio/` in Safari, tap **Install App** in the header (or Safari's **Share** icon), and select **Add to Home Screen**.
