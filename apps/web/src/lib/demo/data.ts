import { defaultRules } from "../domain/crm-ai";
import { seedLinks } from "../domain/flows";
import { seedDelivery } from "../domain/delivery";
import { buildMilestones } from "../domain/payments";
import { splitIntoLots } from "../domain/orders";
import { addDays, diffDays, isSunday, num } from "../format";
import { buyers, leads } from "./crm";
import type { AppData, Assignee, Currency, Incoterm, Issue, Lot, LotStage, Order, OrderEvent, OrderStatus, Report } from "../types";
import { defaultSection, members, ownSections, sections, stageName, templateById, TODAY, vendors } from "./catalog";

/** Deterministic string hash, used for opaque tokens and small variations. */
function hash(s: string) {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}
export function qrToken(seed: string) {
  const abc = "ABCDEFGHJKLMNPQRSTUVWXYZ234567";
  return Array.from({ length: 26 }, (_, i) => abc[hash(`${seed}/${i}`) % abc.length]).join("");
}

interface Spec {
  n: number; buyer: string; po: string; tpl: string; desc: string; qty: number; lot: number;
  price: number; cur: Currency; inc: Incoterm; terms: string; status: OrderStatus;
  confirmed: string; promised: string; requested?: string;
  /** Stage position of the first lot, e.g. 4.6 = 60% through the fifth stage. */
  front: number; spread: number;
  vendors?: Record<string, string[]>;
  /** Share of each milestone already received. */
  paid: number[];
  notes?: string;
}

