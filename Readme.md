# Bank Transaction System

A banking demo with an Express and MongoDB ledger, React client, event-driven screening and a local FastAPI model service.

See the [operations and portfolio guide](OPERATIONS.md) for the architecture diagram, seeded demo, browser tests, monitoring stack, experiment tracking, recovery drill and deployment instructions.

## Features
- User Authentication (JWT)
- Account Management
- Money Transfer
- Transaction History
- Secure APIs

## Tech Stack
- Node.js
- Express.js
- MongoDB
- JWT
- bcrypt

## Installation

### Clone the Repository

```bash
git clone https://github.com/Nkb31/bank-transaction-system.git
cd bank-transaction-system
```

### Install Dependencies

```bash
npm install
```

### Configure Environment Variables

Create a `.env` file:

```env
PORT=5000
MONGO_URI=your_mongodb_connection_string
JWT_SECRET=your_secret_key
FRONTEND_URL=http://localhost:5173
```

For production, set `FRONTEND_URL` to the deployed frontend origin, such as
`https://bts-frontend-peach.vercel.app`. Multiple allowed origins can be comma-separated.

### Run the Server

```bash
npm start
```
## API Endpoints

### Authentication
-POST /api/auth/register
-POST /api/auth/login
-POST /api/auth/logout

### Accounts
-POST /api/accounts
-GET /api/accounts
-GET /api/accounts/balance/:accountId

### Transactions
-POST /api/transactions
-POST /api/transactions/system/initial-funds

## Cash flow and demo setup

Use a MongoDB replica set for posting. Demo funding is off by default. For an isolated demo, set `ENABLE_DEMO_DEPOSITS=true` in the backend environment and restart. Never enable this on a real ledger. The app no longer accepts interactive system logins. Rotate any old funding credentials and invalidate old system sessions before deployment.

The transfer API accepts numeric INR amounts with up to two decimal places. New entries store integer amountPaise alongside amount. Old rupee entries are rounded individually on read. Reuse the original request key and payload for retries. A changed payload or legacy key returns 409.

Authenticated GET /api/transactions/analytics returns six IST calendar months in paise. Own-account movements are excluded. Funding is separate. The fallback forecast averages the last four completed months when each has outflow. With five active months, the optional spending model can supply the estimate. The experimental alert compares each outgoing amount with up to 100 prior outgoing transfers within that window. After 20 samples it flags new highs over three times the third-largest prior value. It never authorizes or denies transfers.

Run `node scripts/synthetic.js` to stream deterministic JSONL to stdout and evaluation metrics to stderr. Redirect stdout to a local file for offline analysis. These simulated anomalies are not confirmed fraud. No database connection is used.

Run `node --test` for unit tests. Set MONGOD_BIN to the absolute path of a local mongod executable to include the temporary replica-set integration test.

## Local ML and Ask BTS

Run these from BTS on Windows. The first four commands are for a fresh checkout.

```powershell
uv venv --python 3.14 .venv
uv pip install -r ml/requirements.txt
npm run ml:train
npm run ml:spending
npm run ml:lab
npm run ml:start
```

In separate terminals run `npm start` in BTS and `npm run dev` in BTS-frontend with VITE_API_URL=http://localhost:3000. Sign in and open a dashboard with an account. Try “Net flow last month” or enter “team dinner” as a transfer note and click the suggestion button. You decide whether to apply the category. Sending a transfer never calls the model.

Express authenticates POST /api/insights/ask and /preview. The preview sends the note, amount and up to 100 prior external outgoing amounts to local FastAPI. It needs at least 20 prior transfers for anomaly classification. It compares the amount with the historical median and third-largest value. The model was trained on synthetic anomalies and has no real-world fraud validation. Category suggestions use a small hand-written vocabulary and abstain for weak matches.

Ask BTS supports current or previous month totals, category breakdowns, net flow and a current-month estimate. Express matches supported questions and calculates values for the signed-in user. Financial questions can run with FastAPI offline. Unsupported requests receive a scope reminder. Help and selected generic planning questions can reach local FastAPI. Help answers must be a complete retrieved passage or one of its sentences. Use Planning to search completed transactions. Ask BTS also recognizes searches such as “Show food payments over ₹500 last month”. It cannot move money. Eight BTS help passages use TF-IDF retrieval. Avoid entering sensitive details.

