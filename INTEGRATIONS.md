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

The worker supports local capture and Resend simulator mode. With no `RESEND_API_KEY`, local development writes messages to the ignored `.reset/mail.jsonl`. Set `MOCK_MAIL_FILE` to override that path. Captured test messages include private links for verification, password reset, and guest management. Keep the file local and use fictional records. Without a key in production, the worker suppresses email instead of writing local files.

### Set up Resend for testing

1. Create a [free Resend account](https://resend.com/pricing) and open [API Keys](https://resend.com/api-keys).
2. Create a key with **Sending access** and store it in the project-root `.env` as `RESEND_API_KEY`. Set `EMAIL_FROM=onboarding@resend.dev`. Keep the key out of chat, frontend configuration, and source control.
3. Run `npm run test:resend` to send three synthetic messages to Resend's delivered, bounced, and complained simulators. The command reports API acceptance and a message ID. Use that ID in the Resend Emails dashboard to inspect the simulated event.
4. Restart the worker to test application jobs. Use a simulator address as the account or appointment email. Use local capture when you need to open the generated links and complete account flows yourself.

The adapter allows only `delivered@resend.dev`, `bounced@resend.dev`, and `complained@resend.dev`. Other recipients are suppressed before any network request. Resend's test sender restricts sending to ordinary addresses without a verified domain. The worker records `accepted` when the provider returns an ID. The Resend dashboard shows subsequent event outcomes, and Reset does not currently ingest delivery webhooks. Webhook verification requires a separately approved public HTTPS endpoint.

Resend mode submits over HTTPS and records job status and the provider ID in MongoDB. It does not read or write the mock email file, so it works on an ephemeral application filesystem. MongoDB remains the durable dependency. For real email delivery, verify a studio-controlled domain and review the simulator-only policy before changing it.

[Resend test addresses](https://resend.com/docs/dashboard/emails/send-test-emails) · [API key permissions](https://resend.com/docs/dashboard/api-keys/introduction) · [Sending restrictions](https://resend.com/docs/api-reference/errors) · [Webhook setup](https://resend.com/features/webhooks)

The Contact form uses the same worker. Enter a fictional .test address and message on /contact. In Resend mode, look up the subject "Reset demo contact message" in the Resend dashboard. The worker sends to the delivered simulator, and the form confirms queueing. In local capture mode, inspect the captured message instead. The submitted address is never a recipient or reply-to address.
