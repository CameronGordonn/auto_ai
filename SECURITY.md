# Security policy

## Reporting a vulnerability

Please report security problems privately. Do not open a public issue.

Use GitHub's private vulnerability reporting: open the **Security** tab of this repository and choose **Report a vulnerability**. Or go straight to the [advisory form](https://github.com/CameronGordonn/auto_ai/security/advisories/new).

Include what you found, how to reproduce it, and what you think the impact is. Please do not include real keys, tokens or visitors' words.

I will reply within a week. This is a small hobby project run by one person, so there is no bug bounty.

## In scope

- The server (`server/`).
- The gateway and its policies: everything that leaves the island.
- Admin authentication and the keeper's routes.
- The being's tools and the charter: any way to make Murmel act outside them.
- Privacy of visitors' words, names and addresses.

## Out of scope

- Hitting the live site's rate limits.
- The social accounts' own platforms (Bluesky, Mastodon, Gumroad, GitHub).
- Denial of service by sending a lot of traffic.
