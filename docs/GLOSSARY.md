# Glossary

> Domain and project terms. Use these names in code, the UI and the docs so they stay consistent.

| Term | Urdu / local | Meaning in Exora | Code name |
|---|---|---|---|
| Exporter | ایکسپورٹر | Sialkot manufacturer/exporter. A tenant organisation. | `Organisation(kind=exporter)` |
| Buyer | خریدار | Foreign brand, importer or retailer that places orders | `Organisation(kind=buyer)` |
| Buyer link | — | Relationship between one exporter and one buyer, with report and disclosure settings | `BuyerLink` |
| Order / PO | آرڈر | Purchase order from a buyer | `Order` |
| Order line | — | One product/variant + quantity in an order | `OrderLine` |
| Lot / chunk | لاٹ | A batch of an order line that moves through stages together, tracked with a QR tag | `Lot` |
| Stage | مرحلہ | A production step (cutting, printing, stitching…) | `OrderStage`, `StageTemplate` |
| Lot-stage | — | One lot at one stage, holding running quantity totals | `LotStage` |
| Task | کام | A lot-stage assigned to a section, vendor or worker | `Task` |
| Progress event | — | An append-only record of quantity done or rejected | `ProgressEvent` |
| Section | شعبہ | In-house department (e.g. stitching hall) | `Section` |
| Vendor / workshop | ٹھیکیدار (thekedar), کارخانہ | Outside unit that does one or more stages | `Vendor` |
| Karigar / worker | کاریگر | Skilled worker on the floor | `role=worker` |
| Supervisor | سپروائزر | Person in charge of a section | `role=supervisor` |
| Merchandiser | مرچنڈائزر | Exporter staff who manage orders and buyer communication | `role=manager` |
| Product template | — | A reusable stage pipeline for a product type | `ProductTemplate` |
| QC checkpoint | چیکنگ | Quality-control stage with pass/reject | `type=qc_checkpoint` |
| Rework | دوبارہ کام | Rejected units sent back to be fixed | `qty_rework` |
| Transfer | — | Movement of a lot to or from a vendor (dispatch/receive) | `type=transfer` |
| Gate pass | گیٹ پاس | Paper slip for goods leaving or entering the factory | photo evidence on transfer |
| DPE | — | Delivery Promise Engine: predicts the ETA with confidence | `dpe` module |
| P50 / P85 | — | Dates with a 50% / 85% probability of finishing by then | `p50Date`, `p85Date` |
| Promised date | — | Ship date the exporter committed to the buyer | `promisedShipDate` |
| At risk | خطرہ | P85 is after the promised date | `risk=at_risk` |
| Fact pack | — | Structured, DB-computed facts given to the LLM | `FactPack` |
| Report mode | — | `auto_send` / `approve_first` / `digest_only` per buyer | `reportMode` |
| Buyer projection | — | Privacy-filtered, server-side view of an order for buyers | `BuyerOrderView` |
| Pseudonym | — | Stable alias for a vendor shown to a buyer | `VendorPseudonym` |
| Disclosure policy | — | `private` / `pseudonymous` / `disclosed` | `disclosurePolicy` |
| Hash chain | — | Tamper-evident linked list of trace events per order | `TraceEvent` |
| Attestation | — | Compliance claim about a vendor (e.g. no child labour) | `Attestation` |
| TT | ٹی ٹی | Telegraphic Transfer (bank wire) | `method=TT` |
| LC | ایل سی | Letter of Credit | `method=LC` |
| DP / DA | — | Documents against Payment / Acceptance | payment terms |
| Incoterm | — | Delivery terms (FOB, CIF, EXW…) | `incoterm` |
| Advance / Balance | ایڈوانس / بقایا | Payment before production / before or after shipment | `PaymentMilestone` |
| NTN | این ٹی این | National Tax Number (FBR) | `organisation.ntn` |
| SCCI | — | Sialkot Chamber of Commerce & Industry | `chamberName` |
| SECP | — | Securities & Exchange Commission of Pakistan (company registration) | verification doc |
| Expo Go | — | The Expo app that runs our React Native worker app without a native build | — |
| Prisma | — | ORM and migration tool for the PostgreSQL database | `packages/db` |
| Outbox | — | DB table holding events to publish (reliable automation) | `outbox` |
| DLQ | — | Dead-letter queue for jobs that failed after retries | BullMQ |
| MoSCoW | — | Must / Should / Could / Won't priority | FEATURES.md |