### Optional local language model

After setting up the virtual environment, run these commands from BTS before starting FastAPI.

```powershell
uv pip install -r ml/requirements-llm.txt
npm run ml:download
npm run ml:test
```

The download script verifies the pinned Qwen2.5-0.5B-Instruct ONNX model and tokenizer (about 793 MB) in ml/qwen. This directory is ignored by Git. Restart the service after installation. Check qwen_loaded at /health. Qwen runs locally on CPU and chooses a sentence from the retrieved passage in two different orders. If the choices disagree, the reader is busy or unavailable, or inference fails, the complete passage is returned. The dashboard lets you expand a selected answer to see its source. The model never receives ledger data or executes banking operations.

Alternatively set BTS_OLLAMA_MODEL to an installed Ollama model before starting FastAPI. This selects the local Ollama endpoint on port 11434 instead of Qwen. Only exact passage sentences are accepted. Unmatched responses fall back to the help text.

Keep port 8765 private. Only load models.joblib generated by your own training script. Retrain after changing sklearn and restart FastAPI. Each run logs to ml/tracking.db via MLflow and exports metrics.json alongside its model. The anomaly evaluation holds out 20 of 100 synthetic users. Category accuracy is a five-example smoke check. GET http://127.0.0.1:8765/health reports the run ID and in-memory process counters.

Run `npm run ml:test` after training. With FastAPI running and MONGOD_BIN configured, set TEST_ML=true and run `npm test` for integration coverage.

## Transfer review dashboard

Under **Needs review**, use **Time waiting** to see all open cases or those waiting at least 24 or 72 hours. **Longest waiting** starts with the earliest opening or reopening in the current review cycle. The default **Newest transfer** sorts by payment date. Time filters are inclusive and use the server timestamp displayed with the results. Refresh to update ages. The thresholds help prioritize work and never change a decision.

The reviewer endpoint `GET /api/reviews?status=OPEN&hours=24&order=oldest` supports `hours` values 0, 24 and 72 and `order` values newest and oldest. Each page holds up to 15 matches. Open queue totals cover all pages. Resolved queues retain their original payment date order.

Reviewer access defaults to nobody. In the backend .env, set `BTS_REVIEWER_IDS` to a comma-separated list of trusted users' MongoDB _id values from the users collection. Use user IDs, not bank account IDs. Restart Express after changes. Sign in with a listed user and open Reviews from the dashboard or visit /reviews. Removing an ID and restarting revokes access even with an existing session.

Run the local ML service. Select **Scan up to 25 transfers** to evaluate the newest unprocessed completed TRANSFER records. Repeat if the page reports more. The event worker automatically screens new transfers. Use batch scans for older transfers and outstanding work. Legacy rows without a transaction type aren't candidates. Transfer requests never start scans. The separate reviews collection uses the transfer ID as a unique key. Internal transfers are excluded. For each candidate, only prior outgoing transfers to other users count towards the minimum of 20 and maximum of 100. The local model receives amounts in paise and an empty note. Unavailable scoring leaves the affected transfer for retry.

The queue contains model alerts only. Expand a transfer to inspect the amount relative to prior transfers and review history. Clear or mark suspicious with a reason. Reopen a decided case before changing its disposition. Conflicting updates require a refresh. Decisions do not freeze accounts, reverse payments, or train models. Avoid putting personal information in notes.

**Export feedback** downloads JSONL with two feature ratios, the model version and latest decision for closed cases. No identifiers or notes are included. Suspicion is a review opinion, not a confirmed fraud label. This sample is limited to model alerts. Validate outcomes independently before using it in training. The chart reflects the serving model’s synthetic evaluation only. Compare the run ID with the model version shown on each case.

The review integration test uses an isolated MongoDB replica set. It tests authorization, a failed scan and retry, a flagged transfer, duplicate scans, concurrent decisions, feedback export and reopening. With TEST_ML=true it uses the live local model.

## Screening schedule and drift

