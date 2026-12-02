import { expect, test, type Page } from "@playwright/test";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  actionsForStage,
  assertStage,
  reachStage,
  stageForMoment,
} from "./duplicate-split";

/**
 * Visual-review capture for the duplicate-suspect split moments.
 * Runbook: README "Visual review capture" — dev command
 * `bun --watch src/server.ts`, port 3000 (what `bun run dev` resolves to);
 * mirror both into the factory harness Settings before capture. Locally,
 * playwright.config.ts launches the same server via webServer.
 * Journey steps come from the shared duplicate-split helper (form mode),
 * so the moments' selectors ([data-merge], [data-verify], [data-excl]/[data-incl])
 * are proven end-to-end. Screenshots land in test-results/visual/ (gitignored;
 * captured outside git, never committed).
 */
interface Moment {
  name: string;
  route: string;
  viewport: { width: number; height: number };
  actions?: string[];
}

const allMoments = JSON.parse(readFileSync("visual.moments.json", "utf8")) as Moment[];

const moments = allMoments.filter((m) => m.name.startsWith("duplicate-split-"));

const refundMoments = allMoments.filter((m) => m.name.startsWith("refund-adjustment-"));

async function runMomentActions(page: Page, moment: Moment): Promise<void> {
  for (const action of moment.actions ?? []) {
    if (action.startsWith("fill:")) {
      const rest = action.slice("fill:".length);
      const eq = rest.indexOf("=");
      await page.fill(rest.slice(0, eq), rest.slice(eq + 1));
    } else if (action.startsWith("click:")) {
      await page.click(action.slice("click:".length));
    } else {
      throw new Error(`unknown moment action: ${action}`);
    }
  }
}

const mergedRow = (page: Page) =>
  page.locator('#case-body tr[data-entry-id]', { hasText: "merged ×2" });

const assertions: Record<string, (page: Page) => Promise<void>> = {
  "duplicate-split-candidate": async (page) => {
    await expect(page.locator(".cand")).toHaveCount(1);
    await expect(page.locator(".cand")).toContainText("Possible duplicate");
    await expect(page.locator("[data-merge]")).toHaveCount(1);
    await expect(mergedRow(page)).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText("merged ×2");
    await expect(page.locator("body")).not.toContainText("split verified");
    await expect(page.locator("body")).not.toContainText("Verify paid amounts");
  },
  "duplicate-split-merged": async (page) => {
    await expect(mergedRow(page)).toHaveCount(1);
    await expect(mergedRow(page)).toContainText("merged ×2");
    await expect(mergedRow(page)).toContainText("$180.00");
    await expect(page.locator(".payline")).toHaveCount(2);
    await expect(page.locator(".payline.excl")).toHaveCount(0);
    await expect(page.locator("#notice")).toContainText("Merged");
    await expect(mergedRow(page)).toContainText("Verify paid amounts");
    await expect(page.locator("[data-verify]")).toHaveCount(1);
    await expect(mergedRow(page)).not.toContainText("split verified");
  },
  "duplicate-split-verify-warning": async (page) => {
    await expect(mergedRow(page)).toContainText("Verify paid amounts");
    await expect(mergedRow(page)).toContainText("$180.00");
    await expect(page.locator(".payline.excl")).toHaveCount(0);
    await expect(page.locator("#notice")).toContainText("counted again");
    await expect(page.locator("[data-verify]")).toHaveCount(1);
    await expect(mergedRow(page)).not.toContainText("split verified");
  },
  "duplicate-split-payment-excluded": async (page) => {
    await expect(page.locator(".payline.excl")).toHaveCount(1);
    await expect(page.locator("#summary-paid")).toContainText("$80.00");
    await expect(mergedRow(page)).toContainText("Verify paid amounts");
    await expect(mergedRow(page)).not.toContainText("split verified");
  },
  "duplicate-split-verified": async (page) => {
    await expect(mergedRow(page)).toContainText("split verified");
    await expect(page.locator("[data-verify]")).toHaveCount(0);
    await expect(mergedRow(page)).not.toContainText("Verify paid amounts");
  },
};