const specs: Spec[] = [
  { n: 31, buyer: "b-nord", po: "NB-77410", tpl: "fb-hand", desc: "Match ball, size 5, hand-stitched", qty: 5000, lot: 500, price: 940, cur: "EUR", inc: "FOB", terms: "TT 30/70", status: "in_production", confirmed: "2027-01-08", promised: "2027-03-01", front: 5.4, spread: 0.32, vendors: { STITCH_HAND: ["v-rehman", "v-rehman", "v-noor"], LAMINATION: ["v-ittefaq"] }, paid: [1, 0] },
  { n: 33, buyer: "b-halden", po: "HR-2208", tpl: "fb-machine", desc: "Training ball, size 4, machine-stitched", qty: 8000, lot: 1000, price: 515, cur: "GBP", inc: "CIF", terms: "TT 50/50", status: "in_production", confirmed: "2027-01-12", promised: "2027-03-01", front: 6.5, spread: 0.45, vendors: { STITCH_MACHINE: ["v-bilal"] }, paid: [1, 0] },
  { n: 34, buyer: "b-cascade", po: "CTS-90112", tpl: "garment", desc: "Sublimated team jersey, adult sizes", qty: 6000, lot: 750, price: 780, cur: "USD", inc: "FOB", terms: "TT 30/70", status: "in_production", confirmed: "2027-01-18", promised: "2027-02-25", front: 3.7, spread: 0.3, vendors: { PRINTING: ["v-karam"], STITCH_MACHINE: ["v-rehman", "s-stitch"] }, paid: [0.5, 0] },
  { n: 35, buyer: "b-fuerza", po: "FB-0451", tpl: "gloves", desc: "Leather boxing gloves, 12 oz", qty: 1200, lot: 200, price: 2650, cur: "EUR", inc: "CFR", terms: "TT 50/50", status: "in_production", confirmed: "2027-01-15", promised: "2027-02-17", front: 5.2, spread: 0.4, paid: [1, 0] },
  { n: 36, buyer: "b-medivant", po: "MV-31877", tpl: "surgical", desc: "Haemostatic forceps, 14 cm", qty: 4000, lot: 500, price: 620, cur: "EUR", inc: "DAP", terms: "LC 60 days", status: "in_production", confirmed: "2027-01-20", promised: "2027-02-27", front: 3.6, spread: 0.35, vendors: { POLISHING: ["v-hunar"] }, paid: [0] },
  { n: 29, buyer: "b-halden", po: "HR-2191", tpl: "fb-thermo", desc: "Futsal ball, size 4, thermo-bonded", qty: 3000, lot: 500, price: 890, cur: "GBP", inc: "CIF", terms: "TT 30/70", status: "ready_to_ship", confirmed: "2026-12-18", promised: "2027-02-12", front: 99, spread: 0, paid: [1, 0.4] },
  { n: 37, buyer: "b-nord", po: "NB-77486", tpl: "fb-thermo", desc: "Club ball, size 5, thermo-bonded", qty: 4500, lot: 500, price: 1080, cur: "EUR", inc: "FOB", terms: "TT 30/70", status: "in_production", confirmed: "2027-01-28", promised: "2027-03-03", front: 2.4, spread: 0.2, vendors: { PRINTING: ["v-karam"] }, paid: [0] },
  { n: 38, buyer: "b-cascade", po: "CTS-90140", tpl: "fb-machine", desc: "Youth ball, size 3, two colourways", qty: 10000, lot: 1000, price: 430, cur: "USD", inc: "FOB", terms: "LC at sight", status: "confirmed", confirmed: "2027-02-06", promised: "2027-03-15", front: 0, spread: 0, vendors: { STITCH_MACHINE: ["v-bilal", "s-stitch"] }, paid: [0] },
  { n: 32, buyer: "b-fuerza", po: "FB-0447", tpl: "gloves", desc: "Sparring gloves, 16 oz", qty: 800, lot: 200, price: 2900, cur: "EUR", inc: "CFR", terms: "TT 50/50", status: "on_hold", confirmed: "2027-01-10", promised: "2027-03-01", front: 1.3, spread: 0.3, paid: [1, 0], notes: "On hold: buyer is changing the cuff artwork." },
  { n: 39, buyer: "b-medivant", po: "MV-31902", tpl: "surgical", desc: "Needle holders, 18 cm", qty: 2500, lot: 500, price: 710, cur: "EUR", inc: "DAP", terms: "LC 60 days", status: "draft", confirmed: "2027-02-10", promised: "", requested: "2027-04-05", front: 0, spread: 0, paid: [0] },
  { n: 27, buyer: "b-nord", po: "NB-77322", tpl: "fb-machine", desc: "Promo ball, size 5", qty: 6000, lot: 1000, price: 395, cur: "EUR", inc: "FOB", terms: "TT 30/70", status: "shipped", confirmed: "2026-12-02", promised: "2027-01-29", front: 99, spread: 0, vendors: { STITCH_MACHINE: ["v-bilal"] }, paid: [1, 1] },
  { n: 24, buyer: "b-cascade", po: "CTS-89977", tpl: "garment", desc: "Training bibs, mixed sizes", qty: 4000, lot: 1000, price: 260, cur: "USD", inc: "FOB", terms: "100% advance", status: "closed", confirmed: "2026-11-16", promised: "2027-01-08", front: 99, spread: 0, paid: [1] },
];

const toAssignee = (id: string): Assignee => ({ type: id.startsWith("v-") ? "vendor" : "section", id });

export function makeLots(orderId: string, tplId: string, sizes: number[], spec?: Pick<Spec, "front" | "spread" | "vendors">): Lot[] {
  const tpl = templateById(tplId);
  return sizes.map((quantity, li) => {
    const pos = spec ? Math.max(0, spec.front - li * spec.spread) : 0;
    let qtyIn = quantity;
    const stages = tpl.stages.map((t, si): LotStage => {
      const pool = spec?.vendors?.[t.code];
      const assignee = toAssignee(pool ? pool[li % pool.length] : defaultSection(t.code));
      const share = Math.min(1, Math.max(0, pos - si));
      const rejectRate = t.type === "qc_checkpoint" ? 0.012 : t.code.startsWith("STITCH") ? 0.006 : 0;
      const stage: LotStage = { code: t.code, status: "pending", qtyIn, qtyDone: 0, qtyRejected: 0, assignee };
      if (share >= 1) {
        stage.qtyRejected = Math.round(qtyIn * rejectRate);
        stage.qtyDone = qtyIn - stage.qtyRejected;
        stage.status = "done";
        qtyIn = stage.qtyDone;
      } else if (share > 0.02) {
        stage.qtyDone = Math.floor((qtyIn * share) / 5) * 5;
        stage.qtyRejected = Math.round(stage.qtyDone * rejectRate);
        stage.status = "in_progress";
      }
      return stage;
    });
    const id = `${orderId}-l${li + 1}`;
    return { id, lotNo: li + 1, quantity, qrToken: qrToken(id), stages };
  });
}

