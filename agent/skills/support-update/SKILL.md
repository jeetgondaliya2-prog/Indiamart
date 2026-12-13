---
description: Use when writing for support agents, customers or the public status page, for example when the support night lead asks what is going on.
---

# Plain-language update

Support needs something they can paste to customers within minutes. Write for the person who asked, in their language: Hinglish if they wrote Hinglish.

For the support team (Slack or DM), at most 5 short lines:

1. What customers see, in their words ("payment deducted but order not placed").
2. Their money is safe. Payments taken without an order are refunded automatically by reconciliation: the refund starts within 24 hours and shows in the bank in 5-7 working days. Customers don't need to pay again or raise a dispute. Use these timings unless the payments team gave different ones.
3. What we are doing, without internal service names and without blaming the partner.
4. What support should do: collect order or transaction IDs, tag tickets PAY-INCIDENT, and ask customers not to retry the payment again and again right now.
5. When the next update comes, for example "within 30 minutes".

For customers or the public status page: 2-3 sentences, no internal names, no cause you aren't sure of, no ETA you can't keep. A public status page post goes through `request_action` (update_status_page), and the engineering lead should know before it goes out.

Never promise a time you don't know. Never blame the partner in public.
