import { describe, expect, test } from "bun:test";
import {
  __resetIds,
  addEntry,
  caseTotals,
  createEntry,
  createStubForFile,
  dateGapDays,
  deleteEntry,
  derive,
  detachSource,
  entryInsurerPaid,
  entryOwnerPaid,
  isAdjustmentLine,
  paymentLineLabel,
  findCandidates,
  mergeEntries,
  needsVerification,
  normalizeEntry,
  pairKey,
  setEntryVerified,
  setPaymentAmount,
  setPaymentExcluded,
  unmergeEntry,
  type Entry,
} from "./case";

function e(over: Partial<Entry> & { id: string }): Entry {
  __resetIdsSilent();
  return {
    clinic: "",
    date: "2026-11-20",
    description: "",
    total: 0,
    insurancePaid: 0,
    sources: [],
    mergedCount: 1,
    aliases: [],
    ...over,
  };
}
let silenced = false;
function __resetIdsSilent() {
  if (!silenced) {
    silenced = true;
    __resetIds();
  }
}

describe("status derivation + precedence", () => {
  test("unpaid when nothing paid", () => {
    expect(derive({ total: 240, insurancePaid: 0 }).status).toBe("unpaid");
  });
  test("partial when some paid", () => {
    const d = derive({ total: 240, insurancePaid: 180 });
    expect(d.status).toBe("partial");
    expect(d.overpaid).toBe(false);
    expect(d.stillOwed).toBe(60);
    expect(d.coveragePct).toBeCloseTo(75);
  });
  test("paid exact", () => {
    const d = derive({ total: 240, insurancePaid: 240 });
    expect(d.status).toBe("paid");
    expect(d.overpaid).toBe(false);
    expect(d.stillOwed).toBe(0);
    expect(d.coveragePct).toBeCloseTo(100);
  });
  test("overpaid stays paid with flag", () => {
    const d = derive({ total: 240, insurancePaid: 300 });
    expect(d.status).toBe("paid");
    expect(d.overpaid).toBe(true);
    expect(d.stillOwed).toBe(0);
  });
  test("zero total with payments -> unknown + overpaid", () => {
    const d = derive({ total: 0, insurancePaid: 50 });
    expect(d.status).toBe("unknown");
    expect(d.overpaid).toBe(true);
    expect(d.stillOwed).toBe(0);
    expect(d.coveragePct).toBeNull();
  });
  test("zero total no payments -> unknown, no flag", () => {
    const d = derive({ total: 0, insurancePaid: 0 });
    expect(d.status).toBe("unknown");
    expect(d.overpaid).toBe(false);
    expect(d.coveragePct).toBeNull();
  });
});

describe("still-owed + coverage", () => {
  test("overpayment clamps owed to 0", () => {
    expect(derive({ total: 100, insurancePaid: 150 }).stillOwed).toBe(0);
  });
  test("coverage null at total 0, unclamped >100 on overpayment", () => {
    expect(derive({ total: 0, insurancePaid: 10 }).coveragePct).toBeNull();
    expect(derive({ total: 100, insurancePaid: 150 }).coveragePct).toBeCloseTo(150);
  });
});

describe("case totals", () => {
  test("sums billed/paid/owed and counts by status", () => {
    const entries = [
      e({ id: "a", total: 240, insurancePaid: 240 }),
      e({ id: "b", total: 200, insurancePaid: 50 }),
      e({ id: "c", total: 100, insurancePaid: 0 }),
      e({ id: "d", total: 0, insurancePaid: 0 }),
    ];
    const t = caseTotals(entries);
    expect(t.billed).toBe(540);
    expect(t.paid).toBe(290);
    expect(t.owed).toBe(150 + 100);
    expect(t.byStatus).toEqual({ paid: 1, partial: 1, unpaid: 1, unknown: 1 });
    expect(t.count).toBe(4);
  });
});

describe("exact-file dedupe", () => {
  test("same hash dropped twice -> one entry, one source, no merged badge", () => {
    const src = { hash: "h1", name: "invoice.pdf", size: 10, mime: "application/pdf" };
    const first = createEntry({ clinic: "Happy Paws Vet", date: "2026-11-20", total: 240, sources: [src], id: "e1" });
    const r1 = addEntry([], first);
    expect(r1.outcome).toBe("added");
    const dup = createEntry({ clinic: "Happy Paws Vet", date: "2026-11-20", total: 240, sources: [{ ...src }], id: "e2" });
    const r2 = addEntry(r1.entries, dup);
    expect(r2.outcome).toBe("duplicate");
    expect(r2.entries).toHaveLength(1);
    expect(r2.entries[0].sources).toHaveLength(1);
    expect(r2.entries[0].mergedCount).toBe(1);
  });
});

