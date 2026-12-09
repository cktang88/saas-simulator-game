# SaaS Founder Simulator (2026)

A high-fidelity simulator for practicing the actual work of a solo SaaS founder in 2026, indie or venture-backed, for B2C, B2B SMB or enterprise. You use working clones of the tools real founders use (a bank and corporate cards, Stripe, a CRM and prospect database, a cold-email sequencer, Meta Ads Manager, lifecycle email, an AI-coding workflow, a help desk with an AI agent, Zapier-style automations, an AI assistant, a cap table, payroll, a legal and compliance hub). You feed them real inputs: your real LinkedIn profile and pitch deck, real prospects you found online, your real website. AI customers, prospects, candidates and investors played by LLMs via OpenRouter judge what you do.

## Run it

```sh
OPENROUTER_API_KEY=sk-or-... npm start   # http://localhost:3000
npm test
```

No dependencies, Node 20+. Locally the server binds to 127.0.0.1; your key can be in `.env`, or pasted in **Settings** (stored only in your browser, sent only to your own server). To protect that key from DNS-rebinding pages, the local server only answers `localhost`, IP addresses and this machine's own hostname (`<name>`, `<name>.local`); if you share it on your LAN under another name (`HOST=0.0.0.0`), add it to `ALLOWED_HOSTS` (comma list; `.example.lan` allows subdomains).

The previous, simpler game is still at `classic/`.

### AI connection (Settings → AI connection, also on the setup screen)

Every live option gets the same models, the same Exa web search and the same judges. They differ only in who pays and where requests go:

| Option | Who pays | How it works |
|---|---|---|
| **Hosted AI** (default on the public site) | the operator, with a daily allowance per player | `server.js` deployed on Fly (`fly.toml`) as a public proxy with the operator's key |
| **Your own OpenRouter key** | you | straight from your browser to `openrouter.ai`; the key never goes to the hosted proxy |
| **Your own server** | you | `npm start` (picked automatically when the page comes from your server), or the public page pointed at your server URL (start it with `ALLOWED_ORIGINS=<page origin>`) |
| **Offline** (not recommended) | nobody | deterministic heuristic judges, no web research |

**Web search** everywhere is OpenRouter's web plugin on Exa (`LLM.web` in `public/core/params.js`): `deep` mode for niche research and the competitor landscape, `fast` for reading one known page. **Reading a specific page** (your landing page, a prospect's or competitor's site) uses the real page text: fetched by the server (hosted or your own), or through [Jina Reader](https://jina.ai/reader/) (`r.jina.ai`, free; only the URL is sent) with your own key and no server, with Exa as the fallback.

### Model

Chat calls use the default model in `LLM.defaultModels` (`public/core/params.js`), Anthropic's Haiku, via OpenRouter; the typed-decision model is separate. To try Meta's Muse Ember instead, put its OpenRouter model ID first in Settings → Chat models (own key or own server; the hosted proxy only allows its configured models), or in `LLM.defaultModels`. For any model under OpenRouter's `meta/` prefix the code automatically sends reasoning effort `minimal` instead of reasoning off (Muse rejects reasoning off with HTTP 400 "Reasoning is mandatory") and routes to Meta's endpoint (`provider: {order: ['meta'], allow_fallbacks: true}`); other models get the same request as before.

Eval 2026-12-09 through the game's own `cofounderReply` / `reviewProfile` (Jev blending off) on inputs written for the eval: chat checks = live JSON, interest_change in [-1,1] with the expected sign, 1-5 sentences; profile checks = all rubric fields, strong profiles score >= 3, weak <= 2.5.

| Use case | Haiku, reasoning off | Muse, reasoning off | Muse, effort minimal | Muse, effort high |
|---|---|---|---|---|
| Co-founder chat | 8/8; 1.9s; 160 out tok | 0/8 (400, offline fallback) | 5/5; 0.9s; 156 out tok | 8/8; 4.2s; 1,575 out tok |
| Profile review | 6/6; 1.9s; 245 out tok | 0/6 (400) | 3/3; 1.8s; 435 out tok | 6/6; 11.6s; 3,635 out tok |

