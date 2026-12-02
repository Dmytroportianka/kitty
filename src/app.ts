import introJs from "intro.js";
import {
  addEntry,
  caseTotals,
  createEntry,
  createStubForFile,
  deleteEntry,
  derive,
  detachSource,
  entryOwnerPaid,
  findCandidates,
  hashBytes,
  isAdjustmentLine,
  makeId,
  mergeEntries,
  paymentLineLabel,
  needsVerification,
  normalizeEntry,
  pairKey,
  setEntryVerified,
  setPaymentExcluded,
  syncEntry,
  unmergeEntry,
  type DismissKey,
  type Entry,
  type FileSource,
  type PaymentLine,
} from "./case";

const TOUR_SEEN_KEY = "tourSeen";
const DISMISSED_KEY = "vetbill.dismissed";

const $ = <T extends HTMLElement = HTMLElement>(sel: string): T => {
  const el = document.querySelector<T>(sel);
  if (!el) throw new Error(`missing element ${sel}`);
  return el;
};

const money = (n: number): string =>
  `$${n.toFixed(2)}`;

/* ---------------- IndexedDB: entries + blob bytes survive reload ---------------- */

interface BlobRec {
  hash: string;
  name: string;
  mime: string;
  size: number;
  bytes: ArrayBuffer;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("vet-bill", 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("entries")) db.createObjectStore("entries", { keyPath: "id" });
      if (!db.objectStoreNames.contains("blobs")) db.createObjectStore("blobs", { keyPath: "hash" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbAll(db: IDBDatabase, store: string): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, "readonly");
    const req = tx.objectStore(store).getAll();
    req.onsuccess = () => resolve(req.result as unknown[]);
    req.onerror = () => reject(req.error);
  });
}

async function idbPut(db: IDBDatabase, store: string, value: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, "readwrite");
    tx.objectStore(store).put(value as never);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbClear(db: IDBDatabase, store: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, "readwrite");
    tx.objectStore(store).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/* ---------------- state ---------------- */

let db: IDBDatabase;
let entries: Entry[] = [];
let dismissed = new Set<DismissKey>();
let editingId: string | null = null;
const blobUrls = new Map<string, string>();

try {
  dismissed = new Set(JSON.parse(localStorage.getItem(DISMISSED_KEY) ?? "[]") as string[]);
} catch {
  dismissed = new Set();
}

function saveDismissed(): void {
  localStorage.setItem(DISMISSED_KEY, JSON.stringify([...dismissed]));
}

async function persist(): Promise<void> {
  await idbClear(db, "entries");
  for (const e of entries) await idbPut(db, "entries", e);
}

function notice(msg: string, kind: "info" | "" = "info"): void {
  const el = $("#notice");
  el.textContent = msg;
  el.className = kind;
}

/* ---------------- files ---------------- */

async function fileToSource(file: File): Promise<{ source: FileSource; bytes: ArrayBuffer }> {
  const bytes = await file.arrayBuffer();
  const hash = await hashBytes(new Uint8Array(bytes));
  return { source: { hash, name: file.name, size: file.size, mime: file.type || "application/octet-stream" }, bytes };
}

function formValues(): {
  clinic: string;
  date: string;
  description: string;
  total: number;
  paid: number;
  ownerPaid: number;
} {
  const num = (sel: string): number => {
    const el = $<HTMLInputElement>(sel);
    return el.value === "" ? 0 : el.valueAsNumber;
  };
  return {
    clinic: $<HTMLInputElement>("#clinic").value.trim(),
    date: $<HTMLInputElement>("#date").value,
    description: $<HTMLInputElement>("#description").value.trim(),
    total: num("#total"),
    paid: num("#insurance-paid"),
    ownerPaid: num("#owner-paid"),
  };
}

