// Records the <3 minute demo: a real Playwright browser session driving Kitty,
// with intro.js walkthrough bubbles and phase captions, then transcodes to mp4.
//
//   bun run demo:record                 # replays a fixture (no API key needed)
//   MODEL_API_KEY=... bun run demo:record   # live muse-ember-1.0 call
//
// The fixture mode is labelled on the end card. Nothing is uploaded anywhere.
import { chromium, type Browser, type Page } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const APP = "http://localhost:3000/";
const OUT_DIR = "/tmp/opencode/kitty-demo";
const RAW = join(OUT_DIR, "kitty-demo.webm");
const FINAL = join(ROOT, "demo/kitty-demo.mp4");
const LIVE_KEY = process.env.MODEL_API_KEY ?? process.env.EMBER_KEY;
const LIVE = Boolean(LIVE_KEY);

const MOCK_REVIEW = {
  summary:
    "You were billed $740.00 for two visits. Insurance paid $360.00, you have not paid anything yet, so $380.00 is still owed. The two $500.00 surgery statements are the same charge split across two documents: Kitty merged them and counted both insurance installments ($100.00 + $80.00 = $180.00).",
  findings: [
    {
      severity: "warning",
      title: "Two $500 statements are one surgery",
      detail:
        "Both documents describe the same $500.00 surgery. The merged row keeps each installment, so the split is never double-counted.",
    },
    {
      severity: "warning",
      title: "Insurance covered 36% of the surgery",
      detail:
        "The insurer paid $180.00 of $500.00, leaving $320.00. If the EOB approves more, the difference is worth appealing.",
    },
    {
      severity: "critical",
      title: "$380.00 still owed, nothing paid by you",
      detail:
        "No owner payment is recorded: $320.00 from the surgery plus $60.00 from the checkup.",
    },
    {
      severity: "info",
      title: "Checkup coverage: 75%",
      detail: "Happy Paws Vet billed $240.00 and insurance paid $180.00, leaving $60.00.",
    },
  ],
  nextSteps: [
    "Confirm with Setter Animal Hospital that the two $500.00 statements are one surgery and that $180.00 is the full insurance payment.",
    "Check the surgery EOB for the approved percentage and appeal if it is below your plan's coverage.",
    "Pay or arrange a plan for the $380.00 balance.",
    "Attach the checkup receipt so every charge has a document.",
  ],
  draftLetter:
    "Dear Setter Animal Hospital billing team,\n\nI am reconciling the $500.00 surgery charge from January 2025. I have two statements for the same procedure and insurance installments of $100.00 and $80.00. Could you confirm that the total billed is $500.00 and that the remaining balance is $320.00?\n\nIf the insurance payment should be higher, please send the EOB line showing the approved amount so I can follow up with the insurer.\n\nThank you,\n[Your name]\n[Policy number]",
};

function captionText(extra = ""): string {
  return `
    <div style="position:fixed;left:50%;transform:translateX(-50%);bottom:22px;z-index:99999;
      background:#151515;color:#fff;padding:10px 18px;border-radius:999px;
      font:600 15px/1.4 system-ui,-apple-system,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.25);
      max-width:80vw;text-align:center;">${extra}</div>`;
}

async function caption(page: Page, text: string, holdMs = 2600): Promise<void> {
  await page.evaluate((html) => {
    let el = document.getElementById("demo-caption");
    if (!el) {
      el = document.createElement("div");
      el.id = "demo-caption";
      document.body.appendChild(el);
    }
    el.innerHTML = html;
  }, captionText(text));
  await page.waitForTimeout(holdMs);
  await hideCaption(page);
}

async function hideCaption(page: Page): Promise<void> {
  await page.evaluate(() => document.getElementById("demo-caption")?.remove());
}

async function scrollTo(page: Page, selector: string, block: ScrollLogicalPosition = "center"): Promise<void> {
  await page.evaluate(
    ({ selector, block }) => {
      document.querySelector(selector)?.scrollIntoView({ behavior: "smooth", block });
    },
    { selector, block },
  );
}

async function typeInto(page: Page, selector: string, value: string, delay: number): Promise<void> {
  await page.fill(selector, "");
  await page.locator(selector).pressSequentially(value, { delay });
}

interface DemoEntry {
  clinic: string;
  date: string;
  description: string;
  total: string;
  paid: string;
  file: string;
}

