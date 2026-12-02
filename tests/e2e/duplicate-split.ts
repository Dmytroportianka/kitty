import { expect, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Single home for the duplicate-split journey (seed → merge → verify → exclude).
 *
 * Both the smoke spec (file-drop seeding) and the visual moments (form seeding)
 * drive these steps, so the seed data and the [data-merge] / [data-verify] /
 * [data-excl] / [data-incl] selectors exist only here. visual.moments.json keeps
 * a static copy of the form-mode action lists for the outside-git screenshot
 * factory; the drift guard in visual.spec.ts fails if that copy diverges from
 * actionsForStage() below.
 */

export const DUPLICATE_SEED = {
  clinicA: "Setter Animal Hospital",
  clinicB: "Setter Animal Hosp.",
  dateA: "2025-01-05",
  dateB: "2025-01-20",
  description: "Surgery",
  total: "500",
  paidA: "100",
  paidB: "80",
} as const;

export type DuplicateStage =
  | "candidate"
  | "merged"
  | "verify-warning"
  | "payment-excluded"
  | "verified";

export type SeedTransport = { via: "form" } | { via: "files"; dir: string };

export const mergedRow = (page: Page) =>
  page.locator('#case-body tr[data-entry-id]', { hasText: "merged ×2" });

const candidate = (page: Page) =>
  page.locator(".cand").filter({ hasText: "Possible duplicate" });

async function fillSeedForm(
  page: Page,
  clinic: string,
  date: string,
  paid: string,
): Promise<void> {
  await page.fill("#clinic", clinic);
  await page.fill("#date", date);
  await page.fill("#description", DUPLICATE_SEED.description);
  await page.fill("#total", DUPLICATE_SEED.total);
  await page.fill("#insurance-paid", paid);
}

export async function seedDuplicatePair(
  page: Page,
  transport: SeedTransport = { via: "form" },
): Promise<void> {
  if (transport.via === "form") {
    await fillSeedForm(page, DUPLICATE_SEED.clinicA, DUPLICATE_SEED.dateA, DUPLICATE_SEED.paidA);
    await page.click("#add-btn");
    await fillSeedForm(page, DUPLICATE_SEED.clinicB, DUPLICATE_SEED.dateB, DUPLICATE_SEED.paidB);
    await page.click("#add-btn");
  } else {
    mkdirSync(transport.dir, { recursive: true });
    const fileB = join(transport.dir, "eob.pdf");
    const fileC = join(transport.dir, "receipt.pdf");
    writeFileSync(fileB, "eob-bytes-2");
    writeFileSync(fileC, "receipt-bytes-3");
    await fillSeedForm(page, DUPLICATE_SEED.clinicA, DUPLICATE_SEED.dateA, DUPLICATE_SEED.paidA);
    await page.setInputFiles("#file-input", fileB);
    await fillSeedForm(page, DUPLICATE_SEED.clinicB, DUPLICATE_SEED.dateB, DUPLICATE_SEED.paidB);
    await page.setInputFiles("#file-input", fileC);
  }
  await expect(candidate(page)).toHaveCount(1);
}

export async function mergeDuplicate(page: Page): Promise<void> {
  await page.click("[data-merge]");
  await expect(page.locator(".cand")).toHaveCount(0);
  await expect(mergedRow(page)).toHaveCount(1);
}

export async function verifySplit(page: Page): Promise<void> {
  await page.click("[data-verify]");
  await expect(mergedRow(page)).toContainText("split verified");
  await expect(mergedRow(page)).not.toContainText("Verify paid amounts");
}

export async function excludeFirstPayment(page: Page): Promise<void> {
  await page.click(".payline:first-of-type [data-excl]");
  await expect(page.locator(".payline.excl")).toHaveCount(1);
}

export async function includeExcludedPayment(page: Page): Promise<void> {
  await page.click(".payline.excl [data-incl]");
  await expect(page.locator(".payline.excl")).toHaveCount(0);
}

export async function reachStage(
  page: Page,
  stage: DuplicateStage,
  transport: SeedTransport = { via: "form" },
): Promise<void> {
  await seedDuplicatePair(page, transport);
  if (stage === "candidate") return;
  await mergeDuplicate(page);
  if (stage === "merged") return;
  await verifySplit(page);
  if (stage === "verified") return;
  await excludeFirstPayment(page);
  if (stage === "payment-excluded") return;
  await includeExcludedPayment(page);
}

export async function assertStage(page: Page, stage: DuplicateStage): Promise<void> {
  if (stage === "candidate") {
    await expect(page.locator(".cand")).toHaveCount(1);
    await expect(page.locator(".cand")).toContainText("Possible duplicate");
    await expect(page.locator("[data-merge]")).toHaveCount(1);
  } else if (stage === "merged") {
    await expect(mergedRow(page)).toHaveCount(1);
    await expect(mergedRow(page)).toContainText("$180.00");
    await expect(page.locator(".payline")).toHaveCount(2);
    await expect(page.locator(".payline.excl")).toHaveCount(0);
    await expect(page.locator("#notice")).toContainText("Merged");
  } else if (stage === "verify-warning") {
    await expect(mergedRow(page)).toContainText("Verify paid amounts");
    await expect(mergedRow(page)).not.toContainText("split verified");
    await expect(page.locator("[data-verify]")).toHaveCount(1);
    await expect(mergedRow(page)).toContainText("$180.00");
    await expect(page.locator(".payline.excl")).toHaveCount(0);
    await expect(page.locator("#notice")).toContainText("counted again");
  } else if (stage === "payment-excluded") {
    await expect(page.locator(".payline.excl")).toHaveCount(1);
    await expect(page.locator("#summary-paid")).toContainText("$80.00");
    await expect(mergedRow(page)).toContainText("Verify paid amounts");
    await expect(mergedRow(page)).not.toContainText("split verified");
  } else {
    await expect(mergedRow(page)).toContainText("split verified");
    await expect(mergedRow(page)).not.toContainText("Verify paid amounts");
    await expect(page.locator("[data-verify]")).toHaveCount(0);
  }
}

function seedActions(): string[] {
  const one = (clinic: string, date: string, paid: string): string[] => [
    `fill:#clinic=${clinic}`,
    `fill:#date=${date}`,
    `fill:#description=${DUPLICATE_SEED.description}`,
    `fill:#total=${DUPLICATE_SEED.total}`,
    `fill:#insurance-paid=${paid}`,
    "click:#add-btn",
  ];
  return [
    ...one(DUPLICATE_SEED.clinicA, DUPLICATE_SEED.dateA, DUPLICATE_SEED.paidA),
    ...one(DUPLICATE_SEED.clinicB, DUPLICATE_SEED.dateB, DUPLICATE_SEED.paidB),
  ];
}

/** Form-mode DSL copy of reachStage(); must match visual.moments.json. */
export function actionsForStage(stage: DuplicateStage): string[] {
  const actions = seedActions();
  if (stage === "candidate") return actions;
  actions.push("click:[data-merge]");
  if (stage === "merged") return actions;
  actions.push("click:[data-verify]");
  if (stage === "verified") return actions;
  actions.push("click:.payline:first-of-type [data-excl]");
  if (stage === "payment-excluded") return actions;
  actions.push("click:.payline.excl [data-incl]");
  return actions;
}

export function stageForMoment(name: string): DuplicateStage {
  const stage = name.replace("duplicate-split-", "");
  if (
    stage === "candidate" ||
    stage === "merged" ||
    stage === "verify-warning" ||
    stage === "payment-excluded" ||
    stage === "verified"
  ) {
    return stage;
  }
  throw new Error(`unknown duplicate-split moment: ${name}`);
}
