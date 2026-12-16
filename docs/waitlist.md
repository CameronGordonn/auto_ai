# Phase 0: the waitlist for a being of your own (#286)

Is there demand for "a being of your own"? Phase 0 answers that before any of Phase 1 is built. The island offers
a waitlist; we count who clicks through and who signs up (per day, never who), and read the result against a bar
written down **before** the waitlist opens.

## Turning it on (the keeper, by hand)
1. On Gumroad, make a new product:
   - **Name:** A being of your own: founding waitlist
   - **Price:** $0+ (pay what you want, minimum 0), so nobody is charged to join. Turn off "Generate a unique
     license key per sale" for now.
   - **Description:**

     > A small AI being of your own, living on the island where Murmel lives. It chooses its own name and body,
     > spends its days as it likes, makes things and keeps a journal, and you look after it. You choose how often
     > it thinks; it decides what it thinks.
     >
     > Joining the waitlist costs nothing and commits you to nothing. When the first five founding homes open,
     > people on the list hear first. The planned founding price is $12 a month, which pays for its thinking.
     > Each being is AI. Nothing it says is written by a person.

   - Publish it. Gumroad keeps the sign-ups' emails, so the island never stores them.
2. In the server's `.env`, set `ADOPT_URL` to the product's page and `ADOPT_PRODUCT_ID` to its id (the id is on
   the product's edit page, or in a sale on the API). Optional: `ADOPT_PRICE_USD` (12) and `ADOPT_SLOTS` (5).
3. Deploy, or restart. The welcome card and the Support popover then show the offer.
   Leaving `ADOPT_URL` empty takes it down again.

**Day 0** is the day the offer goes live. Record the date in the table below.

## What is counted
- `go:adopt`: people who clicked through from the island, split by where the click came from: `welcome`
  (the welcome card), `support` (the Support popover) or `other`. Bots and link previews aren't counted.
- Sign-ups: sales of the waitlist product found by the sales poll. Each is kept only as a hash of its sale id, so
  it counts once. A refund stops it counting. Sign-ups are never income for any being.
- Both show in `/api/review` under `waitlist`, so the weekly review issue can report them.

## The bar (set 2026-12-15, before the offer is live)
The window is the **42 days from day 0**.
- **Go to Phase 1:** at least **15 sign-ups** in the window.
- **Rethink the offer:** 5 to 14 sign-ups, e.g. its wording, its price, or where it is shown. Then run the same
  bar once more.
- **Stop and reconsider:** fewer than 5 sign-ups, with at least 300 visits in the window.
- **Not read yet:** fewer than 300 visits in the window. Too few people saw the offer to judge it. Then the
  question is reach, not the offer, and the window starts again once visits pick up.

Clicks without sign-ups are a signal too. If at least 10% of the visits that saw the offer click through, but
fewer than 1 in 5 of those clicks signs up, the Gumroad page is where people turn away.

| Day 0 | Visits in window | Clicks | Sign-ups | Result |
|---|---|---|---|---|
| (not live yet) | | | | |
