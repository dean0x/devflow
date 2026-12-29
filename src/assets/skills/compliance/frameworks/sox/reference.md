# SOX — Code-Level Checks

**Law**: Sarbanes-Oxley Act of 2002 — §404 (Internal Controls) and §802 (criminal penalties for altering documents)

SOX §404 applies to internal controls over financial reporting (ICFR). Relevant code areas: financial data stores, general ledger integrations, ERP connectors, billing systems, and the CI/CD change-management pipeline that deploys them.

## ITGC — IT General Controls

IT General Controls are the primary SOX intersection with software engineering. Key domains:

### Change Management (CC8.1 in SOC 2 terms; ITGC-CM)

All changes to financial systems must follow:
1. Documented change request with business justification
2. Code review by someone other than the author
3. Testing in a non-production environment
4. Approval by an authorized approver (segregation of duties)
5. Deployment via the automated pipeline — no manual console/DB changes

**Code review flag**: any migration, schema change, or configuration update to a financial system that lacks a PR and reviewer.

### Segregation of Duties (ITGC-SOD)

- The developer who implements a financial feature must not be the sole approver of their own change
- Service accounts used to process financial transactions must not have the ability to modify their own audit logs
- No single role can initiate AND approve a financial transaction

### Access Management (ITGC-AM)

- Access to financial system databases must be role-based; no shared credentials
- Privileged access (e.g., direct DB write to a ledger table) requires just-in-time approval and audit logging
- Offboarding must revoke financial system access promptly, within the period your control sets

## Records Retention and Destruction

SOX sets no general retention period for the financial records of a company. The auditor keeps audit records for 7 years (17 CFR 210.2-06; PCAOB AS 1215.14). Set your own period with counsel. Code obligations:
- `retainUntil` on financial records = created + the period in your retention policy
- It is a crime to destroy records with intent to impede a federal investigation (§802, 18 U.S.C. 1519). Block deletion during a legal hold; implement hard guards
- Keep audit logs that cover financial transactions for the period in your retention policy

```typescript
// Retention guard: block deletion before the end of the policy period
async function deleteRecord(id: string): Promise<Result<void, DeleteError>> {
  const record = await financialRepo.findById(id);
  if (!record) return Err({ type: 'NotFound' });
  if (record.legalHold) return Err({ type: 'LegalHold' });
  if (record.retainUntil > new Date()) {
    return Err({ type: 'RetentionPolicyViolation', retainUntil: record.retainUntil });
  }
  await financialRepo.delete(id);
  return Ok(undefined);
}
```

## Delta vs SOC 2 CC8.1

SOC 2 CC8.1 covers change management for all in-scope systems. SOX adds:
- **Criminal liability** for records destruction with intent to impede an investigation (§802)
- External audit attestation (§404(b)); non-accelerated filers and emerging growth companies are exempt
- Explicit segregation of duties for financial transaction approvals

## Common Code-Level Gaps

- No retention guard or legal hold on financial record deletion
- Developer self-merging PRs for financial system changes (ITGC-SOD)
- Audit log sink with write access granted to the application service account (ITGC-AM)
- Financial data in a non-production environment without de-identification (ITGC-AM)
