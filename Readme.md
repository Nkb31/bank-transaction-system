# BTS · Bank Transaction System

[Open the demo](https://bts-frontend-peach.vercel.app) · [React frontend](https://github.com/Nkb31/bts-frontend) · [Feature guide](GUIDE.md) · [Operations guide](OPERATIONS.md)

BTS is a banking simulation built around a double-entry ledger. Express commits each transfer with a debit, a credit and a payment event. A worker checks the ledger, evaluates unusual amounts with a Python model and sends flagged transfers to a human review queue.

**Use synthetic data only.** The hosted demo does not move real money. Model flags are experimental. The model cannot approve, reject or reverse payments.

## How a payment moves through BTS

```mermaid
flowchart LR
    Web[React on Vercel] --> API[Express on Render]
    API -->|atomic posting| DB[(MongoDB replica set)]
    DB -->|pending events| Worker[Payment worker]
    Worker <-->|delivery tickets| KV[(Render Key Value)]
    Worker -->|verify debit and credit| DB
    Worker -->|amount and prior history| ML[FastAPI on Render]
    ML -->|risk score| Worker
    Worker -->|review record| DB
    API -->|live updates| Web
```

| Component | Responsibility |
| --- | --- |
| [Posting](src/controller/transaction.controller.js) | Validates ownership, available funds, INR precision and idempotency keys. |
| [Delivery](src/services/paymentStream.js) | Uses Redis Streams when available. MongoDB keeps the durable event and handles fallback. |
| [Screening](src/services/screening.js) | Uses earlier outgoing transfers to build a history for eligible payments. First-time users can have insufficient history. |
| [Inference](ml/api.py) | Provides amount scoring, category suggestions, network analysis, spending estimates and grounded help. |
| [Review](src/routes/reviews.routes.js) | Restricts decisions, case history and event recovery to configured reviewers. |

## Run the seeded demo

Use Node.js 22, Python 3.14, uv and the MongoDB 7 server executable. Keep the two repositories side by side. The demo creates a temporary replica set and prints a temporary reviewer login. It runs locally for up to one hour and does not use the hosted database.

```powershell
git clone https://github.com/Nkb31/bank-transaction-system.git BTS
git clone https://github.com/Nkb31/bts-frontend.git BTS-frontend
cd BTS
npm ci
npm --prefix ../BTS-frontend ci
uv venv --python 3.14 .venv
uv pip install -r ml/requirements.txt
npm run ml:train
npm run ml:spending
npm run ml:lab
$env:MONGOD_BIN = "C:\Program Files\MongoDB\Server\7.0\bin\mongod.exe"
npm run demo
```

Adjust the executable path to your installation. Visit [localhost:8080/login](http://127.0.0.1:8080/login) and open **Reviews → Live payments**. The seed includes 25 transfers. Compare the flagged example with the sender’s history, then replay a completed event and check that the balance stays unchanged.

For Docker Compose, follow the [container setup](GUIDE.md#docker-demo-and-continuous-integration). The Compose database persists between runs and starts without the seeded reviewer.

## Develop against your own database

Create a local `.env` in this repository. Replace the sample secret with a newly generated random value. Use a replica set or an isolated Atlas database that supports transactions and change streams.

```dotenv
PORT=3000
MONGO_URI=mongodb://127.0.0.1:27017/bts_dev?replicaSet=rs0
JWT_SECRET=replace-with-a-random-secret
FRONTEND_URL=http://localhost:5173
BTS_ML_URL=http://127.0.0.1:8765
EMAIL_ENABLED=false
ENABLE_DEMO_DEPOSITS=false
```

After training, start `npm run ml:start` and `npm start` in separate terminals. Set `VITE_API_URL=http://localhost:3000` in the frontend before starting Vite. Enable demo deposits only on a disposable database. Never commit credentials, customer data or trained model files.

### Optional configuration

| Setting | Purpose |
| --- | --- |
| `REDIS_URL` | Private Redis-compatible endpoint for streams and short-lived summaries. |
| `BTS_REVIEWER_IDS` | Comma-separated list of trusted BTS user IDs. Defaults to no reviewers. |
| `BTS_TOTP_KEY` | Stable secret for authenticator enrollment. Plan a migration before changing an existing key. |
| `BTS_SCAN_SECONDS` | Batch scan interval for historical work. New postings enter the event worker automatically. |
| `BTS_ML_URL`, `BTS_ML_TOKEN` | HTTPS inference endpoint and matching server-only bearer token for hosted ML. |
| `BTS_SHADOW_MODEL`, `BTS_SHADOW_PERCENT` | Optional comparison model and percentage of eligible previews sampled in FastAPI. |

**Reviewer setup.** A signed-in user can copy their ID from **Manage → Security → Copy ID**. Confirm the identity of the intended reviewer before adding that ID to the backend allowlist. Apply the configuration and refresh the dashboard. A bank account number or email address cannot grant access.

**Email delivery.** Email verification, login codes, password reset and receipts are disabled in the public demo until a verified sender is available. For HTTPS delivery, configure `EMAIL_USER` with a verified sender address and `RESEND_API_KEY` with a sending key in the backend environment. Set `EMAIL_ENABLED=true` only after validating delivery in an isolated environment. The first origin in `FRONTEND_URL` receives verification links. The existing Gmail SMTP transport requires a host that permits SMTP. Authenticator apps work independently of email.

## API map

The [API root](https://bank-transaction-system-4938.onrender.com/) responds with a liveness message. Authenticated requests use `Authorization: Bearer <session-token>`.

| Route | Use |
| --- | --- |
| `POST /api/auth/register`, `POST /api/auth/login` | Register or begin sign-in. |
| `GET /api/security` | View your own user ID, authenticator status and sessions. |
| `GET /api/accounts`, `POST /api/accounts` | List or create accounts. |
| `POST /api/transactions` | Post a transfer using an idempotency key. |
| `GET /api/transactions/analytics` | Read monthly cash flow in paise. |
| `GET /api/reviews/stream` | Inspect live payments as a reviewer. |
| `POST /api/reviews/stream/recover` | Retry eligible scoring failures with revision checks. |

## Testing and deployment

| Command | Checks |
| --- | --- |
| `npm test` | Node tests. Set `MONGOD_BIN` for integration tests and `TEST_REDIS_URL` only for a disposable Redis instance. |
| `npm run ml:test` | Python model, data contract and artifact checks. |
| `npm run ml:evaluate` | Retrieval, grounding and abstention examples. |
| `npm run ml:benchmark` | Synthetic latency and repeatability against a local ML server. |
| `npm run test:e2e` | Chrome sign-in, deposit, replay, metrics and data restore with disposable services. |
| `npm run test:public` | Build the sibling frontend and test the public demo in Chromium, Firefox and WebKit at 390 and 1440 pixels. |

The [GitHub Actions workflow](.github/workflows/verify.yml) builds the containers and checks the model, integration suite and Compose API. The Express service deploys from `main`. The separate Render ML service uses the Docker image with the `hosted:app` entry point, a public `/ready` probe and authenticated inference routes. Its deployment is manual. A backend push alone does not update the hosted model.

For the public check, install dependencies in both repositories and run `npx playwright-core install chromium firefox webkit` in BTS. Run one engine with `npm run test:public -- webkit`. For existing browser installations, the runner accepts `CHROMIUM_BIN`, `FIREFOX_BIN`, `WEBKIT_BIN` and a matching `BTS_PLAYWRIGHT_CORE` module path.

The check serves a temporary production build on localhost and blocks external and API requests. It reports single-run timings for DOM readiness, first contentful paint when available, and the interval from scrolling to observed playback. The small viewport uses simulated touch. Physical device testing and hosted network measurements are separate checks.

The public demo creates browser performance marks under `bts.demo.` once per step per document. They record playback, the end of the clip including seeks, the demo link click, a simulated transfer and the signup link click. The last step measures interest in signup. The test stops before entering personal details. No events are uploaded or saved across reloads.

See [OPERATIONS.md](OPERATIONS.md) for measured synthetic results, the restore drill, monitoring stack, Airflow schedule and Kubernetes manifests. These optional tools require separate setup.
