# Serranos Cafe

Two apps that share one database and one look:

| App | What it is | Where it runs |
| --- | --- | --- |
| **Website** (`apps/web`) | The five-page marketing site: menu, story, reviews, visit. Static HTML, rebuilt whenever the menu changes. | Vercel (static) |
| **Ordering app** (`apps/app`) | Pickup ordering, table ordering by QR code, Stripe payments, customer accounts, newsletter, and the staff/admin back office. | Vercel (server, Tokyo `hnd1`, next to the database) |

```
apps/web         static website (Astro 7)
apps/app         ordering app + admin (Astro 7, server-rendered)
packages/db      Drizzle schema, migrations, seed, shared queries (SQLite: Turso now, Cloudflare D1 later)
packages/brand   design tokens, fonts, logo, icons and photos used by both apps
```

## Run it locally

Needs Node 22.12+.

```sh
npm install
cp .env.example .env              # then set BETTER_AUTH_SECRET, ADMIN_EMAIL, ADMIN_PASSWORD
npm run db:migrate                # creates .data/serranos.db
npm run db:seed                   # menu + first admin account
npm run seed -w @serranos/db -- --tables=12   # optional: tables 1–12 with QR tokens

npm run dev:web                   # website     http://localhost:4321
npm run dev:app                   # ordering    http://localhost:4322   (admin at /admin)
```

With no `TURSO_DATABASE_URL`, everything uses the local SQLite file in `.data/`. For card payments locally, put the Stripe **sandbox** test key (`sk_test_…`, from `vercel env pull` on the app project) in `STRIPE_SECRET_KEY`; returning from Stripe confirms the payment, so no webhook is needed locally (run `stripe listen --forward-to localhost:4322/api/stripe/webhook` if you want expiry and refund events too). Without a key, orders are still taken as "pay at the counter". Without Resend, emails print to the app's console. Without Blob, image upload is disabled.

`npm run check` type-checks every workspace.

## How it fits together

- **Menu and prices** live in the database. Staff edit them in **Admin → Menu**. Any change that affects the website (prices, items, photos, sections, hiding/showing) calls the website's **deploy hook**; the site rebuilds in a minute or two with the new menu baked in. Admin → Website shows the last rebuild and has a manual button.
- **Ordering.** The app opens straight on the menu. An **Ordering for** dropdown at the top (and the same one in the cart) switches between **Takeaway** and any table at any time; the choice is remembered for a few hours, and `/?table=4` preselects a table. A table's QR code (`/t/<token>`) skips the dropdown and locks to that table.
  - A **scanned** table may pay now (Stripe) or at the counter: the secret token proves they're at the table.
  - Takeaway and tables **picked from the dropdown** pay by card, because anyone can pick a table number from home.
  - **No card payment, still an order.** If Stripe isn't configured, or fails to open a payment page, the order is taken anyway as "pay at the counter" and shown that way on the board and in the order timeline.
  - Guests check out without an account; signing up is optional.
  - **Opening hours** (Admin → Settings). Customers can only order during the week's hours, minus a last-orders cutoff (default 15 minutes before closing), and never on the closed days listed there. Outside them the menu still shows, with when ordering opens again; checkout enforces the hours on the server too, so a page left open past closing can't get an order in. They start as the website's hours (`apps/web/src/data/site.ts`) but are kept separately: change both. Staff can still key in orders.
  - **Tips.** Paying by card, the cart offers "No tip" (always picked to start with) or the percentages set in Admin → Settings (default 5, 10, 15). The server works the tip out from the amount due; the browser only sends which percentage. Stripe shows it as its own "Tip for the team" line. Paying at the counter there's no tip, and if card payment fails and the order falls back to the counter, the tip is dropped. Tips are kept out of Reports revenue and points (they're shown separately) and have their own CSV column.
  - **Order again.** Every order page, `/orders` and the account page have an **Order again** button. It adds that order's items to the cart in the browser (ids and quantities only), opens the menu with the cart open, and says what's no longer available. Prices are always today's, worked out at checkout as usual.
- **Your orders, saved on the device.** Checkout gives the browser a random 256-bit token in an httpOnly cookie and stores only its SHA-256 on the order, so `/orders` (the bag icon) lists that browser's orders after the tab is closed.
  - Signed in, orders belong to the account from the start, taken from the session and never from the form.
  - When a customer signs up or signs in, this browser's guest orders are linked to the account only if all of these hold: same browser cookie, not already linked to anyone (one atomic `UPDATE … WHERE user_id IS NULL`, so an order can never move between accounts), and the checkout email matches the account's or was left blank. Staff and admin accounts never claim.
  - Signing out sends `Clear-Site-Data: "storage"`; signed out, a device shows only unlinked guest orders.
