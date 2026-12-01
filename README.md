# Reset Studio

Reset is a full-stack portfolio project for a fictional grooming and wellness studio in Abuja, Nigeria. It demonstrates service discovery, transactional appointment booking, deposit verification, customer self-service, and studio administration.

## Explore the demo

- Browse the service catalogue and book as a guest or with an account. Choose a specialist or select any available specialist.
- Hold an appointment for 15 minutes, simulate a 25% deposit, and manage the booking through an expiring guest link or the customer portal.
- Create an account, verify its email, recover its password, and view upcoming appointments and history.
- Follow booking, payment, refund, and reminder updates in your notification inbox.
- Use a local admin account to inspect appointments, schedules, services, integration status, and audit history. Enable admin writes explicitly in a private local environment to try changes.

Use fictional details such as an email address ending in `.test` for local capture. The Contact form queues fictional messages for local capture or the Resend simulator. The page lists the Resend delivery simulator.

## Architecture

| Workspace | Responsibility | Stack |
| --- | --- | --- |
| `apps/web` | Public site, booking, customer portal, admin UI | Vue 3, Vite, Tailwind CSS, Vue Router, Pinia |
| `apps/api` | REST API, authentication, booking, background jobs | Node.js, Express, Zod, Mongoose, MongoDB |
| `packages/contracts` | Shared catalogue and formatting | JavaScript |
| `tests` | API, contract, and browser tests | Vitest, Supertest, Node test runner, Playwright |

Availability combines studio hours, specialist schedules, breaks, and existing locks. The API acquires all required 15-minute locks in one MongoDB transaction. A unique specialist-and-time index protects against overlapping bookings when customers select the same slot concurrently. Rescheduling swaps locks atomically. If a verified payment arrives too late to reacquire the slot, the worker handles refund reconciliation.

The API stores amounts as integer kobo and times in UTC. The UI displays West Africa Time. Access tokens are short-lived, refresh sessions rotate, and appointment routes check ownership. A separate worker leases durable MongoDB jobs and retries recoverable payment, email, and calendar operations.

[OpenAPI contract](openapi.json) · [Integration setup](INTEGRATIONS.md)

## Run locally

Use Node.js 22 or later, npm, and a MongoDB replica set. With Docker running, use the included Compose service:

```sh
npm ci
docker compose up -d
docker compose exec mongo mongosh --quiet --eval "rs.initiate({_id:'rs0',members:[{_id:0,host:'localhost:27017'}]})"
docker compose ps
```

Initialize the replica set once per Docker volume and wait for MongoDB to report healthy. You can also set `MONGO_URI` to an existing replica set.

Copy `.env.example` to `.env` and leave provider credentials blank for mock mode. To try admin, set `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` before seeding. Set `ADMIN_WRITES=true` to enable changes in a private local demo.

```sh
npm run seed
npm run dev
```

Open [localhost:5173](http://localhost:5173). Vite proxies API requests to port 3000. Keep one worker running. Local mail is captured in `.reset/mail.jsonl`. That file contains private demo links.

The seed is additive. To intentionally clear the dedicated local database, stop the app and worker, run `npm run reset:demo -- --confirm-local-reset`, and seed again.

## Test

```sh
npm run lint
npm run build
npm run test:contracts
npm test
npx playwright install chromium
npm run e2e
```

The API suite creates a temporary MongoDB database and tests concurrent booking, late payments, duplicate delivery, rescheduling, cancellation, and account authorization. MongoDB Memory Server downloads a binary unless it is cached. Set `TEST_MONGO_URI` to use an available replica set. Seed the local database and leave provider credentials blank for browser tests.

## Integrations and limits

| Integration | Local default | Credentialed adapter |
| --- | --- | --- |
| Payments | Simulated deposits and refunds | Paystack test mode |
| Email | File capture | Resend delivery simulators |
| Calendar | Simulated sync status | Google OAuth and one-way event sync |

Credentialed adapters are implemented and require end-to-end verification. Changes made directly in Google Calendar do not affect studio availability. Ordinary cancellation refunds require studio review. A hosted demo needs HTTPS, isolated fictional data, and independent server-side secrets.

The studio photograph is generated artwork created for this project.