async function addEntry(page: Page, entry: DemoEntry, nextCount: number): Promise<void> {
  await typeInto(page, "#clinic", entry.clinic, 14);
  await page.fill("#date", entry.date);
  await typeInto(page, "#description", entry.description, 8);
  await typeInto(page, "#total", entry.total, 55);
  await typeInto(page, "#insurance-paid", entry.paid, 55);
  await page.waitForTimeout(220);
  await page.setInputFiles("#file-input", entry.file);
  await page.waitForFunction(
    (count) => document.querySelectorAll("#case-body tr[data-entry-id]").length === count,
    nextCount,
  );
  await page.waitForTimeout(650);
}

async function waitForServer(): Promise<void> {
  for (let i = 0; i < 120; i += 1) {
    try {
      const res = await fetch(APP);
      if (res.ok) return;
    } catch {
      /* not up yet */
    }
    await Bun.sleep(100);
  }
  throw new Error("server did not start on :3000");
}

async function record(): Promise<void> {
  const server = Bun.spawn(["bun", "src/server.ts"], { cwd: ROOT, stdout: "ignore", stderr: "inherit" });
  let browser: Browser | undefined;
  try {
    await waitForServer();
    await mkdir(OUT_DIR, { recursive: true });
    await mkdir(join(ROOT, "demo"), { recursive: true });
    await writeFile(join(OUT_DIR, "setter-invoice.pdf"), "demo invoice bytes: Setter Animal Hospital, surgery");
    await writeFile(join(OUT_DIR, "setter-eob.pdf"), "demo EOB bytes: Setter Animal Hospital, surgery, insurer");
    await writeFile(join(OUT_DIR, "checkup-receipt.pdf"), "demo receipt bytes: Happy Paws Vet, annual checkup");

    browser = await chromium.launch();
    const context = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      recordVideo: { dir: OUT_DIR, size: { width: 1280, height: 720 } },
    });
    const key = LIVE_KEY ?? "demo-fixture-key";
    await context.addInitScript(
      ({ apiKey }) => {
        try {
          localStorage.setItem("tourSeen", "1");
          if (apiKey) localStorage.setItem("kitty.modelApiKey", apiKey);
        } catch {
          /* storage unavailable */
        }
      },
      { apiKey: key },
    );

    const page = await context.newPage();
    if (!LIVE) {
      await page.route("https://api.meta.ai/**", async (route) => {
        if (route.request().method() === "OPTIONS") {
          await route.fulfill({
            status: 204,
            headers: {
              "access-control-allow-origin": "*",
              "access-control-allow-methods": "GET,POST,DELETE,OPTIONS",
              "access-control-allow-headers": "*",
            },
          });
          return;
        }
        await route.fulfill({
          status: 200,
          headers: {
            "access-control-allow-origin": "*",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            model: "muse-ember-1.0",
            choices: [{ message: { role: "assistant", content: JSON.stringify(MOCK_REVIEW) } }],
            usage: { prompt_tokens: 1184, completion_tokens: 486 },
          }),
        });
      });
    }

    // Title card
    await page.setContent(
      `<!doctype html><html><body style="margin:0;height:100vh;display:grid;place-items:center;
        background:#fafafa;color:#151515;font-family:system-ui,-apple-system,sans-serif;">
        <div style="text-align:center;max-width:760px;padding:0 32px;">
          <div style="font-size:13px;letter-spacing:.18em;text-transform:uppercase;color:#666;">Kitty</div>
          <h1 style="font-size:52px;line-height:1.1;margin:14px 0 10px;font-weight:700;">Every vet document.<br/>One reconciled case.</h1>
          <p style="font-size:20px;color:#555;margin:0 0 26px;">What was billed, what insurance paid, what you still owe.</p>
          <p style="font-size:16px;color:#444;margin:0;">Deterministic totals · Muse Ember explains the case · your files never leave the browser</p>
        </div>
      </body></html>`,
      { waitUntil: "load" },
    );
    await page.waitForTimeout(3200);

    await page.goto(APP, { waitUntil: "load" });
    await page.waitForSelector("#empty-state");
    await caption(page, "One pet. Three documents from two clinics. Describe the charge, then drop the file.", 2600);

    // A real duplicate pair: same total, 15-day EOB lag, a different clinic spelling.
    await addEntry(
      page,
      {
        clinic: "Setter Animal Hospital",
        date: "2025-01-05",
        description: "Surgery",
        total: "500",
        paid: "100",
        file: join(OUT_DIR, "setter-invoice.pdf"),
      },
      1,
    );
    await addEntry(
      page,
      {
        clinic: "Setter Animal Hosp.",
        date: "2025-01-20",
        description: "Surgery",
        total: "500",
        paid: "80",
        file: join(OUT_DIR, "setter-eob.pdf"),
      },
      2,
    );
    await page.waitForSelector(".cand");
    await scrollTo(page, "#candidates", "center");
    await page.waitForTimeout(500);
    await caption(page, "Same total, 15 days apart: flagged — never silently merged.", 2600);
    await page.click("[data-merge]");
    await page.waitForTimeout(700);
    await page.click("[data-verify]");
    await page.waitForTimeout(700);
    await scrollTo(page, "#case-table", "center");
    await page.waitForTimeout(1400);

    await addEntry(
      page,
      {
        clinic: "Happy Paws Vet",
        date: "2025-02-02",
        description: "Annual checkup + vaccines",
        total: "240",
        paid: "180",
        file: join(OUT_DIR, "checkup-receipt.pdf"),
      },
      2,
    );

    await scrollTo(page, "#summary-section", "center");
    await page.waitForTimeout(700);
    await caption(page, "The deterministic core owns every number: $740 billed, $360 insurance paid, $380 still owed.", 3200);

    // intro.js walkthrough over the real, populated case.
    await hideCaption(page);
    await page.click("#restart-tour");
    await page.waitForSelector(".introjs-tooltip");
    for (let i = 0; i < 6; i += 1) {
      await page.waitForTimeout(5000);
      await page.click(i === 5 ? ".introjs-donebutton" : ".introjs-nextbutton");
      await page.waitForTimeout(450);
    }

    await scrollTo(page, "#ember-section", "start");
    await caption(page, "Muse Ember reads only this summary — never the files — and makes one request.", 2400);
    await hideCaption(page);
    await page.click("#ember-review");
    await page.waitForSelector("#ember-result:not([hidden])", { timeout: 90_000 });
    await page.waitForTimeout(1100);
    await page.locator("#ember-section").screenshot({ path: join(ROOT, "docs/ember-review.png") });
    await page.waitForTimeout(400);

    await scrollTo(page, "#ember-result", "start");
    await page.waitForTimeout(4200);
    await scrollTo(page, "#ember-findings", "center");
    await page.waitForTimeout(4300);
    await scrollTo(page, "#ember-letter", "center");
    await page.waitForTimeout(4600);

    // End card
    await page.setContent(
      `<!doctype html><html><body style="margin:0;height:100vh;display:grid;place-items:center;
        background:#fafafa;color:#151515;font-family:system-ui,-apple-system,sans-serif;">
        <div style="text-align:center;max-width:760px;padding:0 32px;">
          <div style="font-size:13px;letter-spacing:.18em;text-transform:uppercase;color:#666;">Kitty</div>
          <h1 style="font-size:40px;line-height:1.15;margin:14px 0 18px;font-weight:700;">Local-first reconciliation.<br/>Muse Ember on top.</h1>
          <p style="font-size:20px;margin:0 0 10px;"><strong>dmytroportianka.github.io/kitty</strong></p>
          <p style="font-size:20px;margin:0 0 26px;">github.com/Dmytroportianka/kitty</p>
          <p style="font-size:14px;color:#666;margin:0;">${
            LIVE
              ? "Recorded live against muse-ember-1.0 through the Meta Model API."
              : "Demo response replayed for recording — add a Model API key to run muse-ember-1.0 live."
          }</p>
        </div>
      </body></html>`,
      { waitUntil: "load" },
    );
    await page.waitForTimeout(4200);

    const video = page.video();
    await context.close();
    if (!video) throw new Error("no video was recorded");
    await video.saveAs(RAW);
    await browser.close();
    browser = undefined;
  } finally {
    if (browser) await browser.close();
    server.kill();
  }

  const transcode = Bun.spawn(
    [
      "ffmpeg",
      "-y",
      "-i",
      RAW,
      "-an",
      "-c:v",
      "libx264",
      "-preset",
      "medium",
      "-crf",
      "22",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      FINAL,
    ],
    { cwd: ROOT, stdout: "ignore", stderr: "pipe" },
  );
  if ((await transcode.exited) !== 0) {
    throw new Error(`ffmpeg failed: ${await new Response(transcode.stderr).text()}`);
  }

  const probe = Bun.spawn(
    ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", FINAL],
    { cwd: ROOT, stdout: "pipe", stderr: "ignore" },
  );
  const seconds = Number((await new Response(probe.stdout).text()).trim());
  console.log(`demo: ${LIVE ? "live muse-ember-1.0" : "fixture replay"} → ${FINAL}`);
  console.log(`duration: ${seconds.toFixed(1)}s (limit: 180s)`);
  if (seconds > 180) throw new Error("demo is over 3 minutes");
}

await record();
