# Integration setup

Local defaults are mock deposit payment, file-captured email, and mock calendar status. Provider credentials enable each adapter independently. The credentialed paths require separate test verification.

## Paystack test mode

Set `PAYSTACK_TEST_SECRET` to a test secret beginning with `sk_test_`. Use test card details and a fictional email. Checkout returns to the configured web origin and the API verifies the reference, amount, NGN currency, and successful transaction status before confirming.

Configure a test webhook pointing to `/api/v1/webhooks/paystack` only once you have an approved externally reachable HTTPS endpoint. This adapter implements the specification’s `x-paystack-signature` raw-body HMAC and queues a deduplicated server verification job. Charge success alone never confirms a booking. If your dashboard uses only the newer `Paystack-Signature` header, server polling can verify transactions while the webhook adapter is updated for that header.

Verify a normal payment, reload after the checkout redirect, repeat a signed event, and test a late success after another appointment acquires the same slots. Confirm the test refund in Paystack and watch the payment move from refund pending to refunded. If a refund request times out ambiguously, inspect the provider dashboard before manual reconciliation. [Transaction API](https://paystack.com/docs/api/transaction/) · [Webhooks](https://paystack.com/docs/payments/webhooks/) · [Refunds](https://paystack.com/docs/payments/refunds/)

## Google Calendar

Enable Calendar API for an OAuth web client, configure the consent screen in testing, and add the intended Google account as a test user. Register the exact `GOOGLE_CALLBACK` browser URL. Set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and a persistent random `ENCRYPTION_KEY` of at least 32 bytes. Sign in as a writable admin and connect Google from Integrations. Select a dedicated writable studio calendar. The browser forwards the OAuth result to the API and the API validates the single-use state against the current administrator session.

Confirm, reschedule, and cancel a fictional appointment. Verify a single stable event without customer contact details, updated times, and deletion after cancellation. The database owns availability. Google edits do not block time slots. Use the original dedicated calendar to delete old events before switching calendars or disconnecting. Disconnect queues token revocation. Google test-mode refresh token lifetimes may be limited. [OAuth web-server flow](https://developers.google.com/identity/protocols/oauth2/web-server) · [Calendar event IDs](https://developers.google.com/workspace/calendar/api/v3/reference/events/insert)

## Email

With `RESEND_API_KEY` unset, the worker writes JSON lines to the ignored `.reset/mail.jsonl`. Open captured verification, password-reset, and booking-management links locally. The capture contains private demo capabilities and should stay local.

To test Resend intentionally, set `RESEND_API_KEY` and `EMAIL_FROM`. Verify a sender domain or use Resend’s onboarding sender with its authorized test recipient. Check verification, reset, confirmation, reschedule, cancellation and reminder delivery. The worker skips reminders whose send date already passed when the appointment was booked or whose version no longer matches. [Send email](https://resend.com/docs/api-reference/emails/send-email) · [Idempotency keys](https://resend.com/docs/dashboard/emails/idempotency-keys)