- **The kitchen board** (Admin → Orders) shows new / preparing / ready tickets. It never polls: it refreshes when you press **Refresh** (or the R key) or reload the page, and every action (advance, mark paid, cancel) updates only the affected tickets in place. Staff can also key in counter orders.
- **Order history.** Orders are never deleted. Each one keeps the item names and prices as ordered, so later menu edits don't rewrite history.
  - Admin → History lists any day or date range, with search.
  - Each order page has a timeline of what happened and who did it (staff changes and Stripe payments, expiries and refunds).
  - Admin → **Reports** (admins only) shows revenue, orders, average order, items sold, top items, busiest hours, weekdays, dine-in vs takeaway and payment methods.
  - **Orders CSV** and **Items CSV** (admins only) export any range for spreadsheets: amounts in dollars, Melbourne times, escaped against formula injection, including any discount (and what it was for) and tip. Each export is recorded in the audit log.
- **Rewards** (Admin → Rewards, admins only, off until switched on). Customers with an account earn points on what they actually pay (default 1 point per $1, set there), plus optional welcome points, and spend them in the cart on rewards you list there. A reward is either a free menu item (it must be in the order) or dollars off.
  - Points are a ledger (`points_ledger`); the balance is its sum, so it can't drift. Earning, spending, giving back and taking back each happen at most once per order (unique index), however often a webhook or page retries.
  - A database trigger refuses any spend that would take a balance below zero, inside the same atomic batch as the order, so two orders racing for the same points can't both win.
  - Points are earned once an order is paid. A cancelled or refunded order gives back the points it spent and takes back the points it earned. Staff and admin accounts don't earn or spend.
  - Admin → **Customers** lists accounts with orders, spend and points; each customer's page shows their points history and lets an admin add or remove points with a reason (audited; can't go below zero).
- **Offers & codes** (Admin → Offers & codes, admins only). Percent or dollars off, with optional minimum spend, start and end dates, a total use limit and once-per-customer (needs an account). Codes are checked on the server at checkout; the use limit is a database `CHECK` and once-per-customer a unique index, so neither can be beaten by a rush. A cancelled or refunded order gives its code use back.
  - One offer per order: a code or a reward. Card payments go to Stripe as the full item list plus a one-off coupon for exactly the discount, and Stripe's total is checked against the order's before it's marked paid. If a reward or code covers the whole order, it goes straight to the kitchen marked "covered by reward".
  - The cart previews discounts from `/api/quote` (rate-limited); points come from `/api/me/rewards`, so the menu page itself stays cacheable.
- **Tables.** Admin → Tables adds, renames and deactivates tables, regenerates a table's QR (old printouts stop working) and prints A4 QR cards.
- **Newsletter.** Sign-ups come from the website footer, checkout, account page or admin. Every address is double opt-in. Admin → Newsletter writes and sends campaigns in batches through Resend; a stalled send can be resumed without double-sending. Every email carries a one-click unsubscribe link and `List-Unsubscribe` headers, and the subscriber list exports to CSV.
- **Roles.** `admin` (everything), `staff` (board, orders, menu availability), `customer`. Admin → Team creates staff accounts and changes roles.

### Security

- Sessions via Better Auth (httpOnly cookies, scrypt password hashing, database-backed rate limits on sign-in).
- Every form is checked for same-origin (`security.checkOrigin`) and every page ships a hash-based Content Security Policy.
- Prices are always recalculated on the server; the cart in the browser is only a convenience. Stripe payments are confirmed by signed webhook (deduplicated) and checked against the order total before an order is marked paid.
- Uploads are size-limited and checked by their actual bytes, not the file name. Throttles on checkout, sign-up, newsletter and password reset.
- Admin pages, account pages and API responses are `no-store`; menus are cached at the edge for 20 seconds.
- Every admin change is written to the audit log (`audit_log`). It powers each order's timeline; there's no separate page for it.

## Deploy on Vercel

Create **two Vercel projects from this one repository**:

| Project | Root directory | Framework | Build command |
| --- | --- | --- | --- |
| Website | `apps/web` | Astro | default (`npm run build`) |
| Ordering app | `apps/app` | Astro | from `apps/app/vercel.json` (runs migrations, then builds) |

Then:

1. **Database.** Create a Turso database. The Vercel Marketplace integration (`vercel integration add tursocloud/database`) offers no Sydney region, so it lives in Tokyo (`hnd1`) and `apps/app/vercel.json` runs the app's functions in the same region: one round trip from the customer instead of one per query. Give the app a read-write token and, ideally, the website a **read-only** token (`turso db tokens create <db> --read-only`).
2. **Blob.** In the ordering app project: Storage → Blob → create. This sets `BLOB_READ_WRITE_TOKEN`.
3. **Deploy hook.** Website project → Settings → Git → Deploy Hooks → create one for `main`. Put the URL in the app's `WEBSITE_DEPLOY_HOOK_URL`.
4. **Stripe.** Add a webhook endpoint at `https://<app-domain>/api/stripe/webhook` for `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.expired` and `charge.refunded`. Put the signing secret in `STRIPE_WEBHOOK_SECRET`.
5. **Resend.** Verify the sending domain, then set `RESEND_API_KEY` and `EMAIL_FROM`.
6. **Domains.** e.g. `serranoscafe.com.au` → website, `order.serranoscafe.com.au` → app. Set `PUBLIC_SITE_URL` and `PUBLIC_APP_URL` to match, in both projects.
7. Run `npm run db:seed` once against production (with the Turso variables in your local `.env`) to load the menu and create the admin account, then sign in at `/admin` and change the password.

| Variable | Website | App |
| --- | :-: | :-: |
| `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` | ✓ (read-only token) | ✓ |
| `PUBLIC_APP_URL`, `PUBLIC_SITE_URL` | ✓ | ✓ |
| `BETTER_AUTH_SECRET` | | ✓ |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | | ✓ |
| `BLOB_READ_WRITE_TOKEN` | | ✓ |
| `RESEND_API_KEY`, `EMAIL_FROM`, `EMAIL_REPLY_TO` | | ✓ |
| `WEBSITE_DEPLOY_HOOK_URL` | | ✓ |

If the website can't reach the database during a build, the build fails on purpose and Vercel keeps the previous version live, rather than publishing stale prices.

### Moving to Cloudflare later

The code is written for that move:

- **Database → D1.** Every query uses the driver-neutral Drizzle SQLite API and `db.batch()` (no interactive transactions, which D1 doesn't have). Swap `createDb` in `packages/db/src/client.ts` for `drizzle(env.DB)`, apply the same `packages/db/migrations` with `wrangler d1 migrations apply`, and copy the data across with `turso db shell <db> .dump`.
- **Images → R2.** Uploads go through one interface in `apps/app/src/lib/storage.ts`; add an R2 driver there and set `PUBLIC_IMAGE_HOST` on the website so its build can fetch the images.
- **App → Workers.** Replace `@astrojs/vercel` with `@astrojs/cloudflare`. Stripe is called with `fetch` and Web Crypto, and Resend over plain `fetch`, so neither needs Node.
- **Website → Pages.** Unchanged; point the app's `WEBSITE_DEPLOY_HOOK_URL` at a Pages deploy hook.

## The website

### Edit the content

The menu, prices and dish photos are edited in the ordering app's admin. Everything else lives in a few files:

| File | What's in it |
| --- | --- |
| `apps/web/src/data/site.ts` | Phone, address, opening hours, ordering / Instagram / Facebook links, rating |
| `apps/web/src/data/menu.ts` | Loads the menu from the database at build time (falls back to `packages/db/src/static-menu.ts` locally) |
| `packages/brand/photos.ts` | Which bundled photo is which, its alt text and crop focus |
| `apps/web/src/data/reviews.ts` | Google / Uber Eats / Facebook ratings and the quotes on the reviews section |

- **Hours** drive the live "Open now · until 4pm" status (Melbourne time), the highlighted day in the hours table and Google's structured data.
- **DoorDash**: paste the store URL into `links.doorDash` and a DoorDash row appears in the order section and footer.
- **Photos**: upload a photo to a dish in Admin → Menu, and the website picks it up on the next rebuild. Astro generates AVIF/WebP at the right sizes on build either way.
- **Ratings**: the Google figure in `reviews.ts` came from a third-party aggregator, not Google. Copy the real star rating and review count from your Google Business Profile before launch, and refresh all three platforms every few months.
- **Quotes**: the quotes are real published words about the cafe, credited to where they appeared. Swap in favourite Google reviews any time.
- **Since**: `site.since` (2016) is the earliest press found online. Change it if the cafe opened earlier.
- **Domain**: set `site` in `apps/web/astro.config.mjs` and `url` in `site.ts` to the real domain before launch.

### Pages

| Route | What's on it |
| --- | --- |
| `/` | Hero with the slash cut, marquee, the short version, the cut, signatures, reviews, an index of the other pages, order, visit |
| `/menu/` | Every dish (from the database) with a sticky section index, live counter, V / GFO filters and photo previews, then ordering |
| `/about/` | The story statement, numbers that count up, four values as cards that stack while you scroll, a day at the cafe from first pour to last call, the coffee |
| `/reviews/` | Google rating with stars that fill in, Uber Eats and Facebook scores, real quotes, a pull quote and a "leave a review" panel |
| `/visit/` | Address, live hours, ordering, and an FAQ (halal, gluten-free, kids, parking, bookings, table ordering) with FAQPage structured data |
| `/404` | Not on the menu |

Every inner page opens with the same header: breadcrumb, live open status, a huge two-line headline with a food photo set into it, and a plate cut along the slash. Moving between pages uses a cross-document view transition, so the next page slices in along the slash. It is pure CSS with no router JavaScript, and browsers without support simply navigate.

On every page, mobile gets a floating Call / Menu / Order bar. On phones the home hero fits one screen: wordmark, one-line lede and the two buttons on top, with the photo filling the bottom under a slanted edge.

### The 3D

- **Coffee beans (home hero).** Roasted beans fall in slow motion behind the "serranos cafe" wordmark and bounce off the /. On desktop that wall slides with the cut as you scroll. On phones they land on the photo's slanted top edge and roll off. The pointer pushes them around and a tap knocks them away.
- **Physics.** Bounces decay with real restitution and friction. Contact uses each bean's actual oriented shape, so beans rock and roll on the edge rather than hovering. Beans at a similar depth knock into each other.
- **Rendering.** Raw WebGL2 with no library (`src/scripts/beans-scene.ts`, ~6 KB gzipped). The bean is a procedural mesh with an S-shaped crease, drawn with instancing and a product-render material: an oily clear-coat reflecting a studio softbox environment, pale silverskin in the crease, and filmic tone mapping.
- **Every browser.** In Chrome, Edge, Firefox and Safari 17+ the scene runs in a Web Worker on an `OffscreenCanvas` (`beans-worker.ts`), so the page's main thread only forwards pointer and scroll positions. If a worker has no `requestAnimationFrame`, the page supplies display-synced frames, so motion stays smooth at 60 or 120 Hz. Where a worker can't get WebGL2 at all (Safari 16, older Firefox), the same scene runs on the page instead. Rendering pauses when the hero is off-screen or the tab is hidden, and resolution drops if frames get slow.
- **No GPU, no beans.** On software renderers (SwiftShader, llvmpipe) the scene bows out and the hero stays static. Lighthouse and PageSpeed run without a GPU, so they score the static hero. Real visitors with a GPU get the beans.
- **CSS 3D.** Section headings flip up off their baseline. The signature cards sit straight, and on hover they tilt toward the pointer with a moving highlight. The footer words stand up as they arrive.

### Performance and accessibility

Lighthouse 13.6 (local production build): **100 · 100 · 100 · 100 on every page, mobile and desktop.**

- The first script is ~3 KB. GSAP, ScrollTrigger, Lenis and the 3D load only after the hero photo has decoded and painted, then boot one feature per task so no task blocks for long.
- The hero photo is light from the first paint: a blurred 24px copy is inlined, and the real image fades in over it once decoded.
- Static HTML with inlined CSS, self-hosted fonts with metric-matched fallbacks, and responsive AVIF/WebP images.
- The hero intro is pure CSS and touches only transforms and clip-paths, so it never shifts layout.
- `prefers-reduced-motion` turns off smooth scrolling, pinning and reveals, and the beans render as a single still frame. The page stays fully usable.
- With JavaScript disabled everything is still readable and every link works. If the script fails to boot, the page falls back to its static state after 4 seconds.
- `CafeOrCoffeeShop` structured data includes the address, geo, hours, order actions (pickup and Uber Eats) and the full menu with prices, ready for Google rich results.

## Content sources and things to confirm with the owner

- **Photos** come from the cafe's own Instagram posts (@serranoscafe). Ask the owner for the originals at full resolution before launch.
- **The logo** is rebuilt in type (Young Serif plus the slash). Swap in their vector file if they have one.
- **Prices** were seeded from the cafe's Uber Eats listing (November 2026). Delivery-app prices are often marked up: confirm in-store prices and fix them in Admin → Menu before taking orders.
- **Descriptions** for the burgers, schnitzel, parma, steak and kids items were written from the dish names. Have the owner check them.
- **Hours** differ between sources. This site uses Mon–Fri 7–4, Sat 7:30–3, Sun 8–3. Instagram says Mon–Fri 7–3:30 and Sat–Sun 8–3, and Uber Eats says 8–3 daily.
- **Phone**: (03) 9731 6233 is used throughout. The Uber Eats listing also shows a mobile, +61 423 825 750.
- **DoorDash**: no listing was found, so that row is hidden until a URL is added.
