# Kitty — Vet Bill Case

[**Open the live app →**](https://dmytroportianka.github.io/kitty/)
[![Deploy GitHub Pages](https://github.com/Dmytroportianka/kitty/actions/workflows/pages.yml/badge.svg)](https://github.com/Dmytroportianka/kitty/actions/workflows/pages.yml)

A single-user, local-only web app. Drop every vet document in one place —
clinic invoices, card receipts, insurance statements (EOBs) — and get **one
reconciled case** answering: what was billed, what insurance paid, and what
you still owe.

![Kitty screenshot](docs/screenshot.png)

Token-cheap v1: no LLM, no OCR, no cloud, no accounts. Everything runs in the
browser; files and entries persist in IndexedDB on this machine, the
tour-seen flag in `localStorage`.

## Run

```bash
bun install
bun run start        # serves http://localhost:3000/
```

## Dev

```bash
bun run dev         # start the app, auto-restarts on save
bun run test:watch  # auto-rerun tests (second terminal)
```

`bun run verify` remains the pre-commit/one-shot gate.

Checks:

```bash
bun run verify       # bun install --frozen-lockfile + tsc --noEmit + unit tests (bun test src)
bun run test:e2e      # Playwright smoke spec (kept out of verify)
bun run verify:clean  # clean-clone check: tracked files to /tmp, frozen install, then verify
```

Run `verify:clean` before committing changes to `package.json`, `bun.lock`,
or `tsconfig.json` (and whenever `verify` passes but a fresh clone is in
doubt). It copies tracked files to a temp dir under `/tmp`, so it needs the
Bun install cache/network once; it stays out of `verify` for speed, exactly
like `test:e2e`.

Visual review capture — dev command `bun --watch src/server.ts`, port `3000`
(what `bun run dev` resolves to via `package.json` `scripts.dev`; matches
`PORT` in `src/server.ts` and `playwright.config.ts`). The Visual Review
Settings dev-command field must equal `bun --watch src/server.ts` and the
Settings port field must equal `3000`; check both before running capture or
landing a change that needs visual evidence. (`playwright.config.ts`
`webServer` launches the non-watch `bun src/server.ts` itself, so Playwright
runs need no manually started server — only the harness Settings do.)

```bash
bun run test:visual   # drives the duplicate-split moments in visual.moments.json
```

Screenshots are written to `test-results/visual/` (gitignored — captured
outside git, never committed). The five moments are distinct states:
candidate, merged ($180, notice "Merged"), verify-warning (warning re-armed
after verify + line toggle, notice "counted again"), payment-excluded
(one line struck through after verify, $80, warning re-armed), and verified
("split verified"). Note on before/after: the parent of `c668556`
has no payment-line or verify UI (only the old count-once/separately merge),
so the same five moments cannot produce a true "before" pair there; the five
captured moments on current code are the retroactive split evidence.

`bun run test:visual` now also fails when any two captured screenshots are
byte-identical or a moment lacks its expected merged/warning/excluded/verified
state text (including forbidden text that must be absent), so duplicate
captures can no longer pass the automated gate silently.

One-time browser setup for e2e:

```bash
bunx playwright install chromium
```

(If your browser cache dir is not writable, set
`PLAYWRIGHT_BROWSERS_PATH` to a writable directory first.)

## How it works

1. **Drop** files on the dropzone. When the form has an amount, the drop
   uses those details; otherwise it waits as an editable stub (`unknown`
   status, `$0.00`). Dropping the exact same file twice keeps one entry —
   never double-counted.
2. **Review** flagged pairs under "Possible duplicates". Same total with an
   EOB-style date lag and a differing clinic spelling is flagged; two
   genuinely distinct same-day / same-clinic / same-price charges are never
   flagged. **Merge** keeps every installment and counts them all (split
   payments across statements just add up), or dismiss with "Not duplicates".
   On the merged row, exclude a single installment only if it truly is a
   duplicate, then press **Verify amounts** to clear the warning. Merges undo
   cleanly.
3. **Understand paid/unpaid**: each entry derives `paid`, `partial`,
   `unpaid`, or `unknown` (zero-total-with-payments is `unknown` + overpaid
   flag; overpayment stays `paid` + flag). The summary totals billed,
   insurance-paid, you-paid, and still-owed (billed = paid + still owed).

A first-run guided tour (intro.js, vendored locally — the page makes no
network calls) walks through drop → describe → summary → case, and restarts
from the **Restart tour** button. Backup / restore is a local JSON file only.

## GitHub Pages

The live demo is a static build of the same app:

```bash
bun run build:pages   # writes dist/ (index.html, app.js, introjs.css)
```

`.github/workflows/pages.yml` runs that build on every push to `main` and
deploys `dist/` with GitHub Pages (source: GitHub Actions). All asset paths
are relative, so the project-site subpath (`/kitty/`) works unchanged.

## License

[MIT](LICENSE) © 2026 Dmytro Portianka