describe("candidate generation", () => {
  test("same total + EOB lag + differing clinic spelling is flagged", () => {
    const a = e({ id: "a", clinic: "Happy Paws Vet", date: "2026-11-01", total: 240 });
    const b = e({ id: "b", clinic: "Happy Paws Veterinary", date: "2026-11-20", total: 240 });
    expect(dateGapDays(a.date, b.date)).toBe(19);
    expect(findCandidates([a, b], new Set())).toHaveLength(1);
  });
  test("dismissed pair is not re-flagged", () => {
    const a = e({ id: "a", clinic: "Happy Paws Vet", date: "2026-11-01", total: 240 });
    const b = e({ id: "b", clinic: "Happy Paws Veterinary", date: "2026-11-20", total: 240 });
    const dismissed = new Set([pairKey("a", "b")]);
    expect(findCandidates([a, b], dismissed)).toHaveLength(0);
  });
  test("two distinct same-day/same-clinic/same-total charges are NOT flagged", () => {
    const a = e({ id: "a", clinic: "Happy Paws Vet", date: "2026-11-20", total: 120 });
    const b = e({ id: "b", clinic: "happy paws vet ", date: "2026-11-20", total: 120 });
    expect(findCandidates([a, b], new Set())).toHaveLength(0);
  });
  test("different totals are not flagged", () => {
    const a = e({ id: "a", clinic: "X", date: "2026-11-01", total: 240 });
    const b = e({ id: "b", clinic: "Y", date: "2026-11-05", total: 200 });
    expect(findCandidates([a, b], new Set())).toHaveLength(0);
  });
});

describe("merge / unmerge", () => {
  test("confirmed merge unions sources by hash, preserves aliases, counts payment once", () => {
    const a = e({
      id: "a", clinic: "Happy Paws Vet", date: "2026-11-01", total: 240, insurancePaid: 0,
      sources: [{ hash: "h1", name: "invoice.pdf", size: 1, mime: "application/pdf" }],
      aliases: ["Happy Paws Vet"],
    });
    const b = e({
      id: "b", clinic: "Happy Paws Veterinary", date: "2026-11-20", total: 240, insurancePaid: 180,
      sources: [{ hash: "h2", name: "eob.pdf", size: 1, mime: "application/pdf" }],
      aliases: ["Happy Paws Veterinary"],
    });
    const merged = mergeEntries([a, b], ["a", "b"]);
    expect(merged).toHaveLength(1);
    const m = merged[0];
    expect(m.mergedCount).toBe(2);
    expect(m.sources.map((s) => s.hash).sort()).toEqual(["h1", "h2"]);
    expect(m.aliases.sort()).toEqual(["Happy Paws Vet", "Happy Paws Veterinary"].sort());
    expect(m.insurancePaid).toBe(180);
    expect(derive(m).status).toBe("partial");
  });
  test("split payment marked count-separately sums", () => {
    const a = e({ id: "a", clinic: "X", date: "2026-11-01", total: 240, insurancePaid: 100 });
    const b = e({ id: "b", clinic: "X", date: "2026-11-10", total: 240, insurancePaid: 80 });
    const merged = mergeEntries([a, b], ["a", "b"], { countSeparately: true });
    expect(merged[0].insurancePaid).toBe(180);
  });
  test("unmerge restores pre-merge entries exactly", () => {
    const a = e({
      id: "a", clinic: "Happy Paws Vet", date: "2026-11-01", total: 240, insurancePaid: 0,
      sources: [{ hash: "h1", name: "invoice.pdf", size: 1, mime: "application/pdf" }],
      aliases: ["Happy Paws Vet"],
    });
    const b = e({
      id: "b", clinic: "Happy Paws Veterinary", date: "2026-11-20", total: 240, insurancePaid: 180,
      sources: [{ hash: "h2", name: "eob.pdf", size: 1, mime: "application/pdf" }],
      aliases: ["Happy Paws Veterinary"],
    });
    const merged = mergeEntries([a, b], ["a", "b"]);
    const restored = unmergeEntry(merged, merged[0].id);
    expect(restored).toHaveLength(2);
    expect(restored.map((x) => x.id).sort()).toEqual(["a", "b"]);
    const ra = restored.find((x) => x.id === "a")!;
    expect(ra).toEqual(normalizeEntry(a));
  });
});

