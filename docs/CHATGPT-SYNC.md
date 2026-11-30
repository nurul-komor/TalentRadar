# Private ChatGPT job sync

A **separate, private** job-sync path for a single candidate (you), driven by an external
scheduler such as **ChatGPT's scheduled tasks**. It does **not** touch the existing
discovery feed (RemoteOK / WWR / Himalayas / BD companies / Teletalk + daily `cron/discovery`),
which keeps running unchanged.

## Flow

```
ChatGPT (scheduled, e.g. 9:00 AM Asia/Dhaka)
  └─ finds jobs on the internet  ── HTTPS + JWT ──▶  POST /pipeline/ingest
                                                        │
      Tech Job Hunter AI:  ingest (private store) → filter → score (§5) → prepare
                                                        │
                                   Approval dashboard  ◀─┘  +  Application tracker
```

- **Ingest** — each pushed job is saved as a **private `userJob`** (the same store behind
  `/add-job`), de-duplicated against what you already have (by normalized URL, else
  company + title).
- **Filter** — hard-eligibility (work authorization, geo-exclusion, expired, unpaid),
  relevance (software roles), and scam/low-quality checks. Filtered jobs are kept but
  classified `reject` and never prepared.
- **Score** — the §5 model (technical 30 / experience 20 / location+eligibility 20 /
  salary 15 / responsibilities 10 / company credibility 5), with `classification`
  (`high` ≥85 / `good` ≥70 / `reject`), `eligible`, `disqualifiers`, and a human-readable
  `scoreExplanation` stored on the job.
- **Prepare** — for up to `dailyTarget` (default **10**) qualified jobs (`high`/`good`),
  create an application and auto-generate a **tailored CV only** (no cover letter — the
  automated pipeline runs CV-only; the manual dashboard flow still produces all documents).
  Stops/defers when the daily AI budget is hit.
- **Never submits.** Prepared jobs land in the approval dashboard + tracker for your
  explicit decision.

## Endpoints

All require a logged-in **JWT** (your own account) — `Authorization: Bearer <token>`.

### `POST /pipeline/ingest`
Ingest externally-found jobs, then filter → score → prepare.

```jsonc
{
  "jobs": [
    {
      "title": "Senior Laravel Developer",     // required
      "company": "Acme",                        // required
      "description": "Full job description…",   // optional but recommended
      "url": "https://example.com/jobs/123",    // optional
      "location": "Remote",                     // optional
      "salaryMin": 100000,                       // optional (USD)
      "salaryMax": 140000,                       // optional (USD)
      "source": "linkedin",                     // optional: where ChatGPT found it
      "postedAt": "2026-11-28"                   // optional ISO date
    }
  ],
  "dailyTarget": 10,          // optional, default 10, max 50
  "generateMaterials": true   // optional, default true
}
```

Up to **50 jobs** per call.

### `POST /pipeline/run`
Re-run filter → score → prepare over jobs already in your private store (no new ingest).
Body (all optional): `{ "dailyTarget": 10, "generateMaterials": true }`.

### Response (both)

```jsonc
{
  "ingested": 8, "duplicatesSkipped": 2,
  "scored": 8, "scoreDeferred": 0,
  "qualifiedFound": 5, "filteredOut": 3,
  "prepared": [
    { "jobId": "userJob:…", "company": "Acme", "title": "…",
      "score": 88, "classification": "high", "status": "generated", "reason": null }
  ],
  "preparedCount": 5, "deferredCount": 0,
  "errors": []
}
```

`status` ∈ `generated | deferred | exists | error`.

## Authentication for the scheduler

Scheduling a prompt does **not** grant ChatGPT access to your site — you must give it a
credential. Two options:

1. **Developer token (recommended):** open the dashboard → **Developer** page → create a
   token. It's long-lived (no weekly refresh) and scoped to the pipeline endpoints only
   (it can't change your account or mint more tokens). Paste it into the curl's
   `Authorization: Bearer trk_…`. Revoke it anytime from the same page.
2. **Login JWT (fallback):** `POST /auth/login` returns a 7-day token you can use the same
   way — but you'll re-issue it weekly.

### Example

```bash
TOKEN=$(curl -s -X POST "$API/auth/login" \
  -H 'content-type: application/json' \
  -d '{"email":"you@example.com","password":"…"}' | jq -r .token)

curl -X POST "$API/pipeline/ingest" \
  -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{ "jobs": [ { "title":"Laravel Developer","company":"Acme","description":"…","url":"https://…" } ] }'
```

### ChatGPT scheduled task (sketch)

> Every day at 9:00 AM Asia/Dhaka: search LinkedIn, RemoteOK, We Work Remotely, Wellfound,
> Himalayas, and Greenhouse/Lever career pages for Full Stack / Laravel / PHP / React /
> Next.js / Node roles that are remote-friendly for Bangladesh or Bangladesh-based. For each,
> collect title, company, url, description, location, salary. POST them to
> `https://<your-api>/pipeline/ingest` with my Bearer token. Then report back the
> `prepared` list so I can review and approve in the dashboard.

The **approval → submission** steps remain human-gated inside the app and are never
performed by the scheduler.

## Known limitations

- **ChatGPT must do the web crawling** (respecting each site's ToS / robots.txt / anti-bot
  controls). The server trusts the pushed data; it de-duplicates and scores but does not
  itself fetch LinkedIn/Wellfound.
- Use a **Developer token** (dashboard → Developer) for the agent — long-lived and
  pipeline-scoped — instead of the 7-day login JWT.
- Scoring extraction and materials generation are budget-capped; past the daily cap, extra
  jobs are ingested/scored-deferred and materials deferred (the application is still created).
