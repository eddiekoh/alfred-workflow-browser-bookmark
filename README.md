# Browser Bookmark for Alfred

Search Safari, Chrome and Firefox bookmarks and browsing history from Alfred on macOS.

## Usage

- `bm <words>` searches bookmarks.
- `bh <words>` searches history, newest first.
- Return opens the result in your default browser.
- Option-Return copies the URL.

Change the keywords and enabled browsers in the workflow configuration. Safari data may require Full Disk Access for Alfred. Browser profiles and available results depend on the data present on your Mac.

Result icons are fetched from the sites and cached locally for 30 days. The optional Google favicon fallback is off by default and sends domain names to Google when enabled.

## Development

The workflow uses macOS JavaScript for Automation, SQLite, zsh, curl and sips.

- `./dev.sh --build` builds `dist/Browser-Bookmark.alfredworkflow`.
- `./dev.sh` builds and opens the package for import into Alfred.
- `./dev.sh --sync` copies the package into the already-installed workflow. Import it once first. Avoid editing the same workflow in Alfred while syncing.

The workflow bundle ID remains `com.eddiekoh.browsersearch` for compatibility with the supplied workflow.

## Releases

Push a version tag such as `v1.2.0` to run the GitHub Actions release workflow. It builds the package and attaches it to the GitHub release.

## Icon

The editable artwork is in `logo.svg`. On macOS, run `swift render-icon.swift` to regenerate `icon.png` and `bookmark.png`.
