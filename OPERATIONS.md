# BTS operations and portfolio guide

BTS posts double-entry payments, verifies the committed ledger asynchronously and routes unusual amounts to human reviewers. The reviewer can inspect a model explanation, examine connected accounts and replay failed analytics without reposting a transfer.

```mermaid
flowchart LR
  UI[React client] --> API[Express API]
  API -->|one transaction| DB[(MongoDB ledger and event outbox)]
  DB --> Worker[Payment worker]
  Worker <-->|delivery tickets| Redis[(Redis Streams)]
  Worker -->|verify entries| DB
  Worker -->|prior amounts| ML[FastAPI inference]
  ML --> Serving[Serving risk model]
  ML -. sampled comparisons .-> Shadow[Shadow model]
  Worker --> Review[(Review queue)]
  Review --> API
  API -->|counts only| Graph[Graph isolation model]
  API -->|help queries| RAG[Passage retrieval]
  API --> Metrics[Prometheus]
  Metrics --> Grafana
  API --> Jaeger
  ML --> Jaeger
  Verified[Independently verified examples] --> Train[MLflow training]
  Train --> Gate[Quality checks and manual promotion]
  Gate --> Serving
```

## Local walkthrough

Use Node 22, Python 3.14 with the project virtual environment, local model artifacts, a MongoDB 7 executable and the neighboring BTS-frontend checkout. Run npm ci in both repositories. Install ml/requirements.txt into .venv and follow the training instructions in Readme.md for a fresh installation. Set MONGOD_BIN to the full path of mongod. The demo uses the sibling frontend's Vite build and a dedicated temporary directory.

```powershell
npm run demo
```