Set `BTS_SCAN_SECONDS=60` in the backend .env to enable a batch at startup and a recurring scan after each run. Values outside 30–86400 seconds disable scheduling. Each batch processes at most 25 records, newest first. Manual scans share a three-minute MongoDB lease with the scheduler. Failed or offline scans leave outstanding records for retry. Refresh Reviews to see the last scan result. Allow sufficient capacity for the incoming transfer rate.

After each scan, the two-sample Kolmogorov–Smirnov distance compares each feature in the latest 100 scored transfers with the preceding 100 for the most recently scored model version. The dashboard shows a shift at 0.20 or higher. This is a monitoring heuristic. Investigate data changes before drawing conclusions about accuracy or retraining.

## Training and promotion

The first training run creates the baseline. Subsequent runs create candidates in ml/candidates/RUN_ID. To include feedback, independently check the underlying outcomes before preparing a local JSONL file. Raw review exports are intentionally rejected. Each row must contain medianRatio, thirdLargestRatio, verified set to true, and confirmedAnomaly set to a boolean. These fields record an operator attestation. The script cannot establish the truth of labels. Use a deduplicated file and keep feedback out of Git.

```powershell
npm run ml:train -- --feedback .\verified.jsonl
# Inspect the candidate metrics and validate on independent data first.
npm run ml:promote -- RUN_ID
# To roll back
npm run ml:promote -- baseline
```

Restart FastAPI after selecting a model. Verify the loaded version via /health. Retraining reports performance on the unchanged synthetic holdout. It does not establish real-world accuracy or automatically promote a model. Retain prior run IDs for rollback.

## Docker demo and continuous integration

Keep BTS and BTS-frontend as sibling folders. From BTS, with Docker Compose installed, use a fresh demo-only secret.

```powershell
$env:BTS_DEMO_SECRET = node -p "require('node:crypto').randomBytes(32).toString('hex')"
docker compose up --build -d
```

Open http://localhost:8080. The stack uses a dedicated MongoDB replica set volume with demo deposits enabled. Only the web port is published on loopback. The ML image trains a fresh synthetic baseline and uses retrieval-only help. Local weights, feedback and credentials aren't copied. Set BTS_DEMO_REVIEWERS to demo user IDs and recreate the API service for reviewer access. Run `docker compose down` to stop the stack while keeping its data. Never use this demo configuration to serve real accounts.

Each repository has a GitHub Actions verification workflow for pushes and pull requests. Manual dispatch also packages images as short-lived workflow artifacts. No automatic production deployment is configured.

## Financial planning

Open Planning from the dashboard or visit /plans. The monthly INR budget counts completed outgoing transfers to other users in the current Indian calendar month. Remaining daily allowance includes today. Goals use one account balance per named target. Neither feature moves money. The authenticated /api/plans endpoint uses paise for targets and amounts. PUT a null target to remove a goal or budget.

The recurring payment check looks for one transfer per month to the same recipient for exactly the same amount for three consecutive months ending this month or last month. Transfer days may differ by up to four days. These are possible patterns, not scheduled instructions.

Transaction search covers six calendar months, including the current month, with 20 matches per page. Combine category, note, reference, direction, this month or last month with over, under or exactly. For example, try “sent rent over 10000 last month”. The search uses rules and runs without the ML service. Account statements use posted ledger entries including funding and internal transfers. PDF downloads show opening and closing balances and running totals in INR. The current month is partial.

## Spending experiments

Run `npm run ml:spending` to build the spending and activity artifacts, then restart FastAPI. The local /spending service receives the last five completed monthly outgoing totals in paise. Plans also supplies the five incoming totals when both directions have activity every month. No transaction text or account IDs are sent. The two-hidden-layer neural network is selected only if it beats the four-month average on a separate validation group. The original spending test group is held out by customer and time. K-means summarizes spending windows using normalized trends and variation. If the model is unavailable, the four-month average still works with four active completed months.

### Cash flow outlook

In **Plans**, select a completed month to compare incoming and outgoing transfers. Pick a category and move the slider to see how reducing its total would have changed net flow. The simulation does not write a budget or transfer. Funding, internal transfers and the current partial month are excluded from model inputs. Full-month forecasts stay anchored to the previous five months, with a warning if incoming or outgoing activity has already exceeded the forecast.

