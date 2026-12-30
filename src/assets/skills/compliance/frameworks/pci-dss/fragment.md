## Mapping
| Req 3 | Req 3.5.1 | Req 3/4 | Req 10.x | Req 3.2.1 | Req 1/2 |

## Reference
Scope minimization, no CVV/track data, Req 3/6.x/10, tokenization; need-based retention (Req 3.2.1)

## Checklist
- [ ] No CVV, PIN or full track data after authorization; a stored full PAN is unreadable and only for a stated business need

## Rule
- Apply PCI DSS: never keep CVV, PIN or track data after authorization; store a full PAN only if it is unreadable and has a stated business need; minimize where cardholder data goes.
