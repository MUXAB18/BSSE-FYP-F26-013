# Privacy-Preserving Traceability

> Buyers can trace and verify an order's full production history. Exporters keep their vendor and workshop network private, and workers' personal data stays protected.
> Related: [FEATURES.md §11](FEATURES.md#11-buyer-portal-and-traceability-f-buy-f-trc) · [SECURITY.md](SECURITY.md) · [DATA_MODEL.md §2.4](DATA_MODEL.md#24-traceability)

---

## 1. The tension we resolve

| Stakeholder | Wants | Fears |
|---|---|---|
| Buyer | Proof of where and how goods were made, labour compliance, real progress | Fake updates, hidden subcontracting |
| Exporter | Win the buyer's trust, keep orders | Buyer goes **directly to the exporter's vendors** and cuts them out |
| Vendor / workshop | Steady work | Being exposed, being blamed |
| Worker | Fair treatment | Personal data and photos shared without consent |

Sialkot context: hand-stitched footballs have a history of child-labour scrutiny, and buyers increasingly ask for supply-chain due diligence. Traceability is valuable, but a naive "show everything" design breaks the exporter's business model.

## 2. Principles

1. **Verify without revealing.** Buyers can confirm *that* a step happened, *when*, *in which area*, and *under which attestations*, without learning *who* did it.
2. **Exporter-controlled disclosure.** Per buyer or per order: `private` → `pseudonymous` (default) → `disclosed`.
3. **Tamper evidence.** History is append-only and hash-chained, so retroactive edits can be detected.
4. **Data minimisation.** Buyer views are a **projection** computed by the server. Hiding is never done by the client.
5. **No worker PII to buyers.** No worker names, phone numbers or faces.

## 3. Visibility levels

| Data | `private` | `pseudonymous` (default) | `disclosed` |
|---|---|---|---|
| Stage name, dates, quantities, progress | ✓ | ✓ | ✓ |
| QC results, buyer-shareable photos | ✓ | ✓ | ✓ |
| Where (in-house vs outsourced) | "In-house or partner" | "Partner unit" | ✓ |
| Vendor identity | hidden | **Stable pseudonym**, e.g. "Stitching Unit B · Sialkot" | Legal name + area |
| Vendor attestations (e.g. no child labour, valid until…) | hidden | ✓ (attached to the pseudonym) | ✓ |
| Vendor contact details | never | never | only if the exporter explicitly adds them |
| Worker identity | never | never | never |

**Pseudonyms** are stable per `(exporter, buyer, vendor)`. The buyer can see "the same unit stitched lots 1–6", but different buyers get different pseudonyms, so they can't combine notes to identify a vendor.

## 4. Buyer projection

- Built server-side in `apps/api/src/modules/trace/projection.ts` *(planned)*.
- Uses an **allow-list** of fields (never a deny-list), with a zod `BuyerOrderView` schema in `packages/shared`.
- Location is coarse: city or area only, never an address or GPS.
- Photos are included only if `visibility = buyer_shareable`, and only after the EXIF/GPS strip. Face blurring is Could.
- Automated tests ([TESTING.md](TESTING.md)) assert that no vendor `legal_name`, `contact_phone` or user name ever appears in any buyer endpoint response or in LLM fact packs.

## 5. Hash-chained event log

Each order has an append-only `trace_events` chain:

```
hash_n = SHA-256( prev_hash || seq || event_type || canonical_json(payload_public) || created_at || salt_commitment )
hash_0 prev_hash = SHA-256("exora:" || order_id)
```

- `payload_public` holds the buyer-safe facts (stage, qty, time, pseudonym, attestation IDs).
- Private details (the real vendor ID, worker ID) are **not** in the hashed public payload. Instead a **salted commitment** is included: `salt_commitment = SHA-256(private_ref || random_salt)`. Later, for an audit or dispute, the exporter can reveal `private_ref + salt` to a chosen auditor, who can check that it matches. This is **selective disclosure**: the exporter commits to the facts now and reveals them only to whoever needs them.
- Corrections never edit old events. A new `correction` event points to the one it corrects.
- **Verify in browser (F-TRC-04):** the buyer portal downloads the chain and recomputes the hashes client-side with WebCrypto, then shows ✓ or the first broken link.
- **External anchoring (Could, F-TRC-05):** a daily Merkle root of all chain heads is anchored to a public timestamping service such as OpenTimestamps. This proves that the history existed at that time and was not rewritten later, even by the platform operator.

> **Why not blockchain?** We get tamper-evidence and external anchoring without the cost, latency and complexity of operating a ledger, and without putting business data on a public chain. See ADR-012 in [DECISIONS.md](DECISIONS.md).

## 6. Attestations

- Exporters record vendor attestations (e.g. no child labour, fire safety, fair wage) with the issuer (self, third-party auditor, chamber or association), a validity date and an evidence file.
- Buyers see: "Partner unit · Stitching Unit B · ✓ No-child-labour attestation (third-party audit, valid until 2027-09)". The evidence file is shared only if the exporter allows it.
- An expired attestation shows ⚠ to the buyer and alerts the exporter.

## 7. Worker privacy

- The worker app collects only name, phone and role. No CNIC is needed.
- Photo guidelines in the app tell workers to photograph the **product, not people**. Face blurring is Could.
- Location is never collected from the device.
- Workers can see what their account holds. Deactivation removes personal data from buyer-facing data (which never contained it anyway).

## 8. Threats and mitigations

| Threat | Mitigation |
|---|---|
| Buyer infers vendor identity from photos (signboards) | Photo review option before marking it shareable. Guidance in the app. |
| Buyer correlates pseudonyms across exporters | Pseudonyms are per exporter–buyer pair |
| Exporter fakes progress | Device-signed events (device ID, server receive time), photo hashes, anomaly flags (e.g. 5,000 pcs updated in 1 minute), hash chain prevents silent backdating |
| Platform operator rewrites history | External anchoring (C) |
| API leaks private fields | Allow-list projection plus automated leak tests plus code review rule |
| LLM report leaks vendor names | Fact packs use the projection, and the validator checks the vendor-name list ([AI_REPORTING.md §2.4](AI_REPORTING.md#24-validators-f-ai-03-these-must-have-unit-tests)) |
