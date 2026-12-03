import { describe, expect, test } from "bun:test";
import { createEntry } from "./case";
import {
  EMBER_ENDPOINT,
  EMBER_MODEL,
  EmberError,
  buildCaseSnapshot,
  buildEmberRequest,
  describeHttpError,
  forgetEmberKey,
  loadEmberKey,
  parseEmberEnvelope,
  parseEmberJson,
  parseEmberReview,
  reviewCaseWithEmber,
  saveEmberKey,
  type KeyStorage,
} from "./ember";

const source = { hash: "deadbeef", name: "secret-invoice.pdf", size: 1234, mime: "application/pdf" };

function sampleEntries() {
  return [
    createEntry({
      clinic: "Setter Animal Hospital",
      date: "2025-01-05",
      description: "Surgery",
      total: 500,
      insurancePaid: 180,
      ownerPaid: 20,
      sources: [source],
      id: "e1",
    }),
    createEntry({
      clinic: "Happy Paws Vet",
      date: "2025-01-20",
      description: "Annual checkup",
      total: 240,
      insurancePaid: 180,
      id: "e2",
    }),
  ];
}

function fakeStorage(): KeyStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: (key) => void data.delete(key),
  };
}

const validReview = {
  summary: "You were billed $740 and owe $360.",
  findings: [
    { severity: "warning", title: "Balance remains", detail: "No owner payment is recorded for the surgery." },
    { severity: "made-up", title: "Still kept", detail: "Unknown severities fall back to info." },
    { severity: "info", title: "", detail: "dropped because the title is empty" },
  ],
  nextSteps: ["Confirm the balance with the clinic", ""],
  draftLetter: "Dear billing team, ...",
};

function apiPayload(content: string, usage: Record<string, number> = { prompt_tokens: 321, completion_tokens: 123 }) {
  return {
    model: EMBER_MODEL,
    choices: [{ message: { role: "assistant", content } }],
    usage,
  };
}

describe("buildCaseSnapshot", () => {
  test("sums the deterministic totals and never includes files", () => {
    const snapshot = buildCaseSnapshot(sampleEntries());
    expect(snapshot.totals).toEqual({
      billed: 740,
      insurerPaid: 360,
      ownerPaid: 20,
      stillOwed: 360,
      entries: 2,
    });
    expect(snapshot.entries[0]?.documents).toBe(1);
    expect(snapshot.entries[0]?.status).toBe("partial");
    expect(snapshot.entries[1]?.documents).toBe(0);
    const wire = JSON.stringify(snapshot);
    expect(wire).not.toContain("secret-invoice.pdf");
    expect(wire).not.toContain("deadbeef");
    expect(wire).not.toContain("mime");
  });

  test("keeps payment lines with their counted flag", () => {
    const entry = createEntry({
      clinic: "C",
      date: "2025-02-01",
      total: 100,
      insurancePaid: 80,
      id: "e3",
    });
    entry.payments = [
      { id: "p1", payer: "insurer", amount: 100 },
      { id: "p2", payer: "insurer", amount: 20, excluded: true },
    ];
    const snapshot = buildCaseSnapshot([entry]);
    expect(snapshot.entries[0]?.payments).toEqual([
      { payer: "insurer", amount: 100, counted: true },
      { payer: "insurer", amount: 20, counted: false },
    ]);
    expect(snapshot.entries[0]?.insurerPaid).toBe(100);
  });
});

describe("buildEmberRequest", () => {
  test("asks muse-ember-1.0 for strict structured output", () => {
    const request = buildEmberRequest(buildCaseSnapshot(sampleEntries())) as {
      model: string;
      messages: { role: string; content: string }[];
      response_format: {
        type: string;
        json_schema: { name: string; strict: boolean; schema: { additionalProperties: boolean; required: string[] } };
      };
    };
    expect(request.model).toBe(EMBER_MODEL);
    expect(request.response_format.type).toBe("json_schema");
    expect(request.response_format.json_schema.strict).toBe(true);
    expect(request.response_format.json_schema.schema.additionalProperties).toBe(false);
    expect(request.response_format.json_schema.schema.required).toContain("draftLetter");
    expect(request.messages[0]?.role).toBe("system");
    expect(request.messages[1]?.content).toContain('"billed":740');
  });
});

