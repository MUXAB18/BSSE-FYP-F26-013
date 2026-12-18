import type { Member, ProductTemplate, Section, StageTemplate, Vendor } from "../types";

/** Fixed demo clock, so ETAs and due dates are the same on every run. */
export const TODAY = "2027-02-10";

const S: Record<string, Omit<StageTemplate, "code" | "ratePerDay">> = {
  MATERIAL: { name: "Material issue", nameUr: "سامان", type: "process", outsourceable: false },
  LAMINATION: { name: "Lamination", nameUr: "لیمینیشن", type: "process", outsourceable: true },
  CUTTING: { name: "Cutting", nameUr: "کٹائی", type: "process", outsourceable: false },
  PRINTING: { name: "Printing", nameUr: "چھپائی", type: "process", outsourceable: true },
  STITCH_MACHINE: { name: "Machine stitching", nameUr: "مشین سلائی", type: "process", outsourceable: true },
  STITCH_HAND: { name: "Hand stitching", nameUr: "ہاتھ سلائی", type: "process", outsourceable: true },
  BONDING: { name: "Thermo bonding", nameUr: "تھرمو بانڈنگ", type: "process", outsourceable: false },
  BLADDER: { name: "Bladder & inflation", nameUr: "بلیڈر", type: "process", outsourceable: false },
  PADDING: { name: "Padding & closing", nameUr: "پیڈنگ", type: "process", outsourceable: false },
  FORGING: { name: "Forging", nameUr: "فورجنگ", type: "process", outsourceable: true },
  GRINDING: { name: "Grinding", nameUr: "گرائنڈنگ", type: "process", outsourceable: true },
  HEAT: { name: "Heat treatment", nameUr: "ہیٹ ٹریٹمنٹ", type: "process", outsourceable: true },
  POLISHING: { name: "Polishing", nameUr: "پالش", type: "process", outsourceable: true },
  FINISHING: { name: "Finishing", nameUr: "فنشنگ", type: "process", outsourceable: false },
  QC: { name: "Quality check", nameUr: "چیکنگ", type: "qc_checkpoint", outsourceable: false },
  PACKING: { name: "Packing", nameUr: "پیکنگ", type: "packing", outsourceable: true },
};
const pipe = (...stages: [string, number][]): StageTemplate[] =>
  stages.map(([code, ratePerDay]) => ({ code, ratePerDay, ...S[code] }));

/** Every product the platform knows, for all kinds of exporters. Screens use `templates`, below. */
const allTemplates: ProductTemplate[] = [
  { id: "fb-machine", name: "Football, machine-stitched", category: "Football", stages: pipe(["MATERIAL", 5000], ["LAMINATION", 1600], ["CUTTING", 1500], ["PRINTING", 1400], ["STITCH_MACHINE", 700], ["BLADDER", 1100], ["QC", 1400], ["PACKING", 1600]) },
  { id: "fb-hand", name: "Football, hand-stitched", category: "Football", stages: pipe(["MATERIAL", 5000], ["LAMINATION", 1600], ["CUTTING", 1500], ["PRINTING", 1400], ["STITCH_HAND", 320], ["BLADDER", 1000], ["QC", 1200], ["PACKING", 1600]) },
  { id: "fb-thermo", name: "Football, thermo-bonded", category: "Football", stages: pipe(["MATERIAL", 5000], ["LAMINATION", 1600], ["CUTTING", 1500], ["PRINTING", 1400], ["BONDING", 600], ["QC", 1000], ["PACKING", 1600]) },
  { id: "gloves", name: "Boxing gloves", category: "Gloves", stages: pipe(["MATERIAL", 2500], ["CUTTING", 600], ["PRINTING", 700], ["STITCH_MACHINE", 260], ["PADDING", 300], ["FINISHING", 500], ["QC", 600], ["PACKING", 800]) },
  { id: "garment", name: "Custom garment", category: "Garment", stages: pipe(["MATERIAL", 6000], ["CUTTING", 1800], ["PRINTING", 1200], ["STITCH_MACHINE", 650], ["FINISHING", 1200], ["QC", 1500], ["PACKING", 2000]) },
  { id: "surgical", name: "Surgical instrument", category: "Surgical", stages: pipe(["FORGING", 900], ["GRINDING", 600], ["HEAT", 1500], ["POLISHING", 550], ["FINISHING", 900], ["QC", 700], ["PACKING", 1500]) },
];
export const templateById = (id: string) => allTemplates.find((t) => t.id === id) ?? allTemplates[0];

/** One exporter makes one kind of goods. Change `productLine` and the products, departments and kinds of vendor work follow. */
const PRODUCT_LINES = { "Sports goods": ["Football", "Gloves"], "Garments": ["Garment"], "Surgical instruments": ["Surgical"] };
export const productLine: keyof typeof PRODUCT_LINES = "Sports goods";
export const templates = allTemplates.filter((t) => PRODUCT_LINES[productLine].includes(t.category));
export const stageName = (code: string) => S[code]?.name ?? code;

