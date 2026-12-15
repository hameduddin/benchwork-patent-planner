# Benchwork Patent Planner

**Official fees, renewals, and deadlines across 57 offices (62 schedules).**

A free, open-source planner for official patent fees, renewals, and key deadlines for a patent family, by direct filing or the PCT route. It runs in the browser.

**Use it now:** [benchwork.ca/tools/patent-planner](https://benchwork.ca/tools/patent-planner)

> **Estimates only. Not legal advice.** The figures may be out of date, incomplete, or wrong. Confirm every fee and date with the patent office or a registered patent agent, and never use this tool to track a real deadline. See the [disclaimer](#disclaimer).

## What it does

- Estimates official fees by stage across filing, PCT, national phase, examination, grant, and renewals, with a spend-gate breakdown
- Calculates key project deadlines with weekend/holiday rollovers, grace-period and priority-restoration alerts, and EP post-grant guidance for Unitary Patent vs. classic validation
- Provides an interactive what-if project timeline with date dragging, cost-delta previews, and statutory/tariff cliff alerts
- Adds optional attorney and translation estimates, editable in place or imported from CSV
- Converts totals to a single target currency using live or manually entered exchange rates
- Compares filing scenarios side by side and displays coverage on an interactive world map
- Supports editable fee rules, contextual notes and annotations with 3-way merge, topic summaries and email drafts, Share-Safe links, and a full-screen workspace
- Exports to CSV, JSON, Markdown, `.ics` calendars, `.ptplan.json` saved plans, `.ptnotes.json` saved notes, standalone offline `.html` Review Packets, and Print / PDF

## Run it yourself

You need [Node.js](https://nodejs.org) 22.18 or newer.

```bash
npm install
npm run dev
```

Then open the address it prints. Other commands:

| Command | What it does |
|---|---|
| `npm test` | Runs unit, UI, regression, and golden reference tests |
| `npm run check` | Type-checks with TypeScript |
| `npm run build` | Builds the site into `dist/` |
| `npm run preview` | Previews the production build locally, including `/api/fx` |
| `npm run validate` | Validates bundled JSON data schemas, types, build, and tests |
| `npm run deploy` | Builds and deploys to your own Cloudflare account |

Any static web host can serve `dist/`. Live exchange rates also require `worker/fx.js` running at `/api/fx`; without it, users can enter exchange rates manually.

## How it is organized

| Folder | Contents |
|---|---|
| `src/engine/` | Pure TypeScript calculation engine with no runtime dependencies; see [details](src/engine/README.md) |
| `src/ui/` | Browser interface, interactive timeline, world map, rules editor, and exporters |
| `public/data/` | 62 bundled fee schedules, 58 renewal schedules, 11 shared rule/reference tables, and world map atlas |
| `worker/` | Cloudflare Worker serving static assets with security headers and `/api/fx` via Bank of Canada, ECB, and Open ER-API |
| `scripts/` | Data and build validation script, `validate-data.mjs` |
| `test/` | Unit, UI, regression, and golden reference tests |

Your entries are saved only in your own browser via `localStorage`. Exchange-rate lookups send only currency codes. The hosted version at benchwork.ca also has a disclaimer gate, which is not part of this repository.

## Help keep it accurate

This tool depends on community feedback. Patent offices revise their fees regularly, so the most useful thing you can do is [report a wrong or outdated fee](../../issues/new/choose), with a link to the official source. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Credit

If you use or build on this project, a visible link back to [benchwork.ca](https://benchwork.ca) is appreciated. This is a request, not a condition of the licence.

## Licence

[Apache License 2.0](LICENSE). Copyright 2026 Ismail Hameduddin. If you redistribute this project or a modified version, keep the licence and the credits in [NOTICE](NOTICE), and mark the files you changed. The licence covers the code, not the name: please call a modified version something else.

World map outlines are from [Natural Earth](https://www.naturalearthdata.com), in the public domain.

## Disclaimer

This tool gives general information, not legal or professional advice, and using it does not create an agent–client or lawyer–client relationship. Reasonable efforts are made to ensure accuracy and correctness, but it is provided "as is", without warranties of any kind, and without liability for any loss arising from its use, as set out in sections 7 and 8 of the [licence](LICENSE).

- **Fees, rates, and laws change.** Long-range predictions are indicative only, and exchange rates cannot be predicted.
- **Some items are high-risk,** including grace periods, priority claims, PCT national phase entry, renewals, and reduced-fee status. A qualified professional is best placed to assess the risks in your situation.
- Attorney and translation figures are generic estimates, not quotes from any firm.

This project is not affiliated with or endorsed by any patent office.
