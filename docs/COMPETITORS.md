# Competitor Analysis and "Gap We Fill"

> ⚠ **Draft to verify.** This table is a pre-filled starting point based on each product's publicly stated positioning. Before it goes into the proposal or thesis, the team **must** check every cell against the product's current website or documentation, add the source link and access date, and replace or keep entries to match the team's own 19-competitor research.
> Legend: ✓ = core feature · ◐ = partial / via add-on / generic · ✗ = not offered / not a focus · ? = not yet verified
> Related: [PRD.md](PRD.md) · [FEATURES.md](FEATURES.md)

---

## 1. Competitor list (19)

| # | Product | Category | Target | Notes (to verify) | Source / accessed |
|---|---|---|---|---|---|
| 1 | WhatsApp Business (status quo) | Messaging | Everyone | What exporters use today: chats, groups, catalogue | |
| 2 | Excel / Google Sheets (status quo) | Spreadsheet | Everyone | Manual trackers | |
| 3 | Odoo (MRP, Inventory) | Open-source ERP | SME to enterprise | Modular. Needs configuration and a partner. | |
| 4 | SAP Business One | ERP | SME | Licensing cost. Implemented by partners. | |
| 5 | Zoho Inventory / Zoho Creator | SaaS ops / low-code | SME | Generic. Can be customised. | |
| 6 | Katana | Cloud MRP | Small manufacturers | Production and inventory | |
| 7 | MRPeasy | Cloud MRP | Small manufacturers | Production planning | |
| 8 | Fishbowl | Inventory / MRP | SME (US-focused) | | |
| 9 | monday.com | Work management | Teams | Generic boards and automations | |
| 10 | Trello / Asana | Task management | Teams | Generic | |
| 11 | WFX (World Fashion Exchange) | Apparel ERP / PLM | Apparel brands and manufacturers | Apparel-specific | |
| 12 | BlueCherry (CGS) | Apparel ERP / PLM | Apparel enterprise | | |
| 13 | Centric PLM | PLM | Fashion, consumer goods | | |
| 14 | Inspectorio | Quality and compliance network | Brands, retailers, factories | QC inspections, risk | |
| 15 | QIMA | Inspection / audit services + platform | Brands, importers | | |
| 16 | TrusTrace | Supply-chain traceability | Fashion brands | Brand-driven traceability | |
| 17 | Retraced | Supply-chain transparency | Fashion brands | | |
| 18 | Sourcemap | Supply-chain mapping | Enterprises | | |
| 19 | Infor Nexus | Supply-chain network | Enterprise retail / brands | | |

> Possible swaps if the team's list differs: Provenance, Fairfood, Bamboo Rose, Apparel Magic, Kinaxis, local Pakistani ERP vendors. Local alternatives are important for the "Sialkot fit" argument.

## 2. Feature matrix