Open [the local demo](http://127.0.0.1:8080/login) with the temporary login printed by the command. Keep the console open. Ctrl+C or a one-hour timeout ends the session. The demo uses a fresh single-node replica set, synthetic accounts, local ML and MongoDB delivery. Email is disabled. Do not enter real details.

1. Inspect the 25 synthetic transfers and separate funding on the dashboard.
2. In **Transfer reviews**, open the unusual payment. Inspect the amount ratios and, when available, the linear SHAP contributions in log odds.
3. In **Explore network**, inspect the 26 accounts. Isolation Forest now has two additional graph features, the rounded mean and maximum degree of neighboring nodes. Only aggregate counts reach ML.
4. In **Live payments**, compare verified totals and scoring coverage. Replay a completed event and confirm the total is unchanged.
5. In **Scoring performance**, compare paired decisions when a shadow model is enabled.

## Model experiments and lineage

Run `npm run ml:train -- --candidate` to produce a distinct synthetic run. Set BTS_SHADOW_MODEL to a trusted candidate run ID or to baseline when a different version is serving. Set BTS_SHADOW_PERCENT to an integer from 0 to 100 before starting FastAPI. The default is 10. Unset BTS_SHADOW_MODEL to disable the experiment. The candidate must differ from the serving run ID.

Random assignment is per eligible preview. Control previews use the serving model alone. Sampled previews also run the other classifier synchronously on the same two ratios. The shadow output cannot open cases. Prediction errors increment the error count. The additional call can increase latency. Counters reset with each worker and include repeated previews. This experiment measures disagreement, not user outcomes or fraud accuracy.

New MLflow runs log a feature contract, input fingerprint, source hashes, library version and artifact hashes in lineage.json. Serving and shadow loading check artifact hashes when this file exists. Existing artifacts without manifests remain readable. Checksums detect accidental changes. Load joblib files only from trusted training runs. The input contract is in [feedback.schema.json](ops/feedback.schema.json). Ingestion additionally checks the ordering of ratios and independent verification. Reviewer feedback alone cannot be used as verified labels.

For optional Airflow 3 scheduling, install [bts_quality.py](ops/dags/bts_quality.py) in a separate Airflow deployment. Mount the same project and writable ML registry on each worker, set BTS_ROOT, BTS_PYTHON and BTS_VERIFIED_JSONL to absolute paths and use a dedicated verified dataset. The daily 02:00 UTC DAG runs grounding checks and ML tests before the existing deduplicating retrainer. Do not run the watcher concurrently. Promotion remains manual.

## Verification and measurements

```powershell
npm run test:e2e
.venv\Scripts\python.exe scripts/check_traces.py
npm run ml:evaluate
npm run ml:test
npm test
```

Chrome is required for the browser tests. Port 9464 must be free. The trace test runs the browser suite against a temporary local OTLP receiver, checks the span hierarchy and closes the collector. The browser verifies login, deposit, two ledger entries, reviewer replay, Prometheus output and snapshot recovery.

A local loopback benchmark with candidate 6d11301a12504fdab785b2b2c661cfae and 100% baseline shadow sampling measured 40 requests in each pass. First-pass median and p95 were 4.86 and 5.47 ms. Repeated median and p95 were 1.13 and 1.52 ms with 40 cache hits. Repeat with `npm run ml:benchmark` on a fresh worker at port 8765. The separately trained synthetic candidate scored 86.7% precision, 70.9% recall and 0.78 F1 on 6,900 simulated examples. These numbers do not establish production performance.

The frozen retrieval test checks eight help topics and two abstention cases. It verifies the expected passage and checks that returned help text occurs in the source. Passing these examples does not guarantee general answer quality.

## Monitoring

Set distinct BTS_DEMO_SECRET and BTS_GRAFANA_PASSWORD values in the shell. Stop any local walkthrough occupying port 8080 before using Compose.

```sh
docker compose -f compose.yaml -f compose.ops.yaml up --build
```

Open [Grafana](http://127.0.0.1:3001) as admin with the configured password, [Prometheus](http://127.0.0.1:9090) and [Jaeger](http://127.0.0.1:16686). The dashboard shows API rate, inference p95, errors and unfinished events. Prometheus rules cover scrape failure, failed payment events and repeated inference errors. External paging requires a separately configured Alertmanager. The API metrics listener is opt-in via BTS_METRICS_HOST on 9464. Keep it private. Set OTEL_EXPORTER_OTLP_ENDPOINT to the collector base URL on both services. Trace names contain operation names only. The demo stores traces temporarily.

## Restore drill

Use only small isolated demo databases with supported ledger rows. Set BTS_SNAPSHOT_URI to a replica-set URI with an explicit database name. Use a protected directory outside the project on an encrypted volume. The compressed archive contains sensitive records including auth data and is not encrypted by the tool.

```sh
node scripts/snapshot.js backup /protected/demo.bts.gz
node scripts/snapshot.js drill /protected/demo.bts.gz SHA256_FROM_BACKUP
```

The backup uses a MongoDB snapshot session, refuses to overwrite an archive and caps raw document data at 32 MiB. Save the digest separately. Set BTS_SNAPSHOT_URI to an isolated recovery host before a standalone drill. The drill writes to a fresh randomly named database, verifies document counts and checks paired ledger entries for all completed payments. It leaves the drill database for inspection. It does not restore indexes, collection options, users, infrastructure settings or ML artifacts. Keep drills inaccessible to application traffic. For production use managed encrypted point-in-time backups, separate access controls and tested recovery objectives.

## Kubernetes deployment boundary

[The manifests](ops/kubernetes.yaml) define internal API, ML and web Services, Deployments and an Nginx ConfigMap. Build bts-api:local and bts-ml:local using the respective Dockerfile targets and bts-web:local from the frontend. Load these into a development cluster. Use a dedicated namespace with an existing bts-api-config Secret containing MONGO_URI for an isolated replica set, JWT_SECRET, FRONTEND_URL and any required reviewer, mail and Redis configuration. Avoid connecting an experimental deployment to customer data. Demo funding stays disabled unless explicitly configured.

```sh
kubectl -n bts-demo apply --dry-run=server -f ops/kubernetes.yaml
kubectl -n bts-demo apply -f ops/kubernetes.yaml
kubectl -n bts-demo port-forward service/bts-web 8080:80
```

The manifests have no public ingress. Validate cluster policies, private network access, TLS, secrets, image provenance, data recovery, scaling and load before public rollout. The live review feed is process-local. Multiple API replicas also require shared rate limiting and coordinated notification delivery. Production certification and independent security review are outside the local checks.