Outgoing ranges require five active months. Incoming and net flow also require incoming activity in each of those months. Incoming uses a five-month mean. Net flow subtracts predicted outflow from expected inflow. Each prediction range uses its own 90% split conformal cutoff on absolute errors scaled by historical volume. Calibration and evaluation each use 600 separate synthetic customers. Incoming and outgoing series are simulated independently. Coverage shown in Plans is measured on the held-out simulations and does not guarantee performance on real customer data.

### Activity lab

Open **Transfer reviews → Activity lab** as a reviewer. Enter five fictional monthly outgoing transfer counts from 0 through 100 with at least one active month. The K-means model groups similar activity profiles. Logistic regression estimates whether the following month has zero outgoing transfers. This is a simulated inactivity proxy for churn. BTS has no confirmed departure labels and does not score real customers for attrition.

The comparison shows held-out group averages and predicted versus observed inactivity. ROC AUC measures ranking and the Brier score measures probability error. The baseline assigns everyone the training population’s inactivity rate. The simulator uses only the five entered counts and never retrieves ledger activity.

Planning offers a suggested budget based on the forecast, never less than the amount already sent. Select it to fill the form, edit the amount and save explicitly. No funds are moved. No recommendation appears without adequate history.

For the interactive analysis, run `uv pip install -r ml/requirements-notebook.txt`. Open `ml/spending.ipynb` in a notebook editor with the BTS .venv kernel. Run from the ml directory. The notebook recreates the synthetic comparison, plots the four clusters, and lets you change five hypothetical monthly totals.

## Statement reader

Open Planning and choose a single English INR statement in PDF, PNG or JPEG format. Limit 10 MB and ten PDF pages. PDF.js extracts text first and Tesseract reads images or pages with little embedded text. Vite serves the English OCR resources locally. The statement reader does not upload or save files. It recognizes BTS-style totals and some individually labelled amounts with two decimal places. Verify all amounts manually, especially for other formats. Clear analysis removes the displayed extraction. Merchant suggestions use a short list of names and aliases in transfer notes and statement text. They do not verify the recipient or import transactions.

## Runtime operations

Use a MongoDB replica set. Express starts one transaction change stream per API process. The authenticated GET /api/transactions/events stream sends refresh signals to dashboard subscribers for affected accounts. Each stream reconnects after 90 seconds to recheck permissions. The dashboard reloads data on reconnect and falls back to periodic refresh if streaming fails. Keep proxy buffering off for this endpoint. GET /api/accounts returns a balances map in rupees from a grouped ledger query.

Optional `REDIS_URL` enables a 45-second analytics cache. Compose supplies a private Redis instance. Summary keys incorporate the user, IST month and account posting versions. Committed payments change those versions. The cache is never used to authorize spending. If Redis is unavailable, analytics falls back to MongoDB. Treat the cache as sensitive financial data and use a dedicated instance.

When EMAIL_ENABLED=true, transfer receipt jobs are stored in MongoDB in the payment transaction. Workers claim a ten-minute lease, retry with exponential delays and leave failed jobs in the transfermails collection after five delivery attempts. Investigate failed jobs before retrying. SMTP delivery is at least once in the event of a crash after delivery but before acknowledgement. Login and verification codes remain synchronous.

Pino writes structured JSON to stdout. LOG_LEVEL defaults to info. Each response includes X-Request-Id. Request logs use route templates, status and duration. Rate limits apply per client IP and per API process. The API allows 300 requests per minute, authentication 40 per 15 minutes, OTP confirmation 8 per 10 minutes, insights 30 per minute and statement downloads 12 per minute. HTTP 429 responses include Retry-After. Set BTS_TRUST_PROXY=1 only behind exactly one trusted reverse proxy that replaces X-Forwarded-For and prevents direct access. Compose configures this for its nginx proxy.

### Local testing

Set MONGOD_BIN to the absolute path of a local mongod executable. Run `npm run test:load` to exercise 120 authenticated requests with eight simulated clients on an isolated replica set. The script uses temporary data and mocked mail delivery. It reports local latency percentiles and throughput. Set TEST_REDIS_URL to a disposable Redis instance to include cache tests in `npm test`. Optional TEST_ML=true exercises the local ML server. The GitHub workflow starts Redis 7 for integration testing.