Times and tokens are medians. Effort minimal is spot checks (n=5 chat, 3 profiles, 0.85-2.2s per call; 2 of the chat calls ran at a 250-token cap, the rest at the app's budgets), not a full rerun.

Review: the earlier claim that switching needs changes at ~117 call sites was wrong; reasoning is set in one central default (`core/llm.js`, plus the niche research client). Haiku stays the default because the hosted game shares one operator key, and Muse's free tier (20 requests/min, 1000/day, ending Dec 15 2026) would break public play. Haiku costs $0.10/$0.50 per M tokens in/out.

### Hosting

- **Game (GitHub Pages):** `.github/workflows/pages.yml` deploys `public/` on every push to `main`. Enable it once: repo **Settings → Pages → Source: GitHub Actions**. `node scripts/static-smoke.mjs` checks every module resolves under a sub-path.
- **Hosted AI proxy (Fly):** see the comments in `fly.toml`: `fly launch --no-deploy --copy-config`, `fly volumes create game_data --size 1`, `fly secrets set OPENROUTER_API_KEY=...`, `fly deploy`. `.github/workflows/fly.yml` redeploys on server changes once the repo has a `FLY_API_TOKEN` secret. With `PUBLIC_PROXY=1` the server (`proxy-guard.js`) only answers your Pages origin (`ALLOWED_ORIGINS`), only the game's models, with clamped requests, per-IP rate and spend caps (`IP_RPM`, `IP_DAILY_USD`) and a global `DAILY_BUDGET_USD` (per-IP caps use the IP named by `TRUST_PROXY`: `fly` reads only `Fly-Client-IP`, `xff` the first `X-Forwarded-For` hop for hosts whose proxy overwrites it, unset the socket address; in-flight calls hold an estimate against the budgets), counted from OpenRouter's real reported cost and persisted across restarts. Players can't write its shared cache; it caches expensive web-grounded replies itself. Give the operator key a credit limit on OpenRouter as a last line of defence. Never expose the server publicly with a key and without `PUBLIC_PROXY=1`.
- **Without a server** (your own key): niche research runs in the browser (queue kept in IndexedDB, resumes after a reload, runs while a tab is open) and caches live in IndexedDB.
- **Service worker** (`public/sw.js`): after the first visit the game loads from cache and plays offline (network-first, so a new deploy is picked up on the next load).

## What you do

Everything costs **founder hours** against a weekly plan, and time moves in days. You can work past the plan (late nights, weekends), but past 12 h a day or 80 h a week you pay in fatigue, sleep debt, energy and health.

| Function | Tool | What you practice |
|---|---|---|
| Banking & spend | Bank (Mercury / Ramp-style) | Cash and runway, a 13-week forecast with scenarios and trigger rules (and the startup-credit cliff), treasury rules, corporate cards with limits, receipts and spend policy, a SaaS stack audit with AI spend, a Perks & credits tab (AWS, Google, Microsoft, AI-lab, Cloudflare, Vercel, analytics and card/bank perk programs with eligibility, referral tiers, approval delays, a credits ledger that offsets bills before cash as a contra-expense) |
| Payments | Payments (Stripe-style) | Plans, trials, card-required trade-offs, dunning you design, cancel flows and save offers, refunds, disputes, payouts, net-terms invoices and AR, merchant of record; services and consulting income to fund the product |
| Accounting | Books | Bank-feed review with an AI bookkeeper that makes realistic mistakes, accrual P&L, deferred revenue, monthly close, estimated taxes, CPA review and filings |
| Data | Analytics, Insights | MRR movements, cohorts, churn signals, LTV/CAC; activation, PMF and NPS surveys, A/B experiments with stop rules, feature flags, incidents |
| Sales | CRM, Outreach, Calls | A prospect database with enrichment credits and signals, deliverability, sequences, a reply inbox with an AI reply agent, AI SDR trade-offs, discovery and demo calls with AI prospects, a notetaker that writes to the CRM, an AI SDR you can run on autopilot or review draft by draft, pre-selling with LOIs, deposits and pre-orders, win rates by message, demo and buyer role, buying committees by buyer segment (30 segments: owner-run shops to hospitals, school districts and government), procurement, paperwork, paid pilots, formal RFPs (go/no-go, Q&A, compliance matrix, scoring, BAFO, debriefs, cooperative contracts), forecasting, land-and-expand strategies per deal (single team, department, paid pilot, usage starter, freemium, top-down), an account map with hidden whitespace, expansion signals, QBRs, multi-threading, ramped contracts and true-ups, with expansion and contraction as real Stripe subscription changes (Success app, Land & expand tab), and a multi-round contract negotiation before signature against a procurement persona (discount by deal size, term, payment, renewal cap, MFN, liability, termination, SLA, publicity, start date) whose agreed terms flow into the subscription, invoices, Legal exposure, renewals and later MFN repricing |
| Marketing | Ads Manager, Organic, Launch playbook, Website, Lifecycle | Meta/Google/TikTok/Apple/LinkedIn campaigns; build in public with audience fatigue; SEO/GEO; launches and relaunches; the app store (ratings, listing); referrals; lifecycle email flows built around an activation event you choose; growth loops (usage limits, PQLs, invites, templates, programmatic SEO, free tools); waitlists and invite-only cohorts; transactional email (providers, DNS, required emails); your own newsletter list; the Launch playbook (mobile consumer apps: Expo/native/PWA build path, App Review gate, hard-paywall/trial/freemium with weekly/monthly/annual mix and store commission, creator marketplace, clipping campaigns, Meta app campaigns, one funnel and payback view across all channels) |
| Product | Product, Customer panel, Interviews | Specific feature specs (generic ones are blocked), evidence-weighted prioritization with 30-day metric checks, building with AI coding agents (plan, review, tests, usage limits) or no-code app builders, releases and rollbacks, an issue tracker, Mom Test interviews, an AI costs tab (coding seats and API spend per engineer, in-product inference by feature and model with caching, batch, routing, evals, rate limits, free-tier abuse, model retirements and pass-through pricing), spec autofill from your own evidence |
| Support & success | Helpdesk, Success, Customers | Hand-onboarding your first customers as setup meetings, An AI support agent you configure and test, the "resolved but came back" trap, Slack Connect for B2B, status pages; churn reasons that depend on what you did, misleading exit surveys vs exit interviews, warning signals, renewals and expansion |
| Capital | Fundraising, Financing | Profile and deck judged by an investor panel, targeted vs sprayed raises (market talk), runway leverage, tracked deck links and a data room, SAFEs and priced rounds, RBF, exits; multi-round term-sheet and acquisition-LOI negotiation against investor and buyer personas (valuation or cap, pool shuffle, preference, board, vesting, protective provisions, no-shop; price, earnout, holdback, exclusivity), where real competing term sheets are leverage and invented ones get checked; vendor contract and renewal negotiation in Money (discount, annual prepay, seats, uplift cap); personal loans and lenders priced on your credit |
| People & legal | People, Legal | Structured hiring traced to how each hire was made, managing people (1:1s, feedback, plans), payroll, equity; a go-to-market comp plan designer (SDR, AE, founding AE, AM, CSM, SE: OTE and split, quota and pay metric, accelerators, cap, clawback, draw, pay timing, discount authority) whose commission is computed from what each rep produced and whose incentives change how reps behave (junk meetings, poor-fit closes, sandbagging, period-end discounting); CSM, AM and sales-engineer roles with coverage limits; global and part-time hiring (nine regions from Canada to Nigeria, each with its own pay, English-level distribution, time zone, notice period, FX fees and outage risk; required time-zone overlap against your core hours and a night-shift premium; English revealed by interviews and written samples; fake-candidate and second-job screening by camera, paid trial, backchannel and background check; part-time employees, fractional executives, EOR vs contractor classification and local IP assignment); entity, 83(b), contracts, SOC 2 with a Vanta/Drata-style workflow, security questionnaires, background checks; multi-round offer negotiation on the shared engine plus quick counters ( competing offers, equity-vs-cash menus, sign-ons, exploding deadlines, lowball and pay-equity consequences, pay-transparency laws); new-hire onboarding checklists (laptop, accounts, I-9, 30/60/90 plan, buddy, calendar meetings) that move ramp and 90-day exits; a benefits policy (QSEHRA, ICHRA, small group, PEO, 401(k), stipends) and PTO with accrual liability, state sick-leave mandates, sick days, leave and coverage gaps; remote, coworking, lease and hybrid workplaces with hiring-pool and quit effects |
| Your day | Mail, Messages, Calendar, Assistant, Automations | Inbound driven by what your company actually is, intros, AI inbox triage, a weekly plan with OKRs and focus blocks, an AI assistant with connectors and scheduled tasks, Zapier/Make/n8n-style automations that save real hours and break in real ways |
| You | You | Energy, burnout, life events, your day job and personal runway, kill/pivot criteria |
| Outcomes | Scorecard | Your operator tier in each function (stellar / good / average / mediocre) with coaching, what your mistakes cost (hours, money, customers, going in circles), elite habits, failure warning signs, and luck that scales with the quality of what you put into the world |

## How outcomes work

- **Operator quality shows everywhere.** Every function separates stellar, good, average and mediocre operators through what you actually do (the email you write, the questions you ask, the spec, the metrics you watch), never through a difficulty setting or clicking more. Keyword stuffing and volume don't game the judges.
- **Good play is necessary, not sufficient; mistakes always cost.** Each idea has hidden market demand, so doing everything right on a weak idea still stays small, and pivots re-draw the market. Mistakes cost realistic time, money, customers and reputation, often weeks later, and the Scorecard traces them.
- **Calibrated to real distributions:** most products earn little or nothing, about 1 in 6 subscription apps reaches $1k MRR, and roughly 70% of venture-backed failures run out of money. See `docs/research/outcomes-success-failure.md`, `docs/review/calibration-2.md` and `public/data/`.

## Grounded in research

`docs/research/` has sourced 2025–2026 notes for every function, buyer segments, churn reasons, real founders' tool stacks, per-tool workflow deep dives and operator tiers. Numbers the simulation uses are tagged when they are design assumptions rather than measured data. Reviews and audits are in `docs/review/`.

## Claude Code skills for your real company

`.claude/skills/` has skills for doing each function for real with Claude, including `founder-outbound-sales`, `founder-selling-to-segments`, `founder-customer-research`, `founder-paid-ads`, `founder-organic-growth`, `founder-saas-pricing`, `founder-fundraising`, `founder-angel-investors`, `founder-investor-relations`, `founder-finance-accounting`, `founder-saas-analytics`, `founder-hiring-interviews`, `founder-legal-compliance`, `founder-product-specs`, `founder-support-and-reputation`, `founder-learning-from-outcomes`, plus `saas-validate-idea`, `saas-unit-economics` and `saas-gtm-plan`.

## Architecture

See `docs/ARCHITECTURE.md` and the project rules in `CLAUDE.md`.