/** type=number inputs report typed garbage (abc/Infinity) as "" — use validity to tell blank from invalid. */
function formHasBadNumber(): boolean {
  for (const sel of ["#total", "#insurance-paid", "#owner-paid"]) {
    const el = document.querySelector<HTMLInputElement>(sel);
    if (!el) continue;
    if (el.validity.badInput) return true;
    if (el.value !== "" && !Number.isFinite(el.valueAsNumber)) return true;
  }
  return false;
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function placeEntry(entry: Entry): void {
  const r = addEntry(entries, entry);
  entries = r.entries;
  if (r.outcome === "duplicate") notice("That file is already in the case — kept once, not double-counted.");
  else notice("");
}

async function handleFiles(files: FileList | File[]): Promise<void> {
  const list = [...files];
  if (list.length === 0) return;
  if (formHasBadNumber()) {
    notice("Enter valid numbers — paid amounts with invalid input were not saved.");
    return;
  }
  const v = formValues();
  for (const file of list) {
    const { source, bytes } = await fileToSource(file);
    await idbPut(db, "blobs", { hash: source.hash, name: source.name, mime: source.mime, size: source.size, bytes } satisfies BlobRec);
    let entry: Entry;
    if (v.total > 0) {
      entry = createEntry({
        clinic: v.clinic,
        date: v.date || today(),
        description: v.description,
        total: v.total,
        insurancePaid: v.paid,
        ownerPaid: v.ownerPaid,
        sources: [source],
      });
    } else {
      entry = createStubForFile(source, v.date || today());
    }
    placeEntry(entry);
  }
  await persist();
  render();
}

/* ---------------- render ---------------- */

function statusBadge(e: Entry): string {
  const d = derive(e);
  const parts = [`<span class="badge ${d.status}">${d.status}</span>`];
  if (e.mergedCount > 1) parts.push(`<span class="badge merged">merged ×${e.mergedCount}</span>`);
  if (d.overpaid) parts.push(`<span class="badge overpaid">overpaid</span>`);
  return parts.join(" ");
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function sourceUrl(hash: string): string {
  const cached = blobUrls.get(hash);
  if (cached) return cached;
  void openDb().then(async (d) => {
    const all = (await idbAll(d, "blobs")) as BlobRec[];
    const rec = all.find((r) => r.hash === hash);
    if (rec) {
      const url = URL.createObjectURL(new Blob([rec.bytes], { type: rec.mime }));
      blobUrls.set(hash, url);
      render();
    }
  });
  return "#";
}

export function render(): void {
  const t = caseTotals(entries);
  $("#summary-billed").textContent = money(t.billed);
  $("#summary-paid").innerHTML = paymentLineLabel({ amount: t.insurerPaid })
    ? `${money(t.insurerPaid)} <span class="badge adjustment">refund/adjustment</span>`
    : money(t.insurerPaid);
  $("#summary-owner-paid").innerHTML = paymentLineLabel({ amount: t.ownerPaid })
    ? `${money(t.ownerPaid)} <span class="badge adjustment">refund/adjustment</span>`
    : money(t.ownerPaid);
  $("#summary-owed").textContent = money(t.owed);
  $("#summary-count").textContent = String(t.count);

  const empty = entries.length === 0;
  $("#empty-state").hidden = !empty;
  $("#case-table").hidden = empty;

  const body = $("#case-body");
  body.innerHTML = "";
  for (const e of entries) {
    const d = derive(e);
    const tr = document.createElement("tr");
    tr.dataset.entryId = e.id;
    const cov = d.coveragePct === null ? "—" : `${d.coveragePct.toFixed(0)}%`;
    const srcs = e.sources
      .map(
        (s) =>
          `<span class="src"><a href="${sourceUrl(s.hash)}" download="${escapeHtml(s.name)}">${escapeHtml(s.name)}</a>` +
          `<button type="button" data-detach="${s.hash}" title="Remove this file from the entry">×</button></span>`,
      )
      .join("") || `<span class="muted">none</span>`;
    const canUnmerge = e.preMerge && e.preMerge.length > 0;
    const payLines = (e.payments ?? [])
      .map((p) => {
        const label = paymentLineLabel(p);
        const refundTag = label ? ` <span class="badge adjustment">${label}</span>` : "";
        return (
          `<div class="payline${label ? " adjustment" : ""}${p.excluded ? " excl" : ""}">${escapeHtml(p.payer)} ${money(p.amount)}${refundTag} ` +
          (p.excluded
            ? `<button type="button" data-incl="${p.id}">Include</button>`
            : `<button type="button" data-excl="${p.id}">Exclude</button>`) +
          `</div>`
        );
      })
      .join("");
    const verifyBlock = needsVerification(e)
      ? `<div class="verify-warn"><span class="warn">Verify paid amounts</span> ` +
        `<button type="button" data-verify>Verify amounts</button></div>`
      : e.duplicateSuspect
        ? `<div class="muted">split verified</div>`
        : "";
    const ownerSum = entryOwnerPaid(e);
    const ownerNote =
      ownerSum !== 0
        ? isAdjustmentLine({ amount: ownerSum })
          ? `<br /><span class="muted">you paid ${money(ownerSum)}</span> <span class="badge adjustment">refund/adjustment</span>`
          : `<br /><span class="muted">you paid ${money(ownerSum)}</span>`
        : "";
    const rowPaidTag = paymentLineLabel({ amount: e.insurancePaid })
      ? ` <span class="badge adjustment">refund/adjustment</span>`
      : "";
    tr.innerHTML =
      `<td>${escapeHtml(e.date)}</td><td>${escapeHtml(e.clinic) || '<span class="muted">stub — edit me</span>'}</td>` +
      `<td>${escapeHtml(e.description)}<br /><span class="muted">coverage: ${cov} of billed paid</span></td>` +
      `<td>${money(e.total)}</td><td>${money(e.insurancePaid)}${rowPaidTag}${ownerNote}${payLines}${verifyBlock}</td><td>${money(d.stillOwed)}</td>` +
      `<td>${statusBadge(e)}</td><td>${srcs}</td>` +
      `<td class="row-actions"><button type="button" data-edit>Edit</button>` +
      `${canUnmerge ? `<button type="button" data-unmerge>Unmerge</button>` : ``}` +
      `<button type="button" data-delete>Delete</button></td>`;
    body.appendChild(tr);
  }

  const cands = $("#candidates");
  cands.innerHTML = "";
  const pairs = findCandidates(entries, dismissed);
  if (pairs.length > 0) {
    const h = document.createElement("h3");
    h.textContent = "Possible duplicates — you decide";
    cands.appendChild(h);
  }
  for (const [a, b] of pairs) {
    const div = document.createElement("div");
    div.className = "cand";
    div.dataset.pair = pairKey(a.id, b.id);
    div.innerHTML =
      `<p><strong>Possible duplicate</strong> (same total, close dates): ` +
      `${escapeHtml(a.clinic || "stub")} ${escapeHtml(a.date)} ↔ ` +
      `${escapeHtml(b.clinic || "stub")} ${escapeHtml(b.date)} — ${money(a.total)}</p>`;
    const mergeBtn = document.createElement("button");
    mergeBtn.type = "button";
    mergeBtn.dataset.merge = "";
    mergeBtn.textContent = "Merge";
    mergeBtn.onclick = async () => {
      entries = mergeEntries(entries, [a.id, b.id]);
      notice("Merged — every installment kept and counted. Exclude a line only if it truly is a duplicate, then verify.");
      await persist();
      render();
    };
    const no = document.createElement("button");
    no.type = "button";
    no.textContent = "Not duplicates";
    no.onclick = async () => {
      dismissed.add(pairKey(a.id, b.id));
      saveDismissed();
      notice("");
      render();
    };
    div.append(" ", mergeBtn, " ", no);
    cands.appendChild(div);
  }
}

/* ---------------- events ---------------- */

function bindEvents(): void {
  const form = $<HTMLFormElement>("#add-form");
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (formHasBadNumber()) {
      notice("Enter valid numbers — use a negative amount for a refund/adjustment.");
      return;
    }
    const v = formValues();
    if (!Number.isFinite(v.total) || !Number.isFinite(v.paid) || !Number.isFinite(v.ownerPaid)) {
      notice("Enter valid numbers — use a negative amount for a refund/adjustment.");
      return;
    }
    if (editingId) {
      const target = entries.find((x) => x.id === editingId);
      const keepSplit = target && (target.payments?.length ?? 0) > 1;
      entries = entries.map((e) => {
        if (e.id !== editingId) return e;
        const base = { ...e, clinic: v.clinic, date: v.date || e.date, description: v.description, total: v.total };
        if (keepSplit) return syncEntry({ ...base, verified: false });
        const payments: PaymentLine[] = [];
        if (v.paid !== 0) payments.push({ id: makeId("p"), payer: "insurer", amount: v.paid });
        if (v.ownerPaid !== 0) payments.push({ id: makeId("p"), payer: "owner", amount: v.ownerPaid });
        return syncEntry({ ...base, payments, verified: false });
      });
      editingId = null;
      $("#add-btn").textContent = "Add to case";
      $("#cancel-edit").hidden = true;
      notice(keepSplit ? "Entry updated — payment split kept; verify amounts below." : "Entry updated.");
    } else {
      entries = addEntry(
        entries,
        createEntry({
          clinic: v.clinic,
          date: v.date || today(),
          description: v.description,
          total: v.total,
          insurancePaid: v.paid,
          ownerPaid: v.ownerPaid,
        }),
      ).entries;
      notice("");
    }
    await persist();
    render();
  });

  $("#cancel-edit").addEventListener("click", () => {
    editingId = null;
    $("#add-btn").textContent = "Add to case";
    $("#cancel-edit").hidden = true;
    form.reset();
  });

  const dz = $("#dropzone");
  const fi = $<HTMLInputElement>("#file-input");
  dz.addEventListener("click", () => fi.click());
  dz.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" || ev.key === " ") {
      ev.preventDefault();
      fi.click();
    }
  });
  fi.addEventListener("change", async () => {
    if (fi.files) await handleFiles(fi.files);
    fi.value = "";
  });
  for (const name of ["dragover", "dragenter"] as const)
    dz.addEventListener(name, (ev) => {
      ev.preventDefault();
      dz.classList.add("dragover");
    });
  for (const name of ["dragleave", "drop"] as const)
    dz.addEventListener(name, (ev) => {
      ev.preventDefault();
      dz.classList.remove("dragover");
    });
  dz.addEventListener("drop", async (ev) => {
    const files = ev.dataTransfer?.files;
    if (files) await handleFiles(files);
  });

  $("#case-body").addEventListener("click", async (ev) => {
    const btn = (ev.target as HTMLElement).closest("button");
    const tr = (ev.target as HTMLElement).closest("tr[data-entry-id]");
    if (!btn || !tr) return;
    const id = (tr as HTMLElement).dataset.entryId!;
    if (btn.hasAttribute("data-delete")) {
      entries = deleteEntry(entries, id);
      notice("");
    } else if (btn.hasAttribute("data-unmerge")) {
      entries = unmergeEntry(entries, id);
      notice("Merge undone — entries restored.");
    } else if (btn.hasAttribute("data-edit")) {
      const e = entries.find((x) => x.id === id);
      if (e) {
        editingId = id;
        $<HTMLInputElement>("#clinic").value = e.clinic;
        $<HTMLInputElement>("#date").value = e.date;
        $<HTMLInputElement>("#description").value = e.description;
        $<HTMLInputElement>("#total").value = String(e.total);
        $<HTMLInputElement>("#insurance-paid").value = String(e.insurancePaid);
        $<HTMLInputElement>("#owner-paid").value = String(entryOwnerPaid(e));
        $("#add-btn").textContent = "Save changes";
        $("#cancel-edit").hidden = false;
        $("#form-section").scrollIntoView();
        return;
      }
    } else if (btn.hasAttribute("data-detach")) {
      entries = detachSource(entries, id, btn.getAttribute("data-detach")!);
      notice("File detached from the entry.");
    } else if (btn.hasAttribute("data-excl")) {
      entries = setPaymentExcluded(entries, id, btn.getAttribute("data-excl")!, true);
      notice("Installment excluded — kept for the record, no longer counted.");
    } else if (btn.hasAttribute("data-incl")) {
      entries = setPaymentExcluded(entries, id, btn.getAttribute("data-incl")!, false);
      notice("Installment counted again.");
    } else if (btn.hasAttribute("data-verify")) {
      entries = setEntryVerified(entries, id, true);
      notice("Payment split verified.");
    } else return;
    await persist();
    render();
  });

  $("#export-btn").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify({ entries, dismissed: [...dismissed] }, null, 2)], {
      type: "application/json",
    });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "vet-bill-backup.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  });

  $<HTMLInputElement>("#import-input").addEventListener("change", async (ev) => {
    const f = (ev.target as HTMLInputElement).files?.[0];
    if (!f) return;
    try {
      const data = JSON.parse(await f.text()) as { entries: Entry[]; dismissed?: string[] };
      if (!Array.isArray(data.entries)) throw new Error("bad backup");
      entries = data.entries.map(normalizeEntry);
      dismissed = new Set(data.dismissed ?? []);
      saveDismissed();
      await persist();
      render();
      notice("Backup restored.");
    } catch {
      notice("That backup file could not be read.");
    }
  });

  $("#restart-tour").addEventListener("click", () => startTour());
}

