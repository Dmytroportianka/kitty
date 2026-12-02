export type Status = "paid" | "partial" | "unpaid" | "unknown";

export interface FileSource {
  hash: string;
  name: string;
  size: number;
  mime: string;
}

export type Payer = "insurer" | "owner";

export function isAdjustmentLine(line: Pick<PaymentLine, "amount">): boolean {
  return Number.isFinite(line.amount) && line.amount < 0;
}

export function paymentLineLabel(line: Pick<PaymentLine, "amount">): "refund/adjustment" | null {
  return isAdjustmentLine(line) ? "refund/adjustment" : null;
}

export interface PaymentLine {
  id: string;
  payer: Payer;
  amount: number;
  /** true => kept for the record but not counted in paid/owed */
  excluded?: boolean;
}

export interface Entry {
  id: string;
  clinic: string;
  /** YYYY-MM-DD */
  date: string;
  description: string;
  total: number;
  /** cache of the non-excluded insurer installments; kept in sync by every writer */
  insurancePaid: number;
  /** per-installment payments (insurer/owner). Absent on legacy records. */
  payments?: PaymentLine[];
  /** true when created by merging duplicate suspects; cleared only by unmerge */
  duplicateSuspect?: boolean;
  /** owner confirmed the payment split is correct; any payment edit re-arms it */
  verified?: boolean;
  sources: FileSource[];
  /** 1 = single, >= 2 = merged badge "merged ×N" */
  mergedCount: number;
  /** all distinct clinic spellings folded into this entry */
  aliases: string[];
  /** exact snapshot of entries folded into this one; used by unmerge */
  preMerge?: Entry[];
  dismissed?: never;
}

export interface Derived {
  status: Status;
  overpaid: boolean;
  stillOwed: number;
  /** null when total is 0; unclamped so overpayment yields >100 */
  coveragePct: number | null;
}

