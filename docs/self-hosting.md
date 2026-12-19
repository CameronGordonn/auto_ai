# Run your own island on a server

This guide puts your own island on a small server, with HTTPS and backups. You should be comfortable in a terminal. You don't need to know this project yet.

The steps use these placeholders. Swap in your own values:

- `SERVER_IP`: the server's public address.
- `your-domain.example`: a domain or subdomain you control.

To try it on your own computer first, see "Run it" in the [README](../README.md). It is free and uses a mock brain.

## What you need

- A small VPS running Ubuntu 24.04. 1 vCPU and 1 to 2 GB of RAM is enough. A 64-bit Raspberry Pi 4 or 5 with 2 GB also works (see [deploy/README.md](../deploy/README.md), "Raspberry Pi").
- A domain name, so Caddy can get an HTTPS certificate.
- An Anthropic API key, if you want a real mind. Without one the being runs on a free mock brain, which is a good way to test the setup.
- A computer with `ssh` and `git`.

What it costs:

- Hosting: about $2 a month. The README's stack line says "a $2/month VPS", and `.env.example` uses `HOSTING_USD_MONTH=2.15`.
- Model calls: this is the real cost, and you set the ceiling. `DAILY_CAP_USD` (default 3) is a hard daily limit in code. The keeper's island works to a budget of about $20 to 25 a month in total.
- Start small. Section 4 shows how.

## 1. Prepare the server

Log in as root, then follow [deploy/README.md](../deploy/README.md) sections 1 to 3. In short:

1. Make a normal user (`adduser hamlet`, `usermod -aG sudo hamlet`) and copy your SSH key to it.
2. In a second terminal, check that `ssh hamlet@SERVER_IP` works. Then turn off password login and root login.
3. Open the firewall for SSH, 80, 443/tcp and 443/udp only (`ufw`). Turn on automatic security updates.
4. Install Docker (`curl -fsSL https://get.docker.com | sudo sh`) and add your user to the `docker` group. Log out and back in.

Then, at your DNS host, add an A record for `your-domain.example` pointing to `SERVER_IP`. Wait until `dig +short your-domain.example` shows it. Caddy can only get a certificate once DNS resolves.

## 2. Get the code and the settings

On the server:

```bash
git clone https://github.com/CameronGordonn/auto_ai.git ~/auto_ai
cd ~/auto_ai
cp .env.example .env
echo "ADMIN_TOKEN=$(openssl rand -hex 32)" >> .env
echo "DOMAIN=your-domain.example" >> .env
echo "PUBLIC_BASE_URL=https://your-domain.example" >> .env
chmod 600 .env
ln -s ../.env deploy/.env     # compose reads DOMAIN from deploy/.env
```

`npm run setup` also makes a `.env` with a random `ADMIN_TOKEN`, but it needs Node 20 on the server. The `cp` above does not.

Open `.env` in an editor. These are the settings that matter:

| Setting                                        | What it does                                                                                                                                              |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ADMIN_TOKEN`                                  | The password for the keeper's desk. In production the server refuses to start if it is missing or under 24 characters. Keep a copy in a password manager. |
| `DOMAIN`                                       | The domain Caddy serves. Compose stops with an error if it is not set.                                                                                    |
| `PUBLIC_BASE_URL`                              | The public address of the island. Gumroad needs it to fetch cover images.                                                                                 |
| `ANTHROPIC_API_KEY`                            | Gives the being a real mind. Leave it unset for the free mock brain.                                                                                      |
| `WALLET_START_USD`                             | The wallet a new island starts with (the example file says 50). It only applies to a new database.                                                        |
| `DAILY_CAP_USD`                                | The most the island may spend on model calls in a day.                                                                                                    |
| `HIBERNATE_BELOW_USD`                          | Below this balance the being goes to rest instead of spending.                                                                                            |
| `TZ`                                           | The island's time zone. It decides when the daily cap resets and when the day ends.                                                                       |
| `BEINGS`, `ENABLE_NEIGHBOUR`, `BEING_<ID>_...` | Optional. Add a neighbour or more beings. Each has its own small wallet and cap. See the comments in `.env.example`.                                      |
| `BLUESKY_*`, `MASTODON_*`, `PINTEREST_*`       | Optional. Social accounts. Off until you set them.                                                                                                        |
| `GUMROAD_TOKEN`, `GITHUB_TOKEN`, `GITHUB_REPO` | Optional. The shop and publishing. Off until you set them. See "Going live: the store and GitHub" in the README.                                          |
| `NTFY_TOPIC`                                   | Optional. Phone alerts when something needs you.                                                                                                          |

Also set a monthly spend limit in the Anthropic Console. It is a backstop in case something goes wrong.

## 3. Start it

```bash
cd ~/auto_ai/deploy
mkdir -p backups && sudo chown 1000:1000 backups
docker compose up -d --build
docker compose ps                  # hamlet should show "healthy"
docker compose logs -f hamlet      # the world's log (Ctrl-C to stop following)
```

`deploy/docker-compose.yml` runs two containers. `hamlet` runs the world, the brain and the API, and serves the built site. `caddy` sits in front, gets and renews the HTTPS certificate for `DOMAIN` by itself, and forwards the visitor's address. Only Caddy opens ports (80 and 443). Check `docker compose logs caddy` if the certificate does not appear.

Open `https://your-domain.example`. You should see the island.