## Manage banking

Open **Manage** on the dashboard. Deploy the API and frontend together. Existing tokens issued without a session ID require a new sign-in.

- **Security** shows the latest 100 successful sign-ins retained for up to 30 days. A session lasts three days and can be revoked individually. Changing the password or authenticator setting invalidates every session.
- Set a stable, independent random `BTS_TOTP_KEY` before enrolling anyone. All API instances must use the same value. Without it, encryption uses a key derived from `JWT_SECRET`. Changing the effective key without migrating secrets prevents existing authenticator codes from working. Save the eight single-use recovery codes when they appear. Only the newest password challenge is valid, for five minutes.
- Email verification and password reset delivery require `EMAIL_ENABLED=true` and a configured mail service. Reset codes expire after ten minutes and can be used once. A password reset leaves authenticator protection enabled.
- **Accounts** lets owners freeze an account and reverse only their own freeze. Frozen accounts cannot send or receive transfers.
- **Payments** saves beneficiaries for instant or scheduled transfers. The API checks up to 25 due schedules every 30 seconds while running. Times use India Standard Time. A late recurring payment posts once and skips other missed dates. Monthly dates clamp to the last available day and return to the original day when possible. A frozen account or insufficient balance pauses the schedule. Cancel and recreate it after resolving the issue.
- **Disputes** accepts completed transfers from the owner's history. Reviewers configured in `BTS_REVIEWER_IDS` see up to 100 open disputes and the 100 most recent banking audit events. Reviewers cannot close their own disputes. Closing a case records a response without moving funds.

## Amount anomaly scores and live reviews

The transfer preview reports a score from 0 to 100 after 20 prior outgoing transfers. The API returns the underlying logistic regression output from 0 to 1. A value above 0.5 opens a case during screening. The model learns synthetic anomaly labels. These values cannot quantify the probability of actual fraud.

New training runs also save `signals.joblib` alongside the versioned classifier. This contains the training feature means and an Isolation Forest fitted only on training examples labeled normal, with a 1% contamination setting. Both models are evaluated on the same held-out synthetic users. Only logistic regression opens cases. Reviewers can compare both models in **Transfer reviews**. Each scored case keeps its original model version and signals. Older cases remain readable without the new fields.

Expand a case to inspect its linear SHAP contributions. For each feature, multiply the logistic coefficient by the difference between the input ratio and its training mean. Adding both contributions to the baseline gives the model log odds. Applying the sigmoid gives the anomaly score before rounding. The two ratios share an amount, so these interventional contributions explain model arithmetic without establishing causes.

To inspect a candidate locally without changing the selected model, run `npm run ml:train -- --candidate`, set `$env:BTS_ML_CANDIDATE` to the printed run ID in a separate PowerShell session, and run `npm run ml:start` there. This override takes precedence over the selection file. Use a fresh terminal for normal startup. Use the verified feedback and promotion workflow above for approved changes. Baseline artifacts from earlier versions support the score alone.

While **Transfer reviews** is open, reviewers receive a refresh signal when the event worker or a batch scan opens a case. Reviewers can reload without automatically discarding draft decisions. Processing time depends on queue depth and model availability.

### Live payments

Open **Transfer reviews → Live payments** as a configured reviewer. The panel polls every five seconds while visible. Select a bar to inspect a five-minute interval. The current minute and previous 59 minutes use payment posting time. Queue counts, failures and recent completions span all dates. The chart includes only new payments committed after this feature was installed.

Each settlement writes one MongoDB event keyed by payment ID in the same transaction as the ledger. The API starts a worker automatically. Set `REDIS_URL` for Redis Streams with consumer group `analytics-v1`. The stream holds only IDs, revisions and delivery tickets and trims at roughly 10,000 messages. The worker uses MongoDB directly when Redis is absent or unavailable. MongoDB retains the events and can recover abandoned publications after 30 seconds and interrupted processing after 60 seconds.

