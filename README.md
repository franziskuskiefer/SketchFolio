# SketchFolio

Visual note-taking workspace powered by Excalidraw with notebooks, locked paper/diagram templates, pen width tuning, pinch-to-zoom in Pen Mode, autosave, Google Drive storage, and installable PWA support.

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

### 3. Configure Firebase & Google Cloud Authentication (Project `gen-lang-client-0966030261`)

1. **Firebase Authorized Domains (Required):**
   - Open [Firebase Console](https://console.firebase.google.com/) → select project **`gen-lang-client-0966030261`**.
   - Go to **Authentication → Settings → Authorized domains**.
   - Click **Add domain** and add **`www.franziskuskiefer.de`** (and `franziskuskiefer.de` if you also serve or redirect from the apex domain).

2. **Google OAuth Consent Screen / Test Users (Check):**
   - Open [Google Cloud Console](https://console.cloud.google.com/) (`gen-lang-client-0966030261`) → **Google Auth Platform → Audience** (or **APIs & Services → OAuth consent screen**).
   - If the publishing status is **Testing**, confirm **`FranziskusKiefer@gmail.com`** (and any other Google account you want to sign in with) is listed under **Test users**.

3. **Google Cloud OAuth Web Client (Check):**
   - Go to **APIs & Services → Credentials** and inspect the OAuth 2.0 Web Client (`259490906564-u7sbgs8mm8rbie5e4vjen1gtoo2dj0b0.apps.googleusercontent.com`).
   - Keep `https://gen-lang-client-0966030261.firebaseapp.com/__/auth/handler` in **Authorized redirect URIs**.
   - Optionally add `https://www.franziskuskiefer.de` to **Authorized JavaScript origins**.

4. **Restrict the Public Firebase Web API Key (Recommended for Public Repos):**
   - `firebase-applet-config.json` contains your public Firebase browser config (`apiKey`, `authDomain`, `projectId`), which is required client-side by the Firebase SDK and does **not** grant access to user Drive files or act as a client secret.
   - In **Google Cloud Console → APIs & Services → Credentials**, click the browser API key (`AIzaSyAw...`) and configure:
     - **Application restrictions → Websites (HTTP referrers):** allow `https://www.franziskuskiefer.de/*` and `https://gen-lang-client-0966030261.firebaseapp.com/*` (plus your AI Studio preview URL if you still test there).
     - **API restrictions:** restrict to **Identity Toolkit API** and **Token Service API** (so it cannot be used for Gemini / Generative Language APIs).

### 4. Installing as a PWA

- **Desktop / Android (Chrome, Edge):** Click **Install App** in the SketchFolio header (or the browser address bar install icon).
- **iPad / iPhone (Safari):** Open `https://www.franziskuskiefer.de/SketchFolio/` in Safari, tap **Install App** in the header (or Safari's **Share** icon), and select **Add to Home Screen**.