describe("payment split for duplicate suspects", () => {
  test("$100 + $80 installments on a $240 suspect merge report $180 paid / $60 owed by default", () => {
    const a = e({
      id: "a", clinic: "Happy Paws Vet", date: "2026-11-01", total: 240, insurancePaid: 100,
      payments: [{ id: "p1", payer: "insurer", amount: 100 }],
    });
    const b = e({
      id: "b", clinic: "Happy Paws Veterinary", date: "2026-11-20", total: 240, insurancePaid: 80,
      payments: [{ id: "p2", payer: "insurer", amount: 80 }],
    });
    const merged = mergeEntries([a, b], ["a", "b"]);
    expect(merged).toHaveLength(1);
    const m = merged[0];
    expect(m.payments).toHaveLength(2);
    expect(m.insurancePaid).toBe(180);
    expect(entryInsurerPaid(m)).toBe(180);
    const d = derive(m);
    expect(d.status).toBe("partial");
    expect(d.stillOwed).toBe(60);
    expect(m.duplicateSuspect).toBe(true);
    expect(needsVerification(m)).toBe(true);
  });
  test("legacy scalar entries merge to the summed amount with no max default", () => {
    const a = e({ id: "a", clinic: "X", date: "2026-11-01", total: 240, insurancePaid: 100 });
    const b = e({ id: "b", clinic: "X", date: "2026-11-10", total: 240, insurancePaid: 80 });
    const m = mergeEntries([a, b], ["a", "b"])[0];
    expect(m.insurancePaid).toBe(180);
    expect(derive(m).stillOwed).toBe(60);
  });
  test("excluding one line reports the chosen single amount with the cache in sync", () => {
    const a = e({
      id: "a", clinic: "X", date: "2026-11-01", total: 240, insurancePaid: 100,
      payments: [{ id: "p1", payer: "insurer", amount: 100 }],
    });
    const b = e({
      id: "b", clinic: "X", date: "2026-11-10", total: 240, insurancePaid: 80,
      payments: [{ id: "p2", payer: "insurer", amount: 80 }],
    });
    const m = mergeEntries([a, b], ["a", "b"])[0];
    const excluded = setPaymentExcluded([m], m.id, "p1", true);
    expect(excluded[0].insurancePaid).toBe(80);
    expect(entryInsurerPaid(excluded[0])).toBe(80);
    expect(derive(excluded[0]).stillOwed).toBe(160);
    const included = setPaymentExcluded(excluded, m.id, "p1", false);
    expect(included[0].insurancePaid).toBe(180);
    expect(derive(included[0]).stillOwed).toBe(60);
  });
  test("totals reconcile with owner payments: billed = insurer + owner + owed", () => {
    const entry = createEntry({
      clinic: "X", date: "2026-11-01", total: 200, insurancePaid: 100, ownerPaid: 50,
    });
    const t = caseTotals([entry]);
    expect(t.insurerPaid).toBe(100);
    expect(t.ownerPaid).toBe(50);
    expect(t.paid).toBe(150);
    expect(t.owed).toBe(50);
    expect(t.billed).toBe(t.insurerPaid + t.ownerPaid + t.owed);
  });
  test("warning lifecycle: verified split is quiet; any payment edit re-arms it", () => {
    const a = e({
      id: "a", clinic: "X", date: "2026-11-01", total: 240, insurancePaid: 100,
      payments: [{ id: "p1", payer: "insurer", amount: 100 }],
    });
    const b = e({
      id: "b", clinic: "X", date: "2026-11-10", total: 240, insurancePaid: 80,
      payments: [{ id: "p2", payer: "insurer", amount: 80 }],
    });
    const m = mergeEntries([a, b], ["a", "b"])[0];
    expect(needsVerification(m)).toBe(true);
    const verified = setEntryVerified([m], m.id, true);
    expect(needsVerification(verified[0])).toBe(false);
    const edited = setPaymentAmount(verified, m.id, "p2", 90);
    expect(edited[0].insurancePaid).toBe(190);
    expect(needsVerification(edited[0])).toBe(true);
    const reverified = setEntryVerified(edited, m.id, true);
    expect(needsVerification(reverified[0])).toBe(false);
  });
  test("merge then unmerge restores exact pre-merge entries including payments", () => {
    const a = e({
      id: "a", clinic: "Happy Paws Vet", date: "2026-11-01", total: 240, insurancePaid: 100,
      payments: [{ id: "p1", payer: "insurer", amount: 100 }],
    });
    const b = e({
      id: "b", clinic: "Happy Paws Veterinary", date: "2026-11-20", total: 240, insurancePaid: 80,
      payments: [{ id: "p2", payer: "insurer", amount: 80 }],
    });
    const merged = mergeEntries([a, b], ["a", "b"]);
    const restored = unmergeEntry(merged, merged[0].id);
    expect(restored).toHaveLength(2);
    expect(restored.find((x) => x.id === "a")).toEqual(a);
    expect(restored.find((x) => x.id === "b")).toEqual(b);
  });
  test("legacy records normalize to a single installment line", () => {
    const legacy = e({ id: "a", clinic: "X", date: "2026-11-01", total: 240, insurancePaid: 180 });
    const n = normalizeEntry(legacy);
    expect(n.payments).toHaveLength(1);
    expect(entryInsurerPaid(n)).toBe(180);
    expect(entryOwnerPaid(n)).toBe(0);
    expect(n.insurancePaid).toBe(180);
  });
});