/* ---------------- guided tour (intro.js) ---------------- */

/* Derived from intro.js' shipped declarations so step keys are excess-property checked. */
type TourSteps = Parameters<ReturnType<typeof introJs.tour>["setOptions"]>[0]["steps"];

function startTour(): void {
  const steps: TourSteps = [
    {
      element: '[data-tour="dropzone"]',
      intro: "Drop everything here — clinic invoices, card receipts, insurer statements (EOBs). Files never leave this machine.",
    },
    {
      element: '[data-tour="add-form"]',
      intro: "Describe the charge: clinic, date, total, and what insurance already paid. Dropped files pick up these details.",
    },
    {
      element: '[data-tour="summary"]',
      intro: "This is the answer: what was billed, what insurance paid, and what you still owe.",
    },
    {
      element: '[data-tour="case-table"]',
      intro: "Your one reconciled case. Probable duplicates are flagged for you to confirm — nothing is ever silently merged.",
    },
    {
      element: '[data-tour="restart-tour"]',
      intro: "Replay this tour any time from here. Done — drop your first document to begin.",
    },
  ];
  introJs
    .tour()
    .setOptions({ steps, showProgress: true, exitOnOverlayClick: false })
    .start();
  try {
    localStorage.setItem(TOUR_SEEN_KEY, "1");
  } catch {
    /* storage may be unavailable; tour still works */
  }
}

export function shouldAutoStart(seen: string | null, count: number): boolean {
  return seen === null && count === 0;
}

/* ---------------- boot ---------------- */

async function boot(): Promise<void> {
  db = await openDb();
  entries = (((await idbAll(db, "entries")) as Entry[]) ?? []).map(normalizeEntry);
  bindEvents();
  render();
  if (shouldAutoStart(localStorage.getItem(TOUR_SEEN_KEY), entries.length)) {
    startTour();
  }
}

void boot();
