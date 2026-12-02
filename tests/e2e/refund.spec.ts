import { expect, test } from "@playwright/test";

test("negative line labels as refund/adjustment; $100 plus -$20 nets to $80", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    localStorage.setItem("tourSeen", "1");
    localStorage.clear();
    indexedDB.deleteDatabase("vet-bill");
  });
  await page.reload();
  await page.evaluate(() => localStorage.setItem("tourSeen", "1"));
  await page.reload();
  await expect(page.locator("#empty-state")).toBeVisible();

  await page.fill("#clinic", "Refund Clinic");
  await page.fill("#date", "2026-11-20");
  await page.fill("#description", "Visit with refund");
  await page.fill("#total", "100");
  await page.fill("#insurance-paid", "100");
  await page.fill("#owner-paid", "-20");
  await page.click("#add-btn");

  const row = page.locator('#case-body tr[data-entry-id]');
  await expect(row).toHaveCount(1);
  // Finite negative line carries the explicit owner-readable label.
  await expect(row.first()).toContainText("refund/adjustment");
  await expect(row.first()).toContainText("$-20.00");
  // Netting: $100 + -$20 = $80 paid, so $20 still owed on a $100 bill.
  await expect(row.first()).toContainText("$20.00");
  // Adjustment lines carry the visual distinction, not just muted text.
  await expect(row.first().locator(".payline.adjustment")).toHaveCount(1);
  await expect(row.first().locator(".payline.adjustment .badge.adjustment")).toHaveCount(1);
  await expect(row.first().locator(".badge.adjustment")).toHaveCount(2);
  await expect(page.locator("#summary-owner-paid .badge.adjustment")).toHaveCount(1);
  // Coverage label is distinct from the status badge.
  await expect(row.first()).toContainText("coverage: 80% of billed paid");
  await expect(row.first()).toContainText("partial");
  await expect(page.locator("#summary-owed")).toContainText("$20.00");
  await expect(page.locator("#form-section")).toContainText("refund/adjustment");
});