export const sections: Section[] = [
  { id: "s-store", name: "Material store", stageCodes: ["MATERIAL"], capacityPerDay: 9000 },
  { id: "s-cut", name: "Cutting hall", stageCodes: ["CUTTING", "LAMINATION"], capacityPerDay: 3600 },
  { id: "s-print", name: "Print shop", stageCodes: ["PRINTING"], capacityPerDay: 2800 },
  { id: "s-stitch", name: "Stitching hall", stageCodes: ["STITCH_MACHINE", "STITCH_HAND"], capacityPerDay: 1400 },
  { id: "s-assembly", name: "Assembly floor", stageCodes: ["BLADDER", "BONDING", "PADDING", "FINISHING"], capacityPerDay: 2400 },
  { id: "s-metal", name: "Metal shop", stageCodes: ["FORGING", "GRINDING", "HEAT", "POLISHING"], capacityPerDay: 1500 },
  { id: "s-qc", name: "QC lab", stageCodes: ["QC"], capacityPerDay: 3000 },
  { id: "s-pack", name: "Packing hall", stageCodes: ["PACKING"], capacityPerDay: 3500 },
];
/** Only the departments this exporter needs for its own products. */
export const ownSections = sections.filter((s) => s.stageCodes.some((c) => templates.some((t) => t.stages.some((x) => x.code === c))));
export const defaultSection = (code: string) => (sections.find((s) => s.stageCodes.includes(code)) ?? sections[0]).id;

export const vendors: Vendor[] = [
  { id: "v-rehman", name: "Rehman Stitching Centre", area: "Sambrial", phone: "+92 300 0000001", capabilities: ["STITCH_HAND", "STITCH_MACHINE"], capacityPerDay: 900, rateRatio: 0.62, onTimePct: 71, rejectPct: 3.4, appStatus: "joined", attestations: [{ kind: "No child labour", validUntil: "2027-09-30" }, { kind: "Fire safety", validUntil: "2027-03-02" }] },
  { id: "v-bilal", name: "Bilal & Sons Stitching", area: "Daska", phone: "+92 300 0000002", capabilities: ["STITCH_HAND", "STITCH_MACHINE"], capacityPerDay: 800, rateRatio: 0.97, onTimePct: 92, rejectPct: 1.6, appStatus: "joined", attestations: [{ kind: "No child labour", validUntil: "2027-11-15" }, { kind: "Fair wage", validUntil: "2027-08-01" }] },
  { id: "v-noor", name: "Noor Stitching Unit", area: "Pasrur", phone: "+92 300 0000003", capabilities: ["STITCH_HAND"], capacityPerDay: 420, rateRatio: 1.06, onTimePct: 95, rejectPct: 1.2, appStatus: "offline", attestations: [{ kind: "No child labour", validUntil: "2027-01-20" }] },
  { id: "v-karam", name: "Al-Karam Screen Printing", area: "Sialkot Cantt", phone: "+92 300 0000004", capabilities: ["PRINTING"], capacityPerDay: 1500, rateRatio: 0.91, onTimePct: 88, rejectPct: 2.1, appStatus: "joined", attestations: [{ kind: "Fire safety", validUntil: "2027-12-10" }] },
  { id: "v-ittefaq", name: "Ittefaq Lamination Works", area: "Gohadpur", phone: "+92 300 0000005", capabilities: ["LAMINATION"], capacityPerDay: 2200, rateRatio: 1, onTimePct: 90, rejectPct: 0.9, appStatus: "invited", attestations: [] },
  { id: "v-hunar", name: "Hunar Polishing House", area: "Uggoki", phone: "+92 300 0000006", capabilities: ["POLISHING", "GRINDING"], capacityPerDay: 700, rateRatio: 0.84, onTimePct: 82, rejectPct: 2.7, appStatus: "joined", attestations: [{ kind: "Fire safety", validUntil: "2027-06-18" }] },
];


export const org = {
  name: "Chenab Sports Industries",
  city: "Sialkot, Pakistan",
  ntn: "0000000-0",
  chamber: "Sialkot Chamber of Commerce & Industry",
  membershipNo: "SCCI-DEMO-1182",
  verifiedAt: "2026-08-14",
  verificationExpiresAt: "2027-08-14",
};
export const members: Member[] = [
  { id: "u1", name: "Ayesha Malik", contact: "ayesha@chenab.example", role: "owner", status: "active" },
  { id: "u2", name: "Usman Tariq", contact: "usman@chenab.example", role: "manager", status: "active" },
  { id: "u3", name: "Hina Raza", contact: "hina@chenab.example", role: "manager", status: "active" },
  { id: "u4", name: "Imran Butt", contact: "+92 300 0000011", role: "supervisor", status: "active" },
  { id: "u5", name: "Saleem Akhtar", contact: "+92 300 0000012", role: "worker", status: "active" },
  { id: "u6", name: "Nasreen Bibi", contact: "+92 300 0000013", role: "worker", status: "invited" },
];