The worker verifies both ledger entries, accounts, amount and posting time. Mismatches require investigation and stay out of totals. Transfer value excludes funding and includes internal transfers. Model flags include cases later cleared by reviewers. Scoring runs after settlement and can lag behind verified totals. Processing errors retry after 5, 10, 20 and 40 seconds before the event enters the failed list.

After resolving the cause, select **Replay** on a failed or recently completed event. The panel lists failures in pages of 25 and 10 latest completions. The reviewer endpoints are `GET /api/reviews/stream` with optional `page` and `failure` filters and `POST /api/reviews/stream/:id/replay` with a numeric `revision`. Replay records the reviewer in the audit log, rejects stale revisions with HTTP 409 and reuses the payment ID and any existing review. Replay cannot post funds or send receipts.

Once the model recovers, **Retry scoring on this page** queues visible scoring outages. The endpoint `POST /api/reviews/stream/recover` accepts an `items` array of 1–25 unique `{id, revision}` pairs. A changed event or a different failure reason cancels the entire batch with HTTP 409. Successful batches write one audit entry per event. Refresh after a conflict because live pages may shift.

The dashboard shows original flags and scored totals by model version. Events scored before version tracking appear as unknown until replayed. Comparisons pause for mixed or unknown versions. **Download aggregate JSON** saves the displayed snapshot with minute totals in paise, model counts, coverage and queue statistics. Individual payments, event IDs and reviewer information are excluded.

**Screening coverage** separates ledger-verified transfers into scored, limited history, excluded and unresolved. A blank rate means no scores are available. The flag rate divides original model flags (including later clearances) by scored transfers. The dashboard compares the latest 15 minute buckets, including the current minute, with the preceding 45. It pauses comparisons with unresolved scores or fewer than 30 scores in either period.

A higher or lower rate appears only when the two 95% Wilson intervals do not overlap. Treat this as a monitoring heuristic. Repeated checks, correlated payments, traffic changes and mixed model versions limit interpretation. The result does not measure fraud prevalence or accuracy and never changes a review decision.

### Financial copilot

Ask BTS displays a recap of the last completed IST month when external transfers exist. It is generated when the dashboard loads. Ask “Summary this month” for a partial month, “How much did I spend on food last month?” for a single category, or “Spending trend” for a six-month chart. Select a category in the breakdown to see its trend. Comparisons use the last two complete calendar months. Missing activity counts as zero in ledger totals. “Show payments between ₹500 and ₹2,000” searches six months and includes both boundaries.

“Budget tips” uses the saved monthly budget, remaining days including today, and largest external spending category. “Savings goals” uses each goal account’s current balance and the median of its net transfers in the previous three completed months. Internal transfers affect individual goals. Funding counts in the balance but is excluded from the estimated pace. The estimate rounds up to whole months and assumes unchanged monthly growth. Missing activity in any reference month or nonpositive median growth suppresses the estimate.

Run `node --test test/copilot.test.js` for deterministic routing, abstention, amount, range and projection checks. The isolated posting suite also checks ownership, offline totals and rejection of unsupported help text.

## Screening data and retraining

**Transfer reviews → Screening report** is restricted to configured reviewers. Each manual or scheduled screening run rebuilds a rolling 30-day reporting snapshot from completed transfers and review records. Set `BTS_SCAN_SECONDS` as described above for automatic refresh. A decision appears in the report after the next scan. The report includes today in IST and groups activity by transfer date, not review date. The model filter selects only scored transfers for that version.

The warehouse is a materialized aggregate in MongoDB's screening state. Each refresh replaces the snapshot in one write under the scan lease. No new warehouse server is required. This is a bounded full refresh for local workloads. Reporting failures preserve the prior snapshot and display a warning. Counts reconcile extracted records against accepted rows and rejected amounts, inconsistent reviews and invalid feature rows. The snapshot omits account IDs, notes and reviewer identities.

The review collection doubles as a point-in-time feature store. Its transfer key prevents duplicate feature rows. Schema `amount-ratios-v1` records the previous sample size, ratio to the median and ratio to the third-largest transfer. Earlier unversioned rows use the same definitions. Drift checks and feedback exports skip invalid feature records. A change to a decision preserves the original feature values. Alert rate uses all scored transfers as the denominator. Disagreement uses only records scored by both models. These operational metrics cannot measure real fraud accuracy.

