# Collections & GitHub Releases

Stagehand installs remote plugins as `.zip` archives over HTTPS. There are three ways to distribute a plugin:

| Method | Best for | Auto-update |
|---|---|---|
| **Collection feed** (`plugins.json`) | One or many plugins from a repo or monorepo | **Silent** when the entry is SHA-256 pinned and adds no permissions. Otherwise the streamer approves it. |
| **Single-plugin GitHub Release** | One plugin per repo | Detected automatically, **always** approved by the streamer |
| **Local folder** | Development | Manual **Reload** |

## Package layout

Zip the plugin folder's **contents** (`plugin.json` at the archive root), or the folder itself (`plugin.json` exactly one level deep):

```text
my-plugin-v1.2.0.zip
├── plugin.json
├── plugin.js
├── panel.html
├── setup.html
├── overlay/index.html
└── assets/…
```

The archive must pass these checks:

- **Size:** ≤ **25 MB** downloaded, ≤ **50 MB** uncompressed, ≤ **1,000** files.
- **Safe entries:** no symlinks, and no paths that escape the install folder.
- **Valid manifest:** a `plugin.json` that passes [manifest validation](./manifest).

## Option A: Collection feed

A collection is a `plugins.json` file served over HTTPS, usually from the root of a public GitHub repo.

```json [plugins.json]
{
  "name": "My Stream Tools",
  "plugins": [
    {
      "id": "boss-tracker",
      "name": "Boss Tracker",
      "version": "1.3.0",
      "description": "Death counter and boss log with a live OBS overlay.",
      "author": "you",
      "icon": { "type": "heroicon", "name": "TrophyIcon" },
      "bannerUrl": "https://raw.githubusercontent.com/you/stream-tools/main/plugins/boss-tracker/banner.png",
      "screenshots": [
        "https://raw.githubusercontent.com/you/stream-tools/main/plugins/boss-tracker/shot-1.png"
      ],
      "tags": ["Overlay", "Gaming"],
      "changelog": "v1.3.0\n- Kill log overlay page\n- Setup window",
      "permissions": ["overlay", "twitch:events:read"],
      "downloadUrl": "https://github.com/you/stream-tools/releases/download/plugins-latest/boss-tracker-v1.3.0.zip",
      "sha256": "9f2c…e41a"
    }
  ]
}
```

### Feed entry fields

| Field | Required | Notes |
|---|:-:|---|
| `id`, `name`, `version` | ✓ | Entries missing any of these are skipped. `id` must match the zip's `plugin.json` id. |
| `downloadUrl` | ✓ | **Must be `https://`** on a public host. Entries with `http://` or private/local hosts are skipped. |
| `sha256` | recommended | Hex SHA-256 of the zip. Verified on install and update. **Required for silent auto-updates.** |
| `description`, `author`, `icon`, `tags`, `changelog` | | Storefront metadata (up to 6 tags) |
| `bannerUrl`, `screenshots` | | `https://` public URLs only. Up to 6 screenshots. |
| `permissions` | | Shown on the storefront card. The zip's `plugin.json` is what's actually enforced. |

The feed itself must be ≤ **5 MB**, contain a `plugins` array, and respond within 10 s.

### Adding a collection

Streamers add a collection under **Plugins → Sources** with either:

- `owner/repo` or `https://github.com/owner/repo`: Stagehand looks for `plugins.json` at the repo root on `main`, then `master`.
- Any `https://…/plugins.json` URL.

For `raw.githubusercontent.com` URLs, Stagehand reads through the GitHub Contents API first, so new commits show up immediately instead of after the ~5 minute raw CDN cache. If the API call fails, it falls back to the raw URL.