describe("negative lines are refunds/adjustments that net", () => {
  test("$100 plus -$20 on one entry nets to $80 paid", () => {
    const entry = createEntry({
      clinic: "X", date: "2026-11-01", total: 100, insurancePaid: 100, ownerPaid: -20,
    });
    expect(entry.payments).toHaveLength(2);
    expect(entryInsurerPaid(entry) + entryOwnerPaid(entry)).toBe(80);
    const d = derive(entry);
    expect(d.stillOwed).toBe(20);
    expect(d.coveragePct).toBeCloseTo(80);
    const t = caseTotals([entry]);
    expect(t.paid).toBe(80);
    expect(t.billed).toBe(t.paid + t.owed);
  });
  test("standalone -$20 on a $240 entry totals paid -$20 and owed $260", () => {
    const entry = createEntry({
      clinic: "X", date: "2026-11-01", total: 240, insurancePaid: -20,
    });
    expect(entryInsurerPaid(entry)).toBe(-20);
    const d = derive(entry);
    expect(d.status).toBe("unpaid");
    expect(d.stillOwed).toBe(260);
    expect(d.coveragePct).toBeCloseTo((-20 / 240) * 100);
    expect(240).toBe(entryInsurerPaid(entry) + d.stillOwed);
  });
  test("non-finite lines are dropped, never counted", () => {
    const entry = normalizeEntry(e({
      id: "n", total: 240, insurancePaid: 0,
      payments: [
        { id: "p1", payer: "insurer", amount: 100 },
        { id: "p2", payer: "insurer", amount: NaN },
      ],
    }));
    expect(entry.payments?.some((l) => Number.isNaN(l.amount))).toBe(false);
    expect(entryInsurerPaid(entry)).toBe(100);
    const kept = setPaymentAmount([entry], "n", "p1", NaN);
    expect(entryInsurerPaid(kept[0])).toBe(100);
  });
});

