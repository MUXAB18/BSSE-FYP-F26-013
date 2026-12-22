import type { Buyer, Contact, CrmMessage, CrmRecord, CrmTask, Lead } from "../types";

/** Fictional companies and people. Addresses use the reserved .example domain. */
const c = (id: string, name: string, title: string, email: string, phone: string): Contact => ({ id, name, title, email, phone });
const t = (id: string, text: string, due: string, done = false): CrmTask => ({ id, text, due, done });
const m = (id: string, at: string, from: "us" | "them", channel: CrmMessage["channel"], text: string): CrmMessage => ({ id, at, from, channel, text });
const crm = (contacts: Contact[], tasks: CrmTask[], messages: CrmMessage[]): CrmRecord => ({ contacts, tasks, messages });

export const buyers: Buyer[] = [
  { id: "b-nord", name: "Nordball Sport GmbH", country: "Germany", city: "Hamburg", address: "Hafenstrasse 12, 20457 Hamburg", website: "nordball.example", since: "2023-04-12", favourite: true, contactEmail: "orders@nordball.example", taxId: "DE 311 245 678", paymentTerms: "TT 30/70", incoterm: "FOB", billingEmail: "accounts@nordball.example", tags: ["Football", "Retail chain"], notes: "Prefers photos with every finished lot. Retailer launch on 20 March, so ship dates are firm. Pays advance within a week.", reportMode: "approve_first", disclosure: "pseudonymous", portalStatus: "active",
    crm: crm([c("c1", "Jonas Weber", "Purchasing lead", "jonas@nordball.example", "+49 40 5550 101"), c("c2", "Katrin Vogel", "Quality manager", "katrin@nordball.example", "+49 40 5550 102")],
      [t("t1", "Send photos of lot 1 after quality check", "2027-02-11"), t("t2", "Agree a new date for lots 4 to 10", "2027-02-10"), t("t3", "Share carton artwork", "2027-02-05", true)],
      [m("m1", "2027-02-08T11:20", "them", "Email", "Can you confirm the stitching is still on plan? We have a retailer launch on 20 March."), m("m2", "2027-02-08T15:02", "us", "Email", "Two lots are behind at one workshop. I will send you a firm date this week."), m("m3", "2027-02-10T08:32", "them", "WhatsApp", "Thanks. Please send pictures of the first finished lot too.")]) },
  { id: "b-halden", name: "Halden & Reeve Ltd", country: "United Kingdom", city: "Leeds", address: "4 Canal Wharf, Leeds LS11", website: "haldenreeve.example", since: "2022-09-01", favourite: true, contactEmail: "sourcing@haldenreeve.example", reportMode: "auto_send", disclosure: "pseudonymous", portalStatus: "active",
    crm: crm([c("c3", "Priya Anand", "Head of sourcing", "priya@haldenreeve.example", "+44 113 496 0101")],
      [t("t4", "Chase the balance for the futsal order", "2027-02-11"), t("t5", "Book the vessel for EX-2027-0029", "2027-02-12")],
      [m("m4", "2027-02-09T16:40", "us", "Email", "The futsal balls are packed. The balance is due before they leave on Friday."), m("m5", "2027-02-09T18:05", "them", "Email", "Part of it went out last week. I will check the rest with accounts tomorrow.")]) },
  { id: "b-cascade", name: "Cascade Team Supply", country: "United States", city: "Portland", address: "880 NW Industrial St, Portland, OR", website: "cascade.example", since: "2024-02-20", favourite: false, contactEmail: "buying@cascade.example", reportMode: "approve_first", disclosure: "private", portalStatus: "active",
    crm: crm([c("c4", "Marcus Lindqvist", "Buyer, teamwear", "marcus@cascade.example", "+1 503 555 0142"), c("c5", "Dana Ortiz", "Accounts", "dana@cascade.example", "+1 503 555 0143")],
      [t("t6", "Explain the jersey delay and offer part shipment", "2027-02-10"), t("t7", "Ask for the rest of the advance", "2027-02-09")],
      [m("m6", "2027-02-06T19:10", "them", "Email", "How are the jerseys looking? The season opens on 12 March.")]) },
  { id: "b-fuerza", name: "Fuerza Boxeo S.L.", country: "Spain", city: "Valencia", address: "Calle del Puerto 31, Valencia", website: "fuerza.example", since: "2025-06-03", favourite: false, contactEmail: "compras@fuerza.example", reportMode: "digest_only", disclosure: "pseudonymous", portalStatus: "invited",
    crm: crm([c("c6", "Lucía Romero", "Product manager", "lucia@fuerza.example", "+34 96 555 0110")],
      [t("t8", "Get the final cuff artwork", "2027-02-12")],
      [m("m7", "2027-02-03T15:20", "them", "WhatsApp", "Please pause the sparring gloves. We are changing the cuff artwork.")]) },
  { id: "b-medivant", name: "Medivant Instruments BV", country: "Netherlands", city: "Eindhoven", address: "Techniekweg 7, Eindhoven", website: "medivant.example", since: "2024-11-11", favourite: false, contactEmail: "po@medivant.example", reportMode: "approve_first", disclosure: "disclosed", portalStatus: "active",
    crm: crm([c("c7", "Sanne de Boer", "Supply manager", "sanne@medivant.example", "+31 40 555 0170")],
      [t("t9", "Confirm steel grade for needle holders", "2027-02-15")],
      [m("m8", "2027-02-09T10:15", "them", "Email", "We have sent the PO for needle holders. Please confirm the steel grade and date.")]) },
];