const refundAssertions: Record<string, (page: Page) => Promise<void>> = {
  "refund-adjustment-row": async (page) => {
    await expect(page.locator(".payline.adjustment")).toHaveCount(0);
    await expect(page.locator(".badge.adjustment")).toHaveCount(0);
  },
  "refund-adjustment-labelled": async (page) => {
    await expect(page.locator(".payline.adjustment")).toHaveCount(1);
    await expect(page.locator(".payline.adjustment .badge.adjustment")).toHaveCount(1);
    await expect(page.locator("#summary-paid .badge.adjustment")).toHaveCount(1);
  },
  "refund-adjustment-payline": async (page) => {
    await expect(page.locator(".payline.adjustment")).toHaveCount(1);
    await expect(page.locator(".payline.adjustment .badge.adjustment")).toHaveCount(1);
    await expect(page.locator("#summary-owner-paid .badge.adjustment")).toHaveCount(1);
  },
  "refund-adjustment-summary": async (page) => {
    await expect(page.locator("#summary-paid .badge.adjustment")).toHaveCount(1);
    await expect(page.locator(".payline.adjustment")).toHaveCount(1);
  },
  "refund-adjustment-edit-form": async (page) => {
    await expect(page.locator(".payline.adjustment")).toHaveCount(1);
  },
};

test("duplicate-split moments stay in sync with the shared helper", () => {
  for (const moment of moments) {
    expect(moment.actions, `${moment.name} actions drifted`).toEqual(
      actionsForStage(stageForMoment(moment.name)),
    );
  }
});

test.describe("visual moments: duplicate-split", () => {
  test.describe.configure({ mode: "serial" });

  test.beforeAll(() => {
    mkdirSync(join("test-results", "visual"), { recursive: true });
    for (const moment of moments) {
      try {
        rmSync(join("test-results", "visual", `${moment.name}.png`));
      } catch {
        /* ignore missing */
      }
    }
  });

  for (const moment of moments) {
    test(`capture ${moment.name}`, async ({ page }) => {
      await page.setViewportSize(moment.viewport);
      await page.goto(moment.route);
      await page.evaluate(() => localStorage.setItem("tourSeen", "1"));
      await page.reload();
      const stage = stageForMoment(moment.name);
      await reachStage(page, stage, { via: "form" });
      await assertStage(page, stage);
      const assertState = assertions[moment.name];
      if (!assertState) throw new Error(`no state assertions declared for moment ${moment.name}`);
      await assertState(page);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      mkdirSync(join("test-results", "visual"), { recursive: true });
      await page.screenshot({ path: join("test-results", "visual", `${moment.name}.png`), fullPage: true });
    });
  }

  test("duplicate-split screenshots are byte-distinct", async () => {
    const hashes: string[] = [];
    const names: string[] = [];
    for (const moment of moments) {
      const file = join("test-results", "visual", `${moment.name}.png`);
      const buf = readFileSync(file);
      const hash = createHash("sha256").update(buf).digest("hex");
      hashes.push(hash);
      names.push(moment.name);
    }
    const seen = new Map<string, string>();
    for (let i = 0; i < hashes.length; i++) {
      if (seen.has(hashes[i])) {
        throw new Error(
          `screenshots identical: ${seen.get(hashes[i])} == ${names[i]} (sha256 ${hashes[i]})`,
        );
      }
      seen.set(hashes[i], names[i]);
    }
    expect(new Set(hashes).size).toBe(hashes.length);
  });
});

test.describe("visual moments: refund-adjustment", () => {
  test.describe.configure({ mode: "serial" });

  test.beforeAll(() => {
    mkdirSync(join("test-results", "visual"), { recursive: true });
    for (const moment of refundMoments) {
      try {
        rmSync(join("test-results", "visual", `${moment.name}.png`));
      } catch {
        /* ignore missing */
      }
    }
  });

  test("every refund-adjustment moment declares adjustment-state assertions", () => {
    expect(refundMoments.length).toBeGreaterThan(0);
    for (const moment of refundMoments) {
      expect(refundAssertions[moment.name], `no state assertions for ${moment.name}`).toBeDefined();
    }
  });

  for (const moment of refundMoments) {
    test(`capture ${moment.name}`, async ({ page }) => {
      await page.setViewportSize(moment.viewport);
      await page.goto(moment.route);
      await page.evaluate(() => localStorage.setItem("tourSeen", "1"));
      await page.reload();
      await runMomentActions(page, moment);
      const assertState = refundAssertions[moment.name];
      if (!assertState) throw new Error(`no state assertions declared for moment ${moment.name}`);
      await assertState(page);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      mkdirSync(join("test-results", "visual"), { recursive: true });
      await page.screenshot({ path: join("test-results", "visual", `${moment.name}.png`), fullPage: true });
    });
  }
});
