// Muse Ember case review — the one model call in Kitty.
//
// The deterministic flow (case.ts) owns every number. This module only turns
// the reconciled case into a compact, file-free snapshot, sends it to
// muse-ember-1.0 through the Meta Model API, and validates the structured
// answer. No retries: one click is one request.
import { caseTotals, derive, entryInsurerPaid, entryOwnerPaid, type Entry } from "./case";

export const EMBER_MODEL = "muse-ember-1.0";
export const EMBER_ENDPOINT = "https://api.meta.ai/v1/chat/completions";
export const EMBER_KEY_STORAGE = "kitty.modelApiKey";
export const EMBER_TIMEOUT_MS = 60_000;

/* ---------------- request ---------------- */

export interface SnapshotPayment {
  payer: string;
  amount: number;
  /** false => kept on the record but excluded from the totals */
  counted: boolean;
}

export interface SnapshotEntry {
  date: string;
  clinic: string;
  aliases: string[];
  description: string;
  billed: number;
  insurerPaid: number;
  ownerPaid: number;
  stillOwed: number;
  status: string;
  mergedFrom: number;
  duplicateSuspect: boolean;
  verified: boolean;
  documents: number;
  payments: SnapshotPayment[];
}

export interface CaseSnapshot {
  currency: "USD";
  totals: {
    billed: number;
    insurerPaid: number;
    ownerPaid: number;
    stillOwed: number;
    entries: number;
  };
  entries: SnapshotEntry[];
}

const usd = (n: number): number => (Number.isFinite(n) ? Math.round(n * 100) / 100 : 0);

/** File names, hashes, and bytes never leave the browser — only these fields do. */
export function buildCaseSnapshot(entries: Entry[]): CaseSnapshot {
  const totals = caseTotals(entries);
  return {
    currency: "USD",
    totals: {
      billed: usd(totals.billed),
      insurerPaid: usd(totals.insurerPaid),
      ownerPaid: usd(totals.ownerPaid),
      stillOwed: usd(totals.owed),
      entries: totals.count,
    },
    entries: entries.map((e) => {
      const d = derive(e);
      return {
        date: e.date,
        clinic: e.clinic,
        aliases: e.aliases,
        description: e.description,
        billed: usd(e.total),
        insurerPaid: usd(entryInsurerPaid(e)),
        ownerPaid: usd(entryOwnerPaid(e)),
        stillOwed: usd(d.stillOwed),
        status: d.status,
        mergedFrom: e.mergedCount,
        duplicateSuspect: Boolean(e.duplicateSuspect),
        verified: Boolean(e.verified),
        documents: e.sources.length,
        payments: (e.payments ?? []).map((p) => ({
          payer: p.payer,
          amount: usd(p.amount),
          counted: !p.excluded,
        })),
      };
    }),
  };
}

export const REVIEW_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "findings", "nextSteps", "draftLetter"],
  properties: {
    summary: { type: "string" },
    findings: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["severity", "title", "detail"],
        properties: {
          severity: { type: "string", enum: ["info", "warning", "critical"] },
          title: { type: "string" },
          detail: { type: "string" },
        },
      },
    },
    nextSteps: { type: "array", items: { type: "string" } },
    draftLetter: { type: "string" },
  },
} as const;

export const SYSTEM_PROMPT = [
  "You review veterinary bills for one pet owner.",
  "The input is a reconciled case in JSON, computed by a deterministic app; every amount is USD and already summed.",
  "Use only the supplied data. Never invent charges, payments, clinics, dates, or names.",
  "Plain language for someone who is not an accountant. No medical advice.",
  "summary: 2-4 sentences covering billed, insurer paid, owner paid, still owed, and the single most useful next action.",
  "findings: 0-6 items. Flag duplicate-looking charges, unpaid balances, overpayments, weak coverage, missing documents, and amount inconsistencies. Each needs a one-line title and a concrete detail.",
  "nextSteps: 2-6 concrete actions the owner can take.",
  "draftLetter: a short, polite letter to the clinic or insurer about the most important issue, using [placeholders] for unknown names and contacts.",
].join(" ");

export function buildEmberRequest(snapshot: CaseSnapshot): Record<string, unknown> {
  return {
    model: EMBER_MODEL,
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: JSON.stringify({ case: snapshot }) },
    ],
    response_format: {
      type: "json_schema",
      json_schema: { name: "VetBillReview", strict: true, schema: REVIEW_SCHEMA },
    },
  };
}

/* ---------------- response ---------------- */

export type Severity = "info" | "warning" | "critical";

export interface EmberFinding {
  severity: Severity;
  title: string;
  detail: string;
}

export interface EmberReview {
  summary: string;
  findings: EmberFinding[];
  nextSteps: string[];
  draftLetter: string;
}

export interface EmberUsage {
  inputTokens: number | null;
  outputTokens: number | null;
}

export interface EmberResult {
  model: string;
  review: EmberReview;
  usage: EmberUsage | null;
}

export type EmberErrorKind =
  | "no_key"
  | "network"
  | "timeout"
  | "aborted"
  | "http"
  | "parse";

