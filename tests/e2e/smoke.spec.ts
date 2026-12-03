import { expect, test } from "@playwright/test";
import { writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  mergeDuplicate,
  mergedRow,
  seedDuplicatePair,
  verifySplit,
} from "./duplicate-split";

test("smoke: add, dedupe, merge, unmerge, tour, persistence", async ({ page, context }) => {
  // Fresh profile: empty storage => tour auto-starts.
  await context.clearCookies();
  await page.goto("/");
  await page.evaluate(() => {
    localStorage.clear();
    indexedDB.deleteDatabase("vet-bill");
  });
  await page.reload();

  // Empty state visible; tour auto-started on the fresh profile.
  await expect(page.locator("#empty-state")).toBeVisible();
  await expect(page.locator(".introjs-tooltip")).toBeVisible({ timeout: 10_000 });

  // Step through all 6 tour tooltips, asserting each renders.
  for (let i = 0; i < 6; i++) {
    await expect(page.locator(".introjs-tooltip").first()).toBeVisible();
    const isLast = i === 5;
    await page.locator(isLast ? ".introjs-donebutton" : ".introjs-nextbutton").click();
  }
  await expect(page.locator(".introjs-tooltip")).toHaveCount(0);
  // Tour seen flag set => no auto-start on second load.
  await expect.poll(async () => page.evaluate(() => localStorage.getItem("tourSeen"))).toBe("1");
  await page.reload();
  await expect(page.locator("#empty-state")).toBeVisible();
  await expect(page.locator(".introjs-tooltip")).toHaveCount(0);

  // Add one entry via the form.
  await page.fill("#clinic", "Happy Paws Vet");
  await page.fill("#date", "2025-06-01");
  await page.fill("#description", "Annual checkup + vaccines");
  await page.fill("#total", "240");
  await page.fill("#insurance-paid", "180");
  await page.click("#add-btn");
  const row = page.locator('#case-body tr[data-entry-id]');
  await expect(row).toHaveCount(1);
  await expect(row.first()).toContainText("partial");
  await expect(page.locator("#summary-billed")).toContainText("$240.00");
  await expect(page.locator("#summary-paid")).toContainText("$180.00");
  await expect(page.locator("#summary-owed")).toContainText("$60.00");

  // Drop the same file twice => still one entry, one source, notice shown.
  const dir = join(tmpdir(), "vetbill-e2e");
  mkdirSync(dir, { recursive: true });
  const fileA = join(dir, "invoice.pdf");
  writeFileSync(fileA, "invoice-bytes-1");
  await page.setInputFiles("#file-input", fileA);
  await expect(page.locator('#case-body tr[data-entry-id]')).toHaveCount(2);
  await page.setInputFiles("#file-input", fileA);
  await expect(page.locator("#notice")).toContainText("already in the case");
  await expect(page.locator('#case-body tr[data-entry-id]')).toHaveCount(2);
  const srcCount = await page.locator('#case-body tr[data-entry-id]').nth(1).locator(".src").count();
  expect(srcCount).toBe(1);

  // Drop two distinct files with EOB-style lag + variant clinic spelling => flagged merge.
  // File-A entry (Jun, Happy Paws) must not be flagged; the Setter pair must.
  await seedDuplicatePair(page, { via: "files", dir });
  await mergeDuplicate(page);
  const merged = mergedRow(page);
  expect(await merged.locator(".src").count()).toBe(2);
  // Split installments are summed by default: $100 + $80 on the $500 charge.
  await expect(merged).toContainText("$180.00");
  await expect(merged).toContainText("Verify paid amounts");
  await verifySplit(page);

  // Unmerge restores two entries.
  await merged.locator("button", { hasText: "Unmerge" }).click();
  await expect(page.locator('#case-body tr[data-entry-id]')).toHaveCount(4);

  // Restart tour from the button and step through again.
  await page.click('[data-tour="restart-tour"]');
  await expect(page.locator(".introjs-tooltip")).toBeVisible({ timeout: 10_000 });
  for (let i = 0; i < 6; i++) {
    await expect(page.locator(".introjs-tooltip").first()).toBeVisible();
    const isLast = i === 5;
    await page.locator(isLast ? ".introjs-donebutton" : ".introjs-nextbutton").click();
  }
  await expect(page.locator(".introjs-tooltip")).toHaveCount(0);

  // Reload persistence: entries and blob bytes restored from IndexedDB.
  await page.reload();
  await expect(page.locator('#case-body tr[data-entry-id]')).toHaveCount(4);
  const hrefs = await page.locator('#case-body tr[data-entry-id] .src a').evaluateAll((as) =>
    (as as HTMLAnchorElement[]).map((a) => a.getAttribute("href")),
  );
  expect(hrefs.every((h) => h && h.startsWith("blob:"))).toBe(true);
});