describe("parseEmberReview", () => {
  test("accepts a valid review and normalizes severities", () => {
    const review = parseEmberReview(validReview);
    expect(review.summary).toContain("$740");
    expect(review.findings).toHaveLength(2);
    expect(review.findings[1]?.severity).toBe("info");
    expect(review.nextSteps).toEqual(["Confirm the balance with the clinic"]);
  });

  test("rejects a review without a summary", () => {
    expect(() => parseEmberReview({ ...validReview, summary: "" })).toThrow(EmberError);
  });

  test("rejects a non-object", () => {
    expect(() => parseEmberReview("nope")).toThrow(EmberError);
  });
});

describe("parseEmberEnvelope / parseEmberJson", () => {
  test("extracts content and usage", () => {
    const { content, usage } = parseEmberEnvelope(apiPayload(JSON.stringify(validReview)));
    expect(JSON.parse(content).summary).toBe(validReview.summary);
    expect(usage).toEqual({ inputTokens: 321, outputTokens: 123 });
  });

  test("rejects an empty message", () => {
    expect(() => parseEmberEnvelope({ choices: [{ message: { content: "" } }] })).toThrow(EmberError);
    expect(() => parseEmberEnvelope({ nope: true })).toThrow(EmberError);
  });

  test("rejects non-JSON content", () => {
    expect(() => parseEmberJson("not json")).toThrow(EmberError);
  });
});

describe("describeHttpError", () => {
  test("explains the subscription-key refusal", () => {
    const err = describeHttpError(403, { error: { message: "client_attestation_denied" } });
    expect(err.status).toBe(403);
    expect(err.message).toContain("pay-as-you-go");
    expect(err.message).not.toContain("client_attestation_denied");
  });

  test("keeps a server detail for other statuses", () => {
    expect(describeHttpError(500, { error: { message: "upstream exploded" } }).message).toContain("upstream exploded");
    expect(describeHttpError(429, null).message).toContain("429");
  });

  test("points a billing failure at the billing page", () => {
    const err = describeHttpError(402, { error: { message: "billing_not_configured" } });
    expect(err.status).toBe(402);
    expect(err.message).toContain("dev.meta.ai/billing");
  });
});

describe("reviewCaseWithEmber", () => {
  test("sends one request with the key and parses the answer", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Response(JSON.stringify(apiPayload(JSON.stringify(validReview))), { status: 200 });
    }) as unknown as typeof fetch;

    const result = await reviewCaseWithEmber({ apiKey: "  test-key  ", entries: sampleEntries(), fetchImpl });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(EMBER_ENDPOINT);
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer test-key");
    expect(JSON.parse(String(calls[0]?.init.body)).model).toBe(EMBER_MODEL);
    expect(result.model).toBe(EMBER_MODEL);
    expect(result.review.summary).toContain("$740");
    expect(result.usage?.inputTokens).toBe(321);
  });

  test("requires a key", async () => {
    await expect(reviewCaseWithEmber({ apiKey: "  ", entries: [] })).rejects.toMatchObject({ kind: "no_key" });
  });

  test("maps a timeout and a network failure", async () => {
    const timeoutFetch = (async () => {
      throw new DOMException("timed out", "TimeoutError");
    }) as unknown as typeof fetch;
    await expect(
      reviewCaseWithEmber({ apiKey: "k", entries: [], fetchImpl: timeoutFetch }),
    ).rejects.toMatchObject({ kind: "timeout" });

    const networkFetch = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    await expect(
      reviewCaseWithEmber({ apiKey: "k", entries: [], fetchImpl: networkFetch }),
    ).rejects.toMatchObject({ kind: "network" });
  });

  test("surfaces an HTTP error without leaking the key", async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ error: { message: "denied" } }), { status: 401 })) as unknown as typeof fetch;
    try {
      await reviewCaseWithEmber({ apiKey: "super-secret-key", entries: [], fetchImpl });
      throw new Error("expected a rejection");
    } catch (err) {
      expect(err).toBeInstanceOf(EmberError);
      expect((err as EmberError).status).toBe(401);
      expect(String(err)).not.toContain("super-secret-key");
    }
  });
});

describe("key storage", () => {
  test("round-trips, trims, and forgets", () => {
    const storage = fakeStorage();
    expect(loadEmberKey(storage)).toBeNull();
    saveEmberKey(storage, "  sk-test  ");
    expect(loadEmberKey(storage)).toBe("sk-test");
    forgetEmberKey(storage);
    expect(loadEmberKey(storage)).toBeNull();
  });

  test("refuses to store an empty key", () => {
    expect(() => saveEmberKey(fakeStorage(), "   ")).toThrow(EmberError);
  });
});