| Capability | Exora | WA | Excel | Odoo | SAP B1 | Zoho | Katana | MRPeasy | Fishbowl | monday | Trello | WFX | BlueCherry | Centric | Inspectorio | QIMA | TrusTrace | Retraced | Sourcemap | Infor Nexus |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Order → lot → stage tracking | ✓ | ✗ | ◐ | ✓ | ✓ | ◐ | ✓ | ✓ | ◐ | ◐ | ◐ | ✓ | ✓ | ◐ | ✗ | ✗ | ◐ | ◐ | ✗ | ◐ |
| Outside vendor / workshop stage tracking | ✓ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ✗ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ✗ | ◐ | ◐ | ◐ | ◐ |
| Simple worker app (low-literacy, Urdu, offline) | ✓ | ◐ | ✗ | ◐ | ✗ | ✗ | ◐ | ◐ | ✗ | ✗ | ✗ | ? | ? | ✗ | ◐ | ✗ | ✗ | ✗ | ✗ | ✗ |
| QR lot tags | ✓ | ✗ | ✗ | ✓ | ◐ | ◐ | ◐ | ◐ | ✓ | ✗ | ✗ | ? | ? | ✗ | ✗ | ✗ | ◐ | ◐ | ✗ | ◐ |
| Automated LLM stage reports to buyer | ✓ | ✗ | ✗ | ✗ | ✗ | ◐ | ✗ | ✗ | ✗ | ◐ | ✗ | ? | ? | ? | ◐ | ◐ | ? | ? | ✗ | ✗ |
| Buyer portal with live trace | ✓ | ✗ | ✗ | ◐ | ◐ | ◐ | ✗ | ✗ | ✗ | ◐ | ◐ | ◐ | ◐ | ◐ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Probabilistic delivery promise (ETA + confidence) | ✓ | ✗ | ✗ | ◐ | ◐ | ✗ | ◐ | ◐ | ✗ | ✗ | ✗ | ? | ? | ✗ | ◐ | ✗ | ✗ | ✗ | ✗ | ◐ |
| Payment milestones linked to production | ✓ | ✗ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ✗ | ✗ | ◐ | ◐ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ◐ |
| Business verification (chamber) | ✓ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ |
| Privacy-preserving vendor traceability | ✓ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ? | ✗ | ? | ? | ? | ✗ |
| Tamper-evident history | ✓ | ✗ | ✗ | ◐ | ◐ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ? | ? | ? | ? | ? | ✗ |
| Sialkot product templates (football, gloves, surgical) | ✓ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ◐ | ◐ | ✗ | ◐ | ◐ | ✗ | ✗ | ✗ | ✗ |
| Affordable for a mid-size Pakistani exporter | ✓ | ✓ | ✓ | ◐ | ✗ | ◐ | ◐ | ◐ | ◐ | ◐ | ✓ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ |
| Setup without a consultant | ✓ | ✓ | ✓ | ✗ | ✗ | ◐ | ✓ | ✓ | ◐ | ✓ | ✓ | ✗ | ✗ | ✗ | ◐ | ◐ | ◐ | ◐ | ◐ | ✗ |

*All non-Exora cells are unverified hypotheses until a source is added in §1.*

## 3. Positioning map

```mermaid
quadrantChart
  title Positioning (hypothesis)
  x-axis Generic tool --> Built for Sialkot exporters
  y-axis Internal-only visibility --> Buyer-facing traceability
  quadrant-1 Our target
  quadrant-2 Brand-side traceability
  quadrant-3 Generic internal tools
  quadrant-4 Vertical ERPs
  WhatsApp: [0.15, 0.2]
  Excel: [0.1, 0.1]
  Odoo: [0.3, 0.25]
  monday: [0.2, 0.3]
  Katana: [0.35, 0.15]
  WFX: [0.6, 0.35]
  TrusTrace: [0.35, 0.8]
  Sourcemap: [0.25, 0.75]
  Inspectorio: [0.45, 0.7]
  Exora: [0.88, 0.85]
```

## 4. The gap we fill

1. **Built from the exporter's side, not the brand's.** Traceability platforms (TrusTrace, Retraced, Sourcemap) are usually bought by brands and push data collection down to suppliers. ERPs are built for internal operations. Exora is the exporter's own tool that also **serves** the buyer.
2. **The last mile of the shop floor.** Few tools are designed for low-literacy, Urdu-speaking workers and small outside workshops on shared, often offline Android phones.
3. **Automation of buyer communication.** Stage and chunk reports are written by an LLM and sent automatically, with numeric guardrails, replacing ad-hoc WhatsApp photos.
4. **Honest delivery promises.** An ETA with a confidence level, learned from the exporter's own vendors, plus early risk warnings.
5. **Trust without exposure.** Verified business (chamber) + tamper-evident trace + vendor pseudonymity. The buyer gets the proof, and the exporter keeps the network.
6. **Money tied to production.** Advance, balance and LC milestones shown next to actual production progress.
7. **Price and setup fit.** Self-serve onboarding, Sialkot templates out of the box, no consultant.

## 5. How to finish this doc (P0 task)

- [ ] Confirm the 19 products (match the team's research).
- [ ] For each, record the source URL and the date accessed in §1.
- [ ] Verify each matrix cell. Replace `?` with ✓/◐/✗.
- [ ] Add pricing (public tier or "quote only").
- [ ] Interview quotes from exporters about the tools they have tried.
- [ ] Update §4 if the evidence changes the argument.