The world's data lives in the Docker volume `hamlet-data`, so rebuilding does not lose it.

## 4. First live run

Start with the mock brain and check that the site loads. Then add your key. Spend a little first:

- Put `ANTHROPIC_API_KEY` in `.env`.
- Use a small wallet, such as `WALLET_START_USD=1`, on a fresh database. It only applies to a new database, so set it before the first start with a key.
- Keep `DAILY_CAP_USD` low while you learn what it costs.
- Apply the change with `docker compose up -d --force-recreate hamlet`.

The README's **First live run** section explains how to check costs with `live:check` and `live:watch`, and what good numbers look like. Run those checks on your own computer with a separate `DB_PATH`, as that section shows.

When the cost looks right, raise the wallet by recording income on the keeper's desk.

## 5. The keeper's desk

Open `https://your-domain.example/admin.html` and sign in with your `ADMIN_TOKEN`. From the desk you:

- approve or reject releases and ability requests;
- watch the wallet and what each model call cost;
- see and delete social posts, and pause all posting;
- send a test phone alert, if you set `NTFY_TOPIC`.

Anyone with the token has full control of the desk. Don't share it.

## 6. Backups and updates

**Backups.** `deploy/backup.sh` makes a checked copy of the database while the server keeps running. It writes to `deploy/backups/` and keeps the latest 14. Run it every day with cron (`crontab -e`):

```
17 4 * * * /home/hamlet/auto_ai/deploy/backup.sh >> /home/hamlet/hamlet-backup.log 2>&1
```

Copies on the same disk do not survive losing the server. From your own computer, `deploy/pull-backups.sh hamlet@SERVER_IP` copies new backups to `~/hamlet-backups/` (it needs `rsync` on both ends). Put it in a daily cron job. To restore a backup, see "Restoring" in [deploy/README.md](../deploy/README.md).

**Updates.** On the server:

```bash
cd ~/auto_ai && git pull
cd deploy && ./backup.sh && docker compose up -d --build
docker image prune -f
```

Or do it from your own computer. `deploy/deploy.sh` backs up, uploads the committed code, rebuilds and waits for the site to report the new version. It finds the server from a line in your own `.env` on that computer:

```
DEPLOY_HOST=hamlet@SERVER_IP
```

It assumes the layout from this guide: the code in `~/auto_ai` on the server, and an SSH key that logs in without a password. `deploy/rollback.sh` goes back to an earlier version. See section 10 of [deploy/README.md](../deploy/README.md).

## 7. Safety notes

- The being never holds keys or tokens. It has no tool to pay anyone or to contact a person directly. Everything that leaves the island goes through the gateway, which checks it first.
- Releases to the shop or GitHub wait for your approval unless you set `GATEWAY_AUTO_APPROVE`. Leave that empty until you trust it.
- Social posting is off until you add accounts. It then follows the limits in `server/src/gateway/social/policy.ts`. You create the accounts and you are responsible for what it posts, so mark every profile as an AI. Use **Pause all posting** on the desk whenever you want.
- Keep `.env` private: mode 600, never in git, never pasted into an issue or chat.
- Don't weaken the safety checks to make something work. They are there on purpose.
- Visitors are limited by address. Their names, addresses and chat text are not published.
- For uptime alerts, `/healthz` reports whether the server and the brain loop are alive, and whether its model calls work (a refused API key shows as `thinking: "failing"` after 15 minutes). See section 9 of [deploy/README.md](../deploy/README.md).