### Retraining watcher

First train a baseline and provide an independently verified, deduplicated JSONL dataset as described in Training and promotion. Replace the entire file atomically when updating it. The watcher trains on the current file plus synthetic examples each time and does not combine files from previous runs.

```powershell
# Check once
npm run ml:retrain -- .\verified.jsonl
# Or check at startup and every five minutes until Ctrl+C
npm run ml:retrain -- .\verified.jsonl --watch 300
```

The local SQLite registry in `ml/retraining.db` stores a hash of the sorted feature and label pairs, the run ID and the gate result. Identical or reordered batches are skipped. Invalid inputs and failed builds can be retried. A changed dataset creates a candidate in `ml/candidates`. The watcher never selects a serving model.

Promotion checks precision, recall and F1 ranges, equal holdout sample counts and F1 at least as high as the original baseline. Equal counts alone cannot confirm identical holdout data. Review the training data, precision and recall tradeoff, independent outcomes and MLflow metrics before explicitly selecting a candidate with `npm run ml:promote -- RUN_ID`. Restart FastAPI without a candidate override. Use `npm run ml:promote -- baseline` for rollback.

## Search, follow-ups and model usage

Try **Find payments like dining** in Ask BTS. MongoDB stores versioned sparse word and concept vectors with new transfers. Express computes cosine similarity locally over up to 1,000 of the signed-in user's latest completed outgoing external transfers from six IST calendar months. Old rows are vectorized on read. The five best overlapping results include a date and shortened reference. This uses a small curated vocabulary, so related payments can be missed or loosely matched. The index is a bounded scan and requires no external vector service. Use the regular transaction search for exact amount and date filters.

Ask **Food last month**, then **And this month?** or **What about rent?**. Follow-ups work within the page by default. **Remember topic** saves the next supported monthly or trend topic to your profile across visits. Turning it off deletes that field. The memory stores a normalized topic only. Questions, answers, transaction notes, search matches and balances are excluded. A relative period such as last month is resolved again whenever you ask.

Express computes supported financial queries directly. For generic planning phrases such as **How are my expenses changing?**, a local TF-IDF classifier can propose a trend, budget or goals lookup. Weak or mixed matches abstain. Express accepts only those three read-only tool names, supplies authenticated scope and calculates results independently of generated text. The help reader selects from retrieved BTS passages. Prompt screening supplements these restrictions. Never enter secrets into questions.

**Transfer reviews → Ask BTS · model usage** reports aggregate FastAPI /ask activity since process start. Latency is the 95th percentile over the latest 200 requests, including retrieval and tool routing. Qwen counts both order checks, each with one output label. Ollama contributes reported usage when available. Direct ledger queries and local payment similarity search bypass this endpoint. No prompt logs or per-user metrics are collected by these counters.

## Background screening and inference performance

In **Transfer reviews**, select **Process backlog** to queue outstanding completed transfers. The reviewer-only POST /api/reviews/queue returns HTTP 202. Repeating the request while active returns the existing job. GET /api/reviews/queue reports progress. Refresh the review list after completion to see updated counts. The existing 25-transfer scan remains available when no background job is active.

The API worker polls MongoDB even when scheduled scans are disabled. It uses the screening lease, processes up to 25 transfers per batch and rebuilds the reporting snapshot at the end. The queue stores progress alongside the scan state. A replacement worker can claim unfinished work after the three-minute lease expires. Review IDs prevent duplicate cases. Progress counts can understate work if a process stops after inserting a review but before saving its checkpoint. Failed batches retry after 10, 20, 40 and 80 seconds. After five consecutive failures the job stops. Check service availability before queuing it again.

The reviewer dashboard displays model availability, drift and reporting warnings, the active version's synthetic evaluation alongside the original baseline when different, score-cache hits and preview latency. Operational alerts are displayed in the application. No external notification service is required.

Each FastAPI process keeps up to 2,048 recent risk results keyed by model version and two numeric amount ratios. Category suggestions are computed separately. No note text, raw amounts or user identifiers enter the cache key. Restarting the service clears both the cache and latency samples. The dashboard reports server-side p95 over up to 200 previews.