The official **Stagehand Plugins** collection ([TheJoshJ/stagehand-plugins](https://github.com/TheJoshJ/stagehand-plugins)) is built in and can't be removed.

## Option B: Single-plugin GitHub Release

Publish a GitHub Release with a `.zip` asset. Streamers install it with **Plugins → + Add → Install from GitHub…** and enter `owner/repo`.

- **Which archive:** Stagehand uses the **latest** release (`/releases/latest`) and its **first `.zip` asset**.
- **Updates:** a new release tag counts as an update, and the version comes from the tag with any leading `v` stripped.
- **Approval:** GitHub-sourced updates are always staged as pending and need the streamer's approval, because releases have no published checksum.

```sh
cd my-plugin && zip -r ../my-plugin-v1.2.0.zip . && cd ..
gh release create v1.2.0 my-plugin-v1.2.0.zip --title "v1.2.0" --notes "Setup window, overlay log"
```

## How updates are detected

Stagehand checks for updates **every 15 minutes** while auto-update is on (the default), and whenever the streamer checks for updates manually in the Plugins page.

1. **Refresh:** every collection feed is re-fetched.
2. **Compare:** for each installed feed plugin, the feed entry's `version` is compared with the installed version. **Any difference** counts as an update. This is a string comparison, not semver, so bump the version on every release and never reuse one.
3. **Inspect:** the archive is downloaded, checked against `sha256` when present, and its `plugin.json` is validated. An update whose `id` doesn't match is skipped and logged.
4. **Apply or stage:**

| Condition | Result |
|---|---|
| Feed entry **with** `sha256`, checksum matches, **no new permissions**, auto-update on | Installed silently. The worker, panel, and setup window hot-reload in place, with no app restart. |
| New permissions requested | Staged as a **pending update** that lists the new permissions, until the streamer approves |
| Feed entry **without** `sha256` | Staged as pending |
| GitHub Release source | Staged as pending |
| Checksum mismatch | Skipped and logged: `Skipped update vX: SHA-256 mismatch.` |

Settings, secrets, and storage carry over across updates.

## Automating with GitHub Actions

For a monorepo laid out as `plugins/<id>/plugin.json`, this workflow zips each plugin, uploads the zips to a rolling `plugins-latest` release, and commits a fresh `plugins.json` with SHA-256 checksums. It's the same workflow the official collection uses.

```yaml [.github/workflows/publish.yml]
name: Publish Plugins Feed

on:
  push:
    branches: [main]
    paths: ['plugins/**', '.github/workflows/publish.yml']
  workflow_dispatch:

permissions:
  contents: write

jobs:
  publish:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: '22' }

      - name: Package plugins and generate plugins.json
        env:
          REPO: ${{ github.repository }}
        run: |
          mkdir -p dist-zips
          node -e '
            const fs = require("fs"), path = require("path"), crypto = require("crypto");
            const { execSync } = require("child_process");
            const repo = process.env.REPO;
            const root = path.resolve("plugins");
            const entries = [];
            for (const d of fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
              const dir = path.join(root, d.name);
              const mf = path.join(dir, "plugin.json");
              if (!fs.existsSync(mf)) continue;
              const m = JSON.parse(fs.readFileSync(mf, "utf8"));
              const zipName = `${m.id}-v${m.version}.zip`;
              const zipPath = path.resolve("dist-zips", zipName);
              execSync(`cd "${dir}" && zip -r "${zipPath}" .`, { stdio: "inherit" });
              const sha256 = crypto.createHash("sha256").update(fs.readFileSync(zipPath)).digest("hex");
              let bannerUrl = m.bannerUrl;
              if (!bannerUrl) for (const c of ["banner.png", "banner.webp", "banner.jpg"])
                if (fs.existsSync(path.join(dir, c))) { bannerUrl = `https://raw.githubusercontent.com/${repo}/main/plugins/${d.name}/${c}`; break; }
              const e = { id: m.id, name: m.name, version: m.version, description: m.description, author: m.author,
                homepage: m.homepage, icon: m.icon, bannerUrl, tags: m.tags, screenshots: m.screenshots,
                changelog: m.changelog, permissions: m.permissions || [],
                downloadUrl: `https://github.com/${repo}/releases/download/plugins-latest/${zipName}`, sha256 };
              for (const k of Object.keys(e)) if (e[k] === undefined) delete e[k];
              entries.push(e);
            }
            fs.writeFileSync("plugins.json", JSON.stringify({ name: repo.split("/")[1] || "Plugins", plugins: entries }, null, 2) + "\n");
          '

      - name: Upload plugin zips to GitHub Release
        env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
        run: |
          gh release view plugins-latest >/dev/null 2>&1 || gh release create plugins-latest --title "Plugins Latest" --notes "Automated plugin builds"
          gh release upload plugins-latest dist-zips/*.zip --clobber

      - name: Commit updated plugins.json
        run: |
          git config user.name "github-actions[bot]"
          git config user.email "github-actions[bot]@users.noreply.github.com"
          git add plugins.json
          git diff --cached --quiet || (git commit -m "chore: update plugins.json" && git push)
```

Because each zip name includes the version, a new version gets a new download URL and a new checksum, and Stagehand applies it on its next check.

## Marketplace assets

| Asset | Spec |
|---|---|
| **Banner** (`bannerUrl`) | 16:9, **640×360** PNG / WebP / JPG, `https://` only. Keep text away from the edges. Cards crop slightly. |
| **Screenshots** (`screenshots`) | Up to **6** `https://` images. Show the panel, the setup window, and the overlay in OBS. |
| **Icon** (`icon`) | A Heroicon name, or a small base64 `data:image/…` (64×64) |
| **Tags** (`tags`) | Up to **6** short categories: `OBS`, `Lighting`, `Overlay`, `Moderation`, `Twitch`… |
| **Changelog** (`changelog`) | Newest version first, with `\n`-separated bullets: `"v1.3.0\n- Added X\n\nv1.2.0\n- Fixed Y"` |

Host images in the same repo and reference them with `https://raw.githubusercontent.com/<owner>/<repo>/main/plugins/<id>/banner.png`. The workflow above fills in `bannerUrl` automatically when a `banner.png`, `banner.webp`, or `banner.jpg` file is present.

## Release checklist

- [ ] Bump `version` in `plugin.json` (never reuse a version)
- [ ] Update `changelog`
- [ ] Review `permissions`: anything new will pause auto-updates for every user
- [ ] Test with **Load local folder…** and **Reload**
- [ ] Push, and let the workflow publish the zip, `sha256`, and `plugins.json`