function makeEvents(s: Spec, lots: Lot[]): OrderEvent[] {
  const rows: Omit<OrderEvent, "seq">[] = [];
  const add = (at: string, type: string, text: string, actor: string) => rows.push({ at, type, text, actor });
  add(`${addDays(s.confirmed, -3)}T10:20`, "order.created", `Order created from ${s.po}`, "Usman Tariq");
  if (s.status === "draft") return rows.map((r, i) => ({ ...r, seq: i + 1 }));
  add(`${s.confirmed}T11:05`, "order.confirmed", `Confirmed and split into ${lots.length} lots`, "Musab Iftikhar");

  const done = lots.flatMap((lot) => lot.stages.map((st, i) => ({ lot, st, i })))
    .filter((x) => x.st.status === "done")
    .sort((a, b) => a.i + a.lot.lotNo * s.spread - (b.i + b.lot.lotNo * s.spread) || a.lot.lotNo - b.lot.lotNo);
  const finished = ["ready_to_ship", "shipped", "closed"].includes(s.status);
  const end = finished ? addDays(s.promised, -2) < TODAY ? addDays(s.promised, -2) : addDays(TODAY, -1) : addDays(TODAY, -1);
  const span = (Date.parse(end) - Date.parse(s.confirmed)) / 86_400_000 - 1;
  done.forEach(({ lot, st }, k) => {
    const date = addDays(s.confirmed, 1 + Math.floor((span * k) / Math.max(1, done.length - 1)));
    const who = st.assignee.type === "vendor" ? vendors.find((v) => v.id === st.assignee.id)?.name : sections.find((x) => x.id === st.assignee.id)?.name;
    const minute = Math.floor((k / done.length) * 480);
    const time = `${String(9 + Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
    add(`${date}T${time}`, "lot.stage_completed", `Lot ${lot.lotNo}: ${stageName(st.code)} finished, ${num(st.qtyDone)} good${st.qtyRejected ? `, ${st.qtyRejected} rejected` : ""}`, who ?? "Factory");
  });
  if (s.status === "on_hold") add("2027-02-03T15:40", "order.status_changed", "Put on hold: cuff artwork change", "Usman Tariq");
  if (finished) add(`${end}T17:30`, "order.status_changed", "All lots packed, ready to ship", "Packing hall");
  if (s.status === "shipped" || s.status === "closed") add(`${s.promised}T16:10`, "order.status_changed", "Shipped", "Usman Tariq");
  if (s.status === "closed") add(`${addDays(s.promised, 10)}T12:00`, "order.status_changed", "Closed, fully paid", "Musab Iftikhar");
  return rows.sort((a, b) => a.at.localeCompare(b.at)).map((r, i) => ({ ...r, seq: i + 1 }));
}

function makeOrder(s: Spec): Order {
  const id = `o${s.n}`;
  const lots = makeLots(id, s.tpl, s.status === "draft" ? [] : splitIntoLots(s.qty, s.lot), s);
  const ship = s.promised || s.requested!;
  const milestones = buildMilestones(s.terms, s.qty * s.price, s.confirmed, ship, id).map((m, i) => {
    const part = s.paid[i] ?? 0;
    // An invoice goes out about ten days before it is due, if that day has passed. Draft orders have none yet.
    const sentAt = s.status !== "draft" && m.dueDate && diffDays(TODAY, addDays(m.dueDate, -10)) <= 0 ? addDays(m.dueDate, -10) : undefined;
    const base = sentAt ? { ...m, sentAt } : m;
    return part ? { ...base, receipts: [{ id: `${m.id}-r1`, amountMinor: Math.round(m.amountMinor * part), receivedAt: i === 0 ? addDays(s.confirmed, 4) : addDays(ship, -4), reference: `TT-${hash(m.id) % 90000 + 10000}` }] } : base;
  });
  return {
    id, code: `EX-2027-${String(s.n).padStart(4, "0")}`, buyerPoNo: s.po, buyerId: s.buyer, status: s.status, templateId: s.tpl,
    description: s.desc, quantity: s.qty, unitPriceMinor: s.price, currency: s.cur, incoterm: s.inc, paymentTerms: s.terms,
    requestedShipDate: s.requested ?? s.promised, promisedShipDate: s.promised || null, notes: s.notes ?? "",
    lots, milestones, events: makeEvents(s, lots),
  };
}

const issues: Issue[] = [
  { id: "i1", orderId: "o31", kind: "labour", severity: "high", description: "Four stitchers absent at Rehman Stitching Centre since Monday", delayDays: 2, reportedBy: "Imran Butt", reportedAt: `${TODAY}T08:40`, status: "open" },
  { id: "i2", orderId: "o34", kind: "count_mismatch", severity: "medium", description: "Lot 1: 750 sent to Al-Karam Screen Printing, 738 counted back", delayDays: 1, reportedBy: "Imran Butt", reportedAt: "2027-02-09T16:15", status: "open" },
  { id: "i3", orderId: "o36", kind: "machine", severity: "low", description: "Polishing wheel replaced, back to normal speed", delayDays: 0, reportedBy: "Metal shop", reportedAt: "2027-02-08T11:30", status: "resolved" },
];

/** The completed order the app starts with. */
const finished: Spec = { n: 24, buyer: "b-cascade", po: "CTS-89977", tpl: "fb-machine", desc: "Training ball, size 5, machine-stitched", qty: 4000, lot: 1000, price: 430, cur: "USD", inc: "FOB", terms: "100% advance", status: "closed", confirmed: "2026-11-16", promised: "2027-01-08", front: 99, spread: 0, paid: [1] };

/** What the app starts with: one running order, one completed order and only the people linked to them. */
export function buildDemoData(): AppData {
  const d = buildFullData();
  const orderIds = ["o31", "o24"], buyerIds = ["b-nord", "b-cascade"], leadIds = ["l1", "l2"], vendorIds = ["v-rehman", "v-noor", "v-ittefaq"];
  const ours = (x: { orderId: string }) => orderIds.includes(x.orderId);
  const demo: AppData = {
    ...d, sections: ownSections, orders: [...d.orders.filter((o) => o.id === "o31"), makeOrder(finished)], leads: d.leads.filter((l) => leadIds.includes(l.id)), vendors: d.vendors.filter((v) => vendorIds.includes(v.id)),
    // The full set talks about Cascade's jersey order, which is not here.
    buyers: d.buyers.filter((b) => buyerIds.includes(b.id)).map((b) => (b.id !== "b-cascade" ? b : {
      ...b, crm: { ...b.crm, contacts: b.crm.contacts.map((c) => (c.id === "c4" ? { ...c, title: "Buyer, sports goods" } : c)), tasks: [{ id: "t6", text: "Ask about the next ball order", due: "2027-02-15", done: false }], messages: [{ id: "m6", at: "2027-02-04T19:10", from: "them" as const, channel: "Email" as const, text: "The training balls arrived and the count is right. Thank you." }] },
    })),
    issues: d.issues.filter(ours), reports: d.reports.filter(ours), notifications: d.notifications.filter((n) => n.id === "n1" || n.id === "n2"),
    // Output that fits a single 5,000-piece order.
    dailyOutput: d.dailyOutput.map((x) => ({ ...x, qty: Math.round((x.qty * 0.18) / 10) * 10 })),
  };
  return { ...demo, delivery: seedDelivery(demo, `${TODAY}T08:00`) };
}

/** The larger set behind it: every order status, risk and payment term. The tests use this one. */
export function buildFullData(): AppData {
  const orders = specs.map(makeOrder);
  const byId = (id: string) => orders.find((o) => o.id === id)!;
  const reports: Report[] = [
    {
      id: "r1", orderId: "o31", buyerId: "b-nord", kind: "stage", trigger: "Lot 1 finished hand stitching", createdAt: `${TODAY}T09:12`, status: "pending_approval",
      template: "Dear Nordball team,\n\n{{stage}} is finished for lot {{lotNo}} of your order {{po}}. {{qtyDone}} balls passed and the lot has moved on to bladder fitting and inflation.\n\nStitching on the remaining lots is running slower than planned, and we are watching the ship date closely. We will write again when the next lot is complete.\n\nMusab Industries",
      facts: { stage: "Hand stitching", lotNo: "1", po: byId("o31").buyerPoNo, qtyDone: num(byId("o31").lots[0].stages[4].qtyDone), totalQty: num(5000) },
    },
    {
      id: "r2", orderId: "o34", buyerId: "b-cascade", kind: "delay", trigger: "Delivery risk changed to late", createdAt: `${TODAY}T08:55`, status: "pending_approval",
      template: "Hello,\n\nWe expect order {{po}} to ship later than the {{promised}} date we agreed. Stitching capacity is the cause. We are reassigning lots to bring the date forward and will confirm a new ship date with you.\n\nMusab Industries",
      facts: { po: byId("o34").buyerPoNo, promised: "25 Feb", totalQty: num(6000) },
    },
    {
      id: "r3", orderId: "o29", buyerId: "b-halden", kind: "payment_reminder", trigger: "Balance due before shipment", createdAt: "2027-02-09T17:05", status: "pending_approval",
      template: "Hello,\n\nYour order {{po}} is packed and ready. The remaining balance of {{balance}} is due by {{due}}, before the goods leave our factory. Please share the transfer reference once it is sent.\n\nThank you,\nMusab Industries",
      facts: { po: byId("o29").buyerPoNo, balance: `£${num(Math.round(byId("o29").milestones[1].amountMinor * 0.6) / 100)}`, due: "12 Feb" },
    },
    {
      id: "r4", orderId: "o33", buyerId: "b-halden", kind: "stage", trigger: "Lot 1 finished bladder & inflation", createdAt: "2027-02-09T14:20", status: "sent",
      template: "Hello,\n\n{{stage}} is finished for lot {{lotNo}} of order {{po}}. {{qtyDone}} balls passed and quality check has started.\n\nMusab Industries",
      facts: { stage: "Bladder & inflation", lotNo: "1", po: byId("o33").buyerPoNo, qtyDone: num(byId("o33").lots[0].stages[5].qtyDone) },
    },
  ];

  const pattern = [3900, 4150, 4380, 4020, 4490, 3610, 0, 4210, 4560, 4720, 4390, 4080, 3340, 0, 3980, 3720, 2460];
  const dailyOutput = pattern.map((_, i) => {
    const date = addDays(TODAY, i - pattern.length + 1);
    return { date, qty: isSunday(date) ? 0 : pattern[i] || 3500 };
  }).slice(-14);

  const full: AppData = {
    orders, buyers: structuredClone(buyers), leads: structuredClone(leads), vendors: structuredClone(vendors), sections, issues: structuredClone(issues), reports,
    members: structuredClone(members), dailyOutput, crmAuto: { rules: defaultRules(), log: [], dismissed: [] }, delivery: { prefs: {}, items: [] }, links: seedLinks(`${TODAY}T08:00`),
    notifications: [
      { id: "n1", title: "Report waiting for approval", body: "Nordball Sport GmbH, EX-2027-0031", href: "/reports?tab=buyer", at: `${TODAY}T09:12`, read: false },
      { id: "n2", title: "New issue: workers absent", body: "EX-2027-0031, hand stitching", href: "/orders/o31", at: `${TODAY}T08:40`, read: false },
      { id: "n3", title: "Counts do not match", body: "EX-2027-0034, lot 1 came back 12 short", href: "/orders/o34", at: "2027-02-09T16:15", read: false },
      { id: "n4", title: "Report sent", body: "Halden & Reeve Ltd, EX-2027-0033", href: "/reports?tab=buyer", at: "2027-02-09T14:20", read: true },
    ],
  };
  return { ...full, delivery: seedDelivery(full, `${TODAY}T08:00`) };
}