export class EmberError extends Error {
  constructor(
    readonly kind: EmberErrorKind,
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "EmberError";
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const text = (v: unknown, max = 4000, fallback = ""): string =>
  typeof v === "string" ? v.slice(0, max) : fallback;

const SEVERITIES: readonly Severity[] = ["info", "warning", "critical"];

/** Validate the model's JSON; reject silently malformed shapes instead of rendering garbage. */
export function parseEmberReview(value: unknown): EmberReview {
  if (!isRecord(value)) throw new EmberError("parse", "Muse Ember returned an unexpected response shape.");
  const summary = text(value.summary, 2000).trim();
  const draftLetter = text(value.draftLetter, 8000).trim();
  if (!summary || !draftLetter) throw new EmberError("parse", "Muse Ember returned an incomplete review.");
  if (!Array.isArray(value.findings) || !Array.isArray(value.nextSteps)) {
    throw new EmberError("parse", "Muse Ember returned an unexpected response shape.");
  }
  const findings: EmberFinding[] = [];
  for (const f of value.findings.slice(0, 8)) {
    if (!isRecord(f)) continue;
    const severity = SEVERITIES.includes(f.severity as Severity) ? (f.severity as Severity) : "info";
    const title = text(f.title, 200).trim();
    const detail = text(f.detail, 1500).trim();
    if (title && detail) findings.push({ severity, title, detail });
  }
  const nextSteps = value.nextSteps
    .slice(0, 10)
    .map((s) => text(s, 600).trim())
    .filter(Boolean);
  return { summary, findings, nextSteps, draftLetter };
}

export function parseEmberEnvelope(payload: unknown): { content: string; usage: EmberUsage | null } {
  if (!isRecord(payload) || !Array.isArray(payload.choices)) {
    throw new EmberError("parse", "Muse Ember returned an unexpected response envelope.");
  }
  const choice = payload.choices[0];
  const message = isRecord(choice) && isRecord(choice.message) ? choice.message : null;
  const content = message ? text(message.content, 100_000, "") : "";
  if (!content) throw new EmberError("parse", "Muse Ember returned an empty message.");
  const usage = isRecord(payload.usage)
    ? {
        inputTokens: typeof payload.usage.prompt_tokens === "number" ? payload.usage.prompt_tokens : null,
        outputTokens:
          typeof payload.usage.completion_tokens === "number" ? payload.usage.completion_tokens : null,
      }
    : null;
  return { content, usage };
}

export function parseEmberJson(content: string): EmberReview {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new EmberError("parse", "Muse Ember returned text that is not JSON.");
  }
  return parseEmberReview(parsed);
}

function apiErrorMessage(payload: unknown): string {
  if (!isRecord(payload) || !isRecord(payload.error)) return "";
  return text(payload.error.message, 300).trim();
}

export function describeHttpError(status: number, payload: unknown): EmberError {
  const detail = apiErrorMessage(payload);
  if (status === 401 || status === 403) {
    return new EmberError(
      "http",
      `Muse Ember rejected the key (HTTP ${status}). Use a pay-as-you-go Model API key — Muse Code subscription keys are refused for direct API calls.`,
      status,
    );
  }
  if (status === 402) {
    return new EmberError(
      "http",
      "Meta Model API billing is not configured for this key (HTTP 402). Resolve billing at dev.meta.ai/billing, then try again.",
      status,
    );
  }
  if (status === 429) {
    return new EmberError("http", "Muse Ember is rate-limiting this key (HTTP 429). Try again shortly.", status);
  }
  return new EmberError(
    "http",
    `Muse Ember returned HTTP ${status}${detail ? `: ${detail}` : "."}`,
    status,
  );
}

/* ---------------- transport ---------------- */

export interface ReviewCaseOptions {
  apiKey: string;
  entries: Entry[];
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export async function reviewCaseWithEmber(options: ReviewCaseOptions): Promise<EmberResult> {
  const apiKey = options.apiKey.trim();
  if (!apiKey) throw new EmberError("no_key", "Add a Model API key first.");
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeout = AbortSignal.timeout(options.timeoutMs ?? EMBER_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;

  let response: Response;
  try {
    response = await fetchImpl(EMBER_ENDPOINT, {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(buildEmberRequest(buildCaseSnapshot(options.entries))),
      signal,
    });
  } catch (err) {
    const name = err instanceof DOMException ? err.name : "";
    if (name === "TimeoutError") {
      throw new EmberError("timeout", "Muse Ember did not answer in time. Try again.");
    }
    if (name === "AbortError") throw new EmberError("aborted", "Request cancelled.");
    throw new EmberError("network", "Could not reach api.meta.ai. Check your connection and try again.");
  }

  const raw = await response.text();
  let payload: unknown = null;
  try {
    payload = raw ? JSON.parse(raw) : null;
  } catch {
    payload = null;
  }
  if (!response.ok) throw describeHttpError(response.status, payload);

  const { content, usage } = parseEmberEnvelope(payload);
  return {
    model: EMBER_MODEL,
    review: parseEmberJson(content),
    usage,
  };
}

/* ---------------- key storage (browser only; never sent anywhere but api.meta.ai) ---------------- */

export interface KeyStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function loadEmberKey(storage: KeyStorage): string | null {
  try {
    const key = storage.getItem(EMBER_KEY_STORAGE);
    return key && key.trim() ? key.trim() : null;
  } catch {
    return null;
  }
}

export function saveEmberKey(storage: KeyStorage, key: string): void {
  const trimmed = key.trim();
  if (!trimmed) throw new EmberError("no_key", "Enter a Model API key first.");
  storage.setItem(EMBER_KEY_STORAGE, trimmed);
}

export function forgetEmberKey(storage: KeyStorage): void {
  try {
    storage.removeItem(EMBER_KEY_STORAGE);
  } catch {
    /* storage may be unavailable; nothing to forget */
  }
}
