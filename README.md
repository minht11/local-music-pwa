# Adi Music

A privacy-first local music PWA. Your music files stay on your device; lyrics and the optional animated artwork are looked up online by song details.

The desktop app adds online discovery, see [DESKTOP.md](DESKTOP.md). [AGENTS.md](AGENTS.md) describes the architecture and conventions.

## GitHub Pages

The repository includes `.github/workflows/pages.yml`, which builds and deploys the app to GitHub Pages.

Before the first deployment, open **Settings > Pages** in GitHub and set **Source** to **GitHub Actions**. Pushes to `main` will deploy to:

`https://adidotzip.github.io/music/`