export const leads: Lead[] = [
  { id: "l1", company: "Alpen Teamsport AG", country: "Switzerland", city: "Zürich", source: "Trade fair", stage: "quoted", templateId: "fb-thermo", quantity: 6000, valueMinor: 6_300_000, currency: "EUR", owner: "Usman Tariq", createdAt: "2027-01-14", buyerId: null,
    crm: crm([c("lc1", "Nadine Keller", "Category manager", "nadine@alpen.example", "+41 44 555 0133")],
      [t("lt1", "Call about the quote, ask for the PO", "2027-02-10"), t("lt2", "Post two size 5 samples", "2027-01-28", true)],
      [m("lm1", "2027-02-04T09:30", "us", "Email", "Here is our quote for 6,000 thermo-bonded balls, FOB Karachi."), m("lm2", "2027-02-09T13:45", "them", "Email", "The price works for us. Can you do the first 2,000 by the end of March?")]) },
  { id: "l2", company: "Ringside Supply Co.", country: "United States", city: "Philadelphia", source: "Website", stage: "sampling", templateId: "gloves", quantity: 2400, valueMinor: 6_120_000, currency: "USD", owner: "Hina Raza", createdAt: "2027-01-22", buyerId: null,
    crm: crm([c("lc2", "Andre Collins", "Owner", "andre@ringside.example", "+1 215 555 0119")],
      [t("lt3", "Ask what they think of the 12 oz sample", "2027-02-10"), t("lt4", "Prepare a quote for three colours", "2027-02-16")],
      [m("lm3", "2027-02-07T20:15", "them", "WhatsApp", "Samples arrived today. The padding feels right, testing this weekend.")]) },
  { id: "l3", company: "Clinique Outillage SARL", country: "France", city: "Lyon", source: "Referral", stage: "contacted", templateId: "surgical", quantity: 5000, valueMinor: 3_250_000, currency: "EUR", owner: "Usman Tariq", createdAt: "2027-01-30", buyerId: null,
    crm: crm([c("lc3", "Hugo Marchand", "Procurement", "hugo@clinique-outillage.example", "+33 4 55 50 01 77")],
      [t("lt5", "Send the instrument catalogue and certificates", "2027-02-08")],
      [m("lm4", "2027-02-02T10:05", "them", "Email", "Medivant recommended you. Which certificates do you hold for export to the EU?")]) },
  { id: "l4", company: "Southern Cross Kits", country: "Australia", city: "Brisbane", source: "LinkedIn", stage: "new", templateId: "garment", quantity: 1500, valueMinor: 1_230_000, currency: "USD", owner: "Hina Raza", createdAt: "2027-02-09", buyerId: null,
    crm: crm([c("lc4", "Mia Harrington", "Founder", "mia@sckits.example", "")], [t("lt6", "Introduce us and ask for the kit design", "2027-02-11")], [m("lm5", "2027-02-09T07:50", "them", "Email", "Hi, do you make sublimated rugby kits in runs of 1,500?")]) },
  { id: "l5", company: "Gulf Goal Trading", country: "United Arab Emirates", city: "Dubai", source: "Marketplace", stage: "contacted", templateId: "fb-machine", quantity: 12000, valueMinor: 4_800_000, currency: "USD", owner: "Usman Tariq", createdAt: "2027-01-11", buyerId: null,
    crm: crm([c("lc5", "Omar Haddad", "Trading manager", "omar@gulfgoal.example", "+971 4 555 0188")], [t("lt7", "Follow up on the price list", "2027-02-13")], [m("lm6", "2027-01-19T12:10", "them", "WhatsApp", "Send me your best price for promo balls, 12,000 pieces.")]) },
  { id: "l6", company: "Nordic Grapple", country: "Sweden", city: "Malmö", source: "Trade fair", stage: "new", templateId: "gloves", quantity: 400, valueMinor: 980_000, currency: "EUR", owner: "Hina Raza", createdAt: "2027-02-05", buyerId: null,
    crm: crm([c("lc6", "Elin Strand", "Buyer", "elin@nordicgrapple.example", "+46 40 555 0120")], [], []) },
  { id: "l7", company: "Bolton Schools Sport", country: "United Kingdom", city: "Bolton", source: "Website", stage: "lost", templateId: "fb-machine", quantity: 800, valueMinor: 360_000, currency: "GBP", owner: "Hina Raza", createdAt: "2026-12-03", buyerId: null, lostReason: "Order too small for our lowest price",
    crm: crm([c("lc7", "Graham Pike", "Administrator", "graham@boltonschools.example", "+44 1204 496 010")], [], [m("lm7", "2026-12-16T11:00", "them", "Email", "Thank you, but we found a local supplier.")]) },
];
