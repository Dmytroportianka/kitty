import { expect, test } from "@playwright/test";

const review = {
  summary: "You were billed $240 and still owe $60.",
  findings: [
    { severity: "warning", title: "Balance remains", detail: "Insurance covered 75% of the checkup." },
    { severity: "info", title: "One document", detail: "The checkup has no receipt attached." },
  ],
  nextSteps: ["Pay the $60 balance", "Keep the insurer's EOB with this case"],
  draftLetter: "Dear Happy Paws Vet billing team,\n\nCould you confirm the remaining balance?\n\nThank you.",
};

const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET,POST,DELETE,OPTIONS",
  "access-control-allow-headers": "*",
};

async function freshProfile(page: import("@playwright/test").Page): Promise<void> {
  await page.goto("/");
  await page.evaluate(() => {
    localStorage.clear();
    indexedDB.deleteDatabase("vet-bill");
  });
  await page.reload();
  await page.evaluate(() => localStorage.setItem("tourSeen", "1"));
  await page.reload();
  await expect(page.locator("#empty-state")).toBeVisible();
}

async function addCheckup(page: import("@playwright/test").Page): Promise<void> {
  await page.fill("#clinic", "Happy Paws Vet");
  await page.fill("#date", "2025-01-20");
  await page.fill("#description", "Annual checkup + vaccines");
  await page.fill("#total", "240");
  await page.fill("#insurance-paid", "180");
  await page.click("#add-btn");
  await expect(page.locator("#summary-count")).toHaveText("1");
}

test("ember review: BYOK, one muse-ember request, structured render", async ({ page }) => {
  await freshProfile(page);

  // Without a key the panel sends you to Settings instead of firing a request.
  await page.click("#ember-review");
  await expect(page.locator("#settings")).toHaveAttribute("open", "");
  await expect(page.locator("#ember-status")).toContainText("Add your Model API key");

  await page.fill("#model-key", "sk-payg-test");
  await page.click("#model-key-save");
  await expect(page.locator("#model-key-status")).toContainText("Key saved");
  await expect(page.locator("#model-key")).toHaveValue("");

  await addCheckup(page);

  let requests = 0;
  let sent: Record<string, unknown> | null = null;
  await page.route("https://api.meta.ai/**", async (route) => {
    if (route.request().method() === "OPTIONS") {
      await route.fulfill({ status: 204, headers: cors });
      return;
    }
    requests += 1;
    sent = route.request().postDataJSON() as Record<string, unknown>;
    await route.fulfill({
      status: 200,
      headers: { ...cors, "content-type": "application/json" },
      body: JSON.stringify({
        model: "muse-ember-1.0",
        choices: [{ message: { role: "assistant", content: JSON.stringify(review) } }],
        usage: { prompt_tokens: 812, completion_tokens: 204 },
      }),
    });
  });

  await page.click("#ember-review");
  await expect(page.locator("#ember-result")).toBeVisible();
  await expect(page.locator("#ember-status")).toHaveText("Done — one request.");
  await expect(page.locator("#ember-summary")).toHaveText(review.summary);
  await expect(page.locator(".finding")).toHaveCount(2);
  await expect(page.locator(".sev.warning")).toHaveText("warning");
  await expect(page.locator("#ember-next li")).toHaveCount(2);
  await expect(page.locator("#ember-letter")).toContainText("Dear Happy Paws Vet billing team");
  await expect(page.locator("#ember-meta")).toContainText("muse-ember-1.0");
  await expect(page.locator("#ember-meta")).toContainText("812 in / 204 out");

  expect(requests).toBe(1);
  expect(sent).not.toBeNull();
  expect(sent!.model).toBe("muse-ember-1.0");
  const format = sent!.response_format as { type: string; json_schema: { strict: boolean } };
  expect(format.type).toBe("json_schema");
  expect(format.json_schema.strict).toBe(true);
  const user = (sent!.messages as { role: string; content: string }[])[1]!;
  const payload = JSON.parse(user.content) as { case: { totals: { billed: number }; entries: { documents: number }[] } };
  expect(payload.case.totals.billed).toBe(240);
  expect(payload.case.entries[0]!.documents).toBe(0);

  // A case edit invalidates the rendered review instead of leaving stale advice.
  await addCheckup(page);
  await expect(page.locator("#ember-result")).toBeHidden();
  await expect(page.locator("#ember-status")).toHaveText("Case changed — run the review again.");
});

test("ember review: HTTP 403 explains the pay-as-you-go key requirement", async ({ page }) => {
  await freshProfile(page);
  await page.click("#settings summary");
  await page.fill("#model-key", "sk-muse-code-subscription");
  await page.click("#model-key-save");
  await addCheckup(page);

  await page.route("https://api.meta.ai/**", async (route) => {
    if (route.request().method() === "OPTIONS") {
      await route.fulfill({ status: 204, headers: cors });
      return;
    }
    await route.fulfill({
      status: 403,
      headers: { ...cors, "content-type": "application/json" },
      body: JSON.stringify({ error: { message: "client_attestation_denied" } }),
    });
  });

  await page.click("#ember-review");
  await expect(page.locator("#ember-status")).toContainText("pay-as-you-go");
  await expect(page.locator("#ember-status")).not.toContainText("sk-muse-code-subscription");
  await expect(page.locator("#ember-result")).toBeHidden();
  await expect(page.locator("#ember-review")).toBeEnabled();
});