let idCounter = 0;
export function makeId(prefix = "e"): string {
  idCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${idCounter}`;
}
/** test-only reset so ids stay deterministic-ish */
export function __resetIds(): void {
  idCounter = 0;
}

/** Non-excluded insurer installments (falls back to the scalar on legacy records). */
export function entryInsurerPaid(e: Pick<Entry, "insurancePaid"> & { payments?: PaymentLine[] }): number {
  if (!Array.isArray(e.payments)) return Number.isFinite(e.insurancePaid) ? e.insurancePaid : 0;
  return e.payments
    .filter((l) => l.payer === "insurer" && !l.excluded && Number.isFinite(l.amount))
    .reduce((n, l) => n + l.amount, 0);
}

/** Non-excluded owner installments (0 on legacy records, which predate owner splits). */
export function entryOwnerPaid(e: { payments?: PaymentLine[] }): number {
  if (!Array.isArray(e.payments)) return 0;
  return e.payments
    .filter((l) => l.payer === "owner" && !l.excluded && Number.isFinite(l.amount))
    .reduce((n, l) => n + l.amount, 0);
}

/** Re-sync the insurancePaid cache after a payment change. */
export function syncEntry<T extends Entry>(e: T): T {
  return { ...e, insurancePaid: entryInsurerPaid(e) };
}

/** Backfill installments for legacy records; re-sync the cache otherwise. */
export function normalizeEntry(e: Entry): Entry {
  // Deep-copy verbatim (including preMerge) before backfill; never recurse into
  // preMerge snapshots — they are read-only and keep their original ids/amounts.
  return ensurePayments(cloneEntry(e));
}

/** Ensure an entry has a payments array (legacy migration + max-merged repair). Never mutates input; does not recurse into preMerge. */
export function ensurePayments(e: Entry): Entry {
  const total = Number.isFinite(e.total) ? e.total : 0;
  if (Array.isArray(e.payments)) {
    const payments = e.payments.filter((l) => l && Number.isFinite(l.amount)).map((l) => ({ ...l }));
    return syncEntry({ ...e, total, payments, preMerge: e.preMerge });
  }
  // Legacy merged entry: rebuild summed duplicateSuspect lines from preMerge snapshots.
  if (Array.isArray(e.preMerge) && e.preMerge.length >= 2) {
    const lines: PaymentLine[] = [];
    for (const p of e.preMerge) {
      if (Array.isArray(p.payments) && p.payments.length > 0) {
        for (const l of p.payments) {
          if (l && Number.isFinite(l.amount)) {
            lines.push({ id: makeId("p"), payer: l.payer, amount: l.amount, excluded: l.excluded });
          }
        }
      } else {
        const amt = Number.isFinite(p.insurancePaid) ? p.insurancePaid : 0;
        if (amt !== 0) {
          lines.push({ id: makeId("p"), payer: "insurer", amount: amt });
        }
      }
    }
    return syncEntry({ ...e, total, payments: lines, duplicateSuspect: true, preMerge: e.preMerge });
  }
  const scalar = Number.isFinite(e.insurancePaid) ? e.insurancePaid : 0;
  const payments: PaymentLine[] =
    scalar !== 0 ? [{ id: makeId("p"), payer: "insurer", amount: scalar }] : [];
  return syncEntry({ ...e, total, insurancePaid: scalar, payments, preMerge: e.preMerge });
}

/** True when a duplicate-suspect merge still needs an owner eyeball on the split. */
export function needsVerification(e: Entry): boolean {
  return !!e.duplicateSuspect && !e.verified && (e.payments?.length ?? 0) > 0;
}

export function derive(
  e: Pick<Entry, "total" | "insurancePaid"> & { payments?: PaymentLine[] },
): Derived {
  const total = e.total;
  const paid = Array.isArray(e.payments) ? entryInsurerPaid(e) + entryOwnerPaid(e) : e.insurancePaid;
  if (!(total > 0)) {
    return {
      status: "unknown",
      overpaid: paid > 0,
      stillOwed: 0,
      coveragePct: null,
    };
  }
  if (paid >= total) {
    return {
      status: "paid",
      overpaid: paid > total,
      stillOwed: 0,
      coveragePct: (paid / total) * 100,
    };
  }
  if (paid > 0) {
    return {
      status: "partial",
      overpaid: false,
      stillOwed: total - paid,
      coveragePct: (paid / total) * 100,
    };
  }
  return {
    status: "unpaid",
    overpaid: false,
    stillOwed: total - paid,
    coveragePct: (paid / total) * 100,
  };
}

export interface CaseTotals {
  billed: number;
  /** insurer + owner, non-excluded (legacy alias kept for the summary) */
  paid: number;
  insurerPaid: number;
  ownerPaid: number;
  owed: number;
  byStatus: Record<Status, number>;
  count: number;
}

export function caseTotals(entries: Entry[]): CaseTotals {
  let billed = 0;
  let insurerPaid = 0;
  let ownerPaid = 0;
  let owed = 0;
  const byStatus: Record<Status, number> = { paid: 0, partial: 0, unpaid: 0, unknown: 0 };
  for (const e of entries) {
    const d = derive(e);
    billed += e.total;
    insurerPaid += entryInsurerPaid(e);
    ownerPaid += entryOwnerPaid(e);
    owed += d.stillOwed;
    byStatus[d.status] += 1;
  }
  return { billed, paid: insurerPaid + ownerPaid, insurerPaid, ownerPaid, owed, byStatus, count: entries.length };
}

export interface AddResult {
  entries: Entry[];
  entryId: string;
  /** "added" | "duplicate" (same file hash already in case) */
  outcome: "added" | "duplicate";
}

/** Normalize clinic names for "same clinic" checks (case/space/punct insensitive). */
export function normClinic(s: string): string {
  return s.trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

/** Days between two YYYY-MM-DD dates (absolute). NaN-safe: returns Infinity. */
export function dateGapDays(a: string, b: string): number {
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (Number.isNaN(ta) || Number.isNaN(tb)) return Infinity;
  return Math.abs(ta - tb) / 86400000;
}

export const DUPLICATE_WINDOW_DAYS = 45;

export function createEntry(input: {
  clinic: string;
  date: string;
  description?: string;
  total: number;
  insurancePaid?: number;
  ownerPaid?: number;
  sources?: FileSource[];
  id?: string;
}): Entry {
  const clinic = input.clinic ?? "";
  const ins = input.insurancePaid ?? 0;
  const own = input.ownerPaid ?? 0;
  const payments: PaymentLine[] = [];
  if (Number.isFinite(ins) && ins !== 0)
    payments.push({ id: makeId("p"), payer: "insurer", amount: ins });
  if (Number.isFinite(own) && own !== 0)
    payments.push({ id: makeId("p"), payer: "owner", amount: own });
  return {
    id: input.id ?? makeId(),
    clinic,
    date: input.date,
    description: input.description ?? "",
    total: input.total,
    insurancePaid: Number.isFinite(ins) ? ins : 0,
    payments,
    sources: input.sources ? [...input.sources] : [],
    mergedCount: 1,
    aliases: clinic ? [clinic] : [],
  };
}

/** A dropped file with no matching form data becomes an editable stub (total 0 => unknown). */
export function createStubForFile(source: FileSource, date: string): Entry {
  return {
    id: makeId("stub"),
    clinic: "",
    date,
    description: `Unmatched drop: ${source.name}`,
    total: 0,
    insurancePaid: 0,
    payments: [],
    sources: [source],
    mergedCount: 1,
    aliases: [],
  };
}

/**
 * Add an entry. Exact-file dedupe: if any existing entry already holds a
 * source with the same hash, the drop is a no-op duplicate (one entry,
 * exactly one source, no merged badge).
 */
export function addEntry(entries: Entry[], entry: Entry): AddResult {
  const hashes = new Set(entry.sources.map((s) => s.hash));
  for (const e of entries) {
    if (e.sources.some((s) => hashes.has(s.hash))) {
      return { entries: [...entries], entryId: e.id, outcome: "duplicate" };
    }
  }
  return { entries: [...entries, entry], entryId: entry.id, outcome: "added" };
}

export type DismissKey = string;

export function pairKey(a: string, b: string): string {
  return [a, b].sort().join("|");
}

/**
 * Candidate duplicate pairs: same total (>0), dates within the EOB lag window,
 * but NOT two distinct same-day/same-clinic/same-total charges (those are
 * plausibly two real services, so never auto-flag). Dismissed pairs are excluded.
 */
export function findCandidates(entries: Entry[], dismissed: Set<DismissKey>): Array<[Entry, Entry]> {
  const out: Array<[Entry, Entry]> = [];
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const a = entries[i];
      const b = entries[j];
      if (!(a.total > 0 && b.total > 0)) continue;
      if (a.total !== b.total) continue;
      const gap = dateGapDays(a.date, b.date);
      if (!(gap <= DUPLICATE_WINDOW_DAYS)) continue;
      const sameDay = a.date === b.date;
      const sameClinic = normClinic(a.clinic) !== "" && normClinic(a.clinic) === normClinic(b.clinic);
      if (sameDay && sameClinic) continue; // distinct services: never flag
      if (dismissed.has(pairKey(a.id, b.id))) continue;
      out.push([a, b]);
    }
  }
  return out;
}

/** Installments carried into a merge: per-line clones, or one line from the scalar. */
function linesForMerge(p: Entry): PaymentLine[] {
  if (Array.isArray(p.payments) && p.payments.length > 0)
    return p.payments.filter((l) => l && Number.isFinite(l.amount)).map((l) => ({ ...l }));
  if (Number.isFinite(p.insurancePaid) && p.insurancePaid !== 0)
    return [{ id: makeId("p"), payer: "insurer", amount: p.insurancePaid }];
  return [];
}

/**
 * Confirm a merge. Sources unioned by hash, clinic aliases preserved,
 * mergedCount summed. Every installment is kept and counted by default, so a
 * charge paid across statements reports the full paid amount; the owner
 * excludes a single line only when that installment truly is a duplicate.
 * `opts.countSeparately` is accepted but ignored (summing is the behavior).
 */
export function mergeEntries(
  entries: Entry[],
  ids: string[],
  opts?: { countSeparately?: boolean },
): Entry[] {
  void opts;
  const set = new Set(ids);
  const picked = entries.filter((e) => set.has(e.id));
  if (picked.length < 2) return [...entries];
  const rest = entries.filter((e) => !set.has(e.id));
  const byHash = new Map<string, FileSource>();
  for (const p of picked) for (const s of p.sources) if (!byHash.has(s.hash)) byHash.set(s.hash, s);
  const aliases: string[] = [];
  for (const p of picked)
    for (const a of p.aliases) if (!aliases.includes(a)) aliases.push(a);
  const total = Math.max(...picked.map((p) => p.total));
  const payments = picked.flatMap(linesForMerge);
  const mergedCount = picked.reduce((n, p) => n + p.mergedCount, 0);
  // Representative clinic/date: prefer the earliest-date entry's clinic.
  const sorted = [...picked].sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
  const merged: Entry = {
    id: makeId("m"),
    clinic: sorted[0].clinic,
    date: sorted[0].date,
    description: picked.map((p) => p.description).filter(Boolean).join(" + ") || "Merged entry",
    total,
    insurancePaid: payments
      .filter((l) => l.payer === "insurer" && !l.excluded)
      .reduce((n, l) => n + l.amount, 0),
    payments,
    duplicateSuspect: true,
    verified: false,
    sources: [...byHash.values()],
    mergedCount,
    aliases,
    preMerge: picked.map(cloneEntry),
  };
  return [...rest, merged];
}

/** Flip one installment between counted and excluded; re-arms verification. */
export function setPaymentExcluded(
  entries: Entry[],
  entryId: string,
  paymentId: string,
  excluded: boolean,
): Entry[] {
  return entries.map((e) => {
    if (e.id !== entryId || !Array.isArray(e.payments)) return e;
    if (!e.payments.some((l) => l.id === paymentId)) return e;
    const payments = e.payments.map((l) => (l.id === paymentId ? { ...l, excluded } : l));
    return { ...syncEntry({ ...e, payments }), verified: false };
  });
}

/** Change one installment amount; re-arms verification. Non-finite amounts are rejected. */
export function setPaymentAmount(
  entries: Entry[],
  entryId: string,
  paymentId: string,
  amount: number,
): Entry[] {
  if (!Number.isFinite(amount)) return [...entries];
  return entries.map((e) => {
    if (e.id !== entryId || !Array.isArray(e.payments)) return e;
    if (!e.payments.some((l) => l.id === paymentId)) return e;
    const payments = e.payments.map((l) => (l.id === paymentId ? { ...l, amount } : l));
    return { ...syncEntry({ ...e, payments }), verified: false };
  });
}

/** Owner confirms (or re-opens) the payment split on an entry. */
export function setEntryVerified(entries: Entry[], entryId: string, verified: boolean): Entry[] {
  return entries.map((e) => (e.id === entryId ? { ...e, verified } : e));
}

/** Deep clone an entry (sources, aliases, payments, nested preMerge). */
export function cloneEntry(e: Entry): Entry {
  return {
    ...e,
    sources: e.sources.map((s) => ({ ...s })),
    aliases: [...e.aliases],
    payments: Array.isArray(e.payments) ? e.payments.map((l) => ({ ...l })) : e.payments,
    preMerge: Array.isArray(e.preMerge) ? e.preMerge.map(cloneEntry) : e.preMerge,
  };
}

/** Restore the exact pre-merge entries. */
export function unmergeEntry(entries: Entry[], mergedId: string): Entry[] {
  const idx = entries.findIndex((e) => e.id === mergedId);
  if (idx < 0) return [...entries];
  const m = entries[idx];
  if (!m.preMerge || m.preMerge.length === 0) return [...entries];
  const restored = m.preMerge.map((p) => normalizeEntry(cloneEntry(p)));
  return [...entries.slice(0, idx), ...restored, ...entries.slice(idx + 1)];
}

export function deleteEntry(entries: Entry[], id: string): Entry[] {
  return entries.filter((e) => e.id !== id);
}

/** Remove one file source from an entry (per-source detach). Entry survives with 0 sources. */
export function detachSource(entries: Entry[], entryId: string, hash: string): Entry[] {
  return entries.map((e) =>
    e.id === entryId ? { ...e, sources: e.sources.filter((s) => s.hash !== hash) } : e,
  );
}

export async function hashBytes(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as unknown as BufferSource);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