Run `npm run ml:benchmark` with a single local FastAPI worker listening on port 8765. The benchmark times two passes of 40 synthetic requests over loopback HTTP. It compares predictions, checks the normal and anomalous examples and requires every repeated request to hit the score cache. Use an idle, newly started service for first-pass comparisons. The benchmark changes service counters and warms the cache.

Backend CI runs the benchmark in its isolated ML container before API integration tests and saves model-benchmark.json for 14 days. The gates require synthetic precision of at least 0.80, recall of at least 0.65, F1 of at least 0.75 and p95 below the two-second API timeout on both passes. When baseline metrics exist the test also requires equal holdout sizes and no F1 regression. These are synthetic regression checks and do not establish production accuracy or load capacity.

## Investigation lab

Open **Transfer reviews → Investigation lab** as a reviewer. Choose ordinary activity, circular transfers, rapid outgoing payments, or multiple senders to one account. Use the same scenario and seed to reproduce an example. The lab generates 16 transfers among ten synthetic accounts. It accepts only a scenario and a seed from 0 through 99,999. The reviewer endpoint does not send account data to the simulator or write transactions and reviews.

Run `npm run ml:lab` to rebuild `ml/lab.joblib` and restart FastAPI to load it. The ML image trains this separate artifact during its build. The lab uses no model promotion paths. Live screening and network analysis keep their existing models.

- The graph neural network combines each account’s activity with average incoming and outgoing neighbor features. A shared learned projection and mean pooling produce a scenario score.
- The recurrent network learns from ordered amount changes, time gaps and repeated account relationships. Backpropagation through time updates the recurrent weights.
- The autoencoder scores reconstruction error on graph and sequence summaries. Isolation Forest scores isolation on the same summaries. Both train on ordinary scenarios only.

Training, validation and evaluation use disjoint seed ranges starting at 100,000, 200,000 and 300,000 with 1,200, 300 and 600 sequences respectively. Half of each set is ordinary. Each cutoff uses the 95th percentile of scores on ordinary validation sequences. The shared generator makes evaluation a test of simulated pattern recognition. Performance on actual fraud is unknown.

Select a model to highlight the transfer whose removal produced the largest absolute change in its score. Removing a transfer changes the sequence length, timing gaps and graph structure. The change measures sensitivity only. Compare held-out precision, recall, F1 and false alerts across models. Raw scores use different scales. **Download report** saves the scenario, metrics, sensitivity results and generated transfers as Markdown.

## Transfer network

Open **Transfer reviews → Explore network** with a reviewer account. Choose the last 7 or 30 rolling days, filter the account list by community, or search by an account alias or the final eight characters of a transfer reference. Select a node to focus on a different account. The diagram shows up to seven of its most frequent peers. The transfer list includes the other peers as well. Select a return path to inspect the underlying transfers in time order. Refresh to rebuild the snapshot.

The reviewer-only GET /api/reviews/network samples up to 1,000 recent completed transfers before excluding non-INR accounts and transfers within one owner. Account aliases are derived from the server signing secret and change on key rotation. References are shortened and can overlap. The response omits account IDs, owner identity and notes. Aliases and transfer amounts remain sensitive.

- Communities are estimated by local modularity optimization using undirected transfer counts. Community numbers are specific to one snapshot. The diagram preserves transfer direction.
- Return paths require two or three strictly ordered transfers within 24 hours, with the smallest amount at least 90% of the largest. The search retains one matching first leg per closing pair for three-hop paths and stops at 50 examples or 200,000 checks. Paths may overlap. These examples cannot establish that the same funds circulated.
- Alert counts use open and suspicious review records. Peer counts include directly connected accounts with alerts. Associations do not establish wrongdoing.
- At 20 or more accounts, local FastAPI fits an Isolation Forest using peer, transfer, sender, recipient, two-way peer and loop counts plus the rounded mean and maximum neighbor degree. The model receives no identifiers or amounts. Higher scores indicate less typical patterns within that sample. Scores are uncalibrated and cannot be compared as fraud probabilities. The graph and path search still work offline.

Network analysis is read-only. It never opens a case, blocks a transfer, or changes a review decision.