describe("refund/adjustment helpers + sanitisation", () => {
  test("isAdjustmentLine/paymentLineLabel truth table", () => {
    expect(isAdjustmentLine({ amount: -20 })).toBe(true);
    expect(paymentLineLabel({ amount: -20 })).toBe("refund/adjustment");
    for (const v of [0, 5, NaN, Infinity, -Infinity]) {
      expect(isAdjustmentLine({ amount: v })).toBe(false);
      expect(paymentLineLabel({ amount: v })).toBeNull();
    }
  });
  test("legacy scalar NaN sanitises to 0, no line", () => {
    const n = normalizeEntry(e({ id: "x", total: 240, insurancePaid: NaN }));
    expect(n.insurancePaid).toBe(0);
    expect(n.payments).toEqual([]);
    expect(Number.isFinite(entryInsurerPaid(n))).toBe(true);
  });
  test("legacy scalar -Infinity sanitises to 0", () => {
    const n = normalizeEntry(e({ id: "x", total: 240, insurancePaid: -Infinity }));
    expect(n.insurancePaid).toBe(0);
    expect(n.payments).toEqual([]);
  });
  test("legacy scalar finite negative yields one line", () => {
    const n = normalizeEntry(e({ id: "x", total: 240, insurancePaid: -20 }));
    expect(n.insurancePaid).toBe(-20);
    expect(n.payments).toHaveLength(1);
    expect(entryInsurerPaid(n)).toBe(-20);
  });
  test("non-finite lines dropped from payments", () => {
    const n = normalizeEntry(e({
      id: "n", total: 240, insurancePaid: 0,
      payments: [
        { id: "p1", payer: "insurer", amount: 100 },
        { id: "p2", payer: "insurer", amount: NaN },
        { id: "p3", payer: "insurer", amount: Infinity },
      ],
    }));
    expect(n.payments).toHaveLength(1);
    expect(entryInsurerPaid(n)).toBe(100);
  });
  test("setPaymentAmount non-finite leaves entries unchanged", () => {
    const entry = e({ id: "n", total: 240, insurancePaid: 100, payments: [{ id: "p1", payer: "insurer", amount: 100 }] });
    const kept = setPaymentAmount([entry], "n", "p1", NaN);
    expect(entryInsurerPaid(kept[0])).toBe(100);
    const kept2 = setPaymentAmount([entry], "n", "p1", Infinity);
    expect(entryInsurerPaid(kept2[0])).toBe(100);
  });
  test("preMerge sanitised recursively and unmerge restores finite", () => {
    const a = e({ id: "a", total: 240, insurancePaid: 100, payments: [{ id: "p1", payer: "insurer", amount: 100 }] });
    const b = e({ id: "b", total: 240, insurancePaid: 80, payments: [{ id: "p2", payer: "insurer", amount: NaN }] });
    const merged = mergeEntries([a, b], ["a", "b"])[0];
    // inject non-finite into preMerge snapshot manually via normalizeEntry? Instead normalize the merged
    const normalized = normalizeEntry(merged);
    // unmerge should yield finite
    const restored = unmergeEntry([normalized], normalized.id);
    const rb = restored.find((x) => x.id === "b")!;
    expect(entryInsurerPaid(rb)).toBe(0);
    expect(rb.payments?.some((l) => !Number.isFinite(l.amount))).toBe(false);
  });
  test("zero line retained but unlabelled and contributes 0", () => {
    const n = normalizeEntry(e({
      id: "z", total: 240, insurancePaid: 0,
      payments: [{ id: "p0", payer: "insurer", amount: 0 }],
    }));
    expect(n.payments).toHaveLength(1);
    expect(paymentLineLabel(n.payments![0])).toBeNull();
    expect(entryInsurerPaid(n)).toBe(0);
  });
  test("excluded negative line labelled but contributes 0", () => {
    const entry = e({
      id: "x", total: 240, insurancePaid: -20,
      payments: [{ id: "p1", payer: "insurer", amount: -20, excluded: true }],
    });
    expect(paymentLineLabel(entry.payments![0])).toBe("refund/adjustment");
    expect(entryInsurerPaid(entry)).toBe(0);
  });
  test("net-negative owed", () => {
    const entry = createEntry({ clinic: "X", date: "2026-11-01", total: 240, insurancePaid: -20 });
    const d = derive(entry);
    expect(entryInsurerPaid(entry)).toBe(-20);
    expect(d.status).toBe("unpaid");
    expect(d.stillOwed).toBe(260);
    expect(d.coveragePct).toBeCloseTo((-20 / 240) * 100);
    const t = caseTotals([entry]);
    expect(t.billed).toBe(t.paid + t.owed);
  });
  test("paid 0 case keeps stillOwed total and coverage 0", () => {
    const d = derive({ total: 100, insurancePaid: 0 });
    expect(d.stillOwed).toBe(100);
    expect(d.coveragePct).toBe(0);
  });
});

describe("delete / detach / stubs", () => {
  test("delete removes the entry", () => {
    const a = e({ id: "a", total: 10 });
    const b = e({ id: "b", total: 20 });
    expect(deleteEntry([a, b], "a")).toHaveLength(1);
  });
  test("detach removes one source, entry survives", () => {
    const a = e({
      id: "a", total: 240,
      sources: [
        { hash: "h1", name: "a.pdf", size: 1, mime: "application/pdf" },
        { hash: "h2", name: "b.pdf", size: 1, mime: "application/pdf" },
      ],
    });
    const out = detachSource([a], "a", "h1");
    expect(out[0].sources.map((s) => s.hash)).toEqual(["h2"]);
  });
  test("stub creation for unmatched drops", () => {
    const stub = createStubForFile({ hash: "hx", name: "scan.pdf", size: 5, mime: "application/pdf" }, "2026-11-20");
    expect(stub.sources).toHaveLength(1);
    expect(stub.total).toBe(0);
    expect(derive(stub).status).toBe("unknown");
  });
});
