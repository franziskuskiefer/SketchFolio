# SketchFolio

Visual note-taking workspace powered by Excalidraw with notebooks, templates, autosave, and Google Drive storage.

## Local Development

```bash
npm install
npm run dev
```

## Hosting on GitHub Pages (`franziskuskiefer`)

This project includes `.github/workflows/deploy.yml`, which automatically builds the static Vite bundle and deploys `dist/` to GitHub Pages on every push to `main`.

1. **Create a GitHub repository** under `franziskuskiefer` (for example `sketchfolio` or `franziskuskiefer.github.io`) and push this codebase to the `main` branch.
2. **Enable GitHub Pages:** In your repository **Settings → Pages**, set **Source** to **GitHub Actions**.
   - The workflow automatically configures the Vite base path (`/` for `franziskuskiefer.github.io`, or `/<repo-name>/` for a project repo).
3. **Allow your GitHub Pages domain for Google Sign-In:**
   - Open Firebase Console for project `gen-lang-client-0966030261` → **Authentication → Settings → Authorized domains** and add `franziskuskiefer.github.io`.
   - Ensure your Google Cloud OAuth consent screen (`gen-lang-client-0966030261`) either includes your email under Test Users or is published.
