# Deploying the Hamlet

One container runs the world, the brain and the API, and serves the built site. Caddy sits in front of it and handles HTTPS. The steps below assume a fresh **Ubuntu 24.04** VPS and a domain name you control.

## 1. First login and a non-root user

Run these on the server as root:

```bash
adduser hamlet                      # pick a strong password
usermod -aG sudo hamlet
mkdir -p /home/hamlet/.ssh && cp ~/.ssh/authorized_keys /home/hamlet/.ssh/
chown -R hamlet:hamlet /home/hamlet/.ssh && chmod 700 /home/hamlet/.ssh && chmod 600 /home/hamlet/.ssh/authorized_keys
```

If your provider didn't install your SSH key, run `ssh-keygen -t ed25519` on **your own computer** first, then `ssh-copy-id hamlet@SERVER_IP`.

Check that `ssh hamlet@SERVER_IP` works in a **second terminal** before you lock down SSH:

```bash
sudo sed -i 's/^#\?PasswordAuthentication .*/PasswordAuthentication no/; s/^#\?PermitRootLogin .*/PermitRootLogin no/' /etc/ssh/sshd_config
sudo systemctl restart ssh
```

## 2. Firewall and automatic security updates

```bash
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw allow 443/udp     # HTTP/3
sudo ufw enable
sudo apt update && sudo apt install -y unattended-upgrades
sudo dpkg-reconfigure -plow unattended-upgrades
```

Docker publishes ports through its own iptables rules, which bypass ufw. Only Caddy publishes ports (80 and 443), so nothing else is reachable from outside.

## 3. Install Docker

```bash
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker hamlet
exit                      # log out and back in so the group change applies
docker run --rm hello-world
```

## 4. DNS

At your domain registrar or DNS host, create an **A record** (for example `hamlet.example.com`) pointing to the server's IPv4 address. If the server has IPv6, add an **AAAA** record too. Wait until `dig +short hamlet.example.com` returns the server's IP. Caddy can only get a certificate once DNS resolves.

## 5. Get the code and create `.env`

```bash
git clone <your repo url> ~/auto_ai     # or copy it over with rsync/scp
cd ~/auto_ai
cp .env.example .env
echo "ADMIN_TOKEN=$(openssl rand -hex 32)" >> .env
echo "DOMAIN=hamlet.example.com" >> .env
echo "PUBLIC_BASE_URL=https://hamlet.example.com" >> .env
nano .env       # add ANTHROPIC_API_KEY, GUMROAD_TOKEN, GITHUB_TOKEN/GITHUB_REPO, wallet settings
chmod 600 .env
ln -s ../.env deploy/.env   # docker compose reads DOMAIN from deploy/.env
```

- `ADMIN_TOKEN` protects the keeper's desk (`/admin.html`). In production the server **refuses to start** if the token is missing or shorter than 24 characters. Save it in your password manager.
- `PUBLIC_BASE_URL` lets Gumroad fetch cover images for art products.
- Without `ANTHROPIC_API_KEY` the being runs on the free mock brain. That's a safe way to check the deployment first.
- `TZ` is the island's time zone (default `America/Los_Angeles`, set in the Dockerfile and `.env.example`). The daily cap resets, the digest's day ends, the sky turns dark and the Sunday look-back happens on its clock. The server prints it at startup: `[server] time zone: …`.

## 6. Start it

```bash
cd ~/auto_ai/deploy
mkdir -p backups && sudo chown 1000:1000 backups   # the container's user (uid 1000) writes backups here
docker compose up -d --build
docker compose ps                    # hamlet should show "healthy"
docker compose logs -f hamlet        # the world's log (Ctrl-C to stop following)
docker compose logs -f caddy         # certificate issuance, requests
```

Open `https://hamlet.example.com` for the world and `https://hamlet.example.com/admin.html` for the keeper's desk.

## 7. Updating

```bash
cd ~/auto_ai && git pull
cd deploy && ./backup.sh && docker compose up -d --build
docker image prune -f
docker builder prune -f --max-used-space 1gb
```

The world's state lives in the `hamlet-data` volume, so rebuilding the container keeps it. Every build also adds to Docker's build cache, which nothing else clears: the last line keeps its newest 1 GB. `deploy/deploy.sh` does this after each build.

## 8. Backups

`backup.sh` makes a consistent, integrity-checked copy of the SQLite database while the server keeps running. It writes it to `deploy/backups/` and keeps the latest 14. Run it daily with cron (`crontab -e`):

```
17 4 * * * /home/hamlet/auto_ai/deploy/backup.sh >> /home/hamlet/hamlet-backup.log 2>&1
```

Keep copies off the server too: a backup that exists only on the same disk won't survive losing the server. `deploy/pull-backups.sh hamlet@SERVER_IP` copies new backups to `~/hamlet-backups/` on your own computer (it needs `rsync` on both ends: `sudo apt install rsync`) and logs to `~/hamlet-backups/pull.log`. A `WARNING` line there means the server's nightly backups have stopped. If `~/hamlet-backups/post-pull.sh` exists and is executable, it runs after any pull that brought new copies (for example, to refresh a local analytics warehouse); its result is logged to `pull.log`.

To run it automatically on a Windows computer with WSL (every 6 hours, at logon, on unlocking the screen after sleep or hibernation, and catching up after the computer was off), run once from WSL:

```bash
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$(wslpath -w deploy/schedule-pull-backups.ps1)" \
  -Distro Ubuntu -User "$USER" -Script "$PWD/deploy/pull-backups.sh" -Remote hamlet@SERVER_IP
```

The server keeps 14 nightly backups, so as long as this computer is on at least once every two weeks, no backup is missed. On Linux or macOS, a daily cron entry running `pull-backups.sh` does the same job.

### Restoring

Each backup is a single, self-contained SQLite file (no `-wal` or `-shm` beside it). To restore one kept only on your own computer, copy it up first: `scp ~/hamlet-backups/world-….db hamlet@SERVER_IP:auto_ai/deploy/backups/`. Then, on the server:

```bash
cd ~/auto_ai/deploy
docker compose stop hamlet
docker compose cp backups/world-YYYY-MM-DD_HH-MM-SS.db hamlet:/app/data/world.db
docker compose run --rm --no-deps --user root --entrypoint sh hamlet -c 'rm -f /app/data/world.db-wal /app/data/world.db-shm; chown node:node /app/data/world.db'
docker compose start hamlet
```

`docker compose cp` leaves the copied file owned by root, and the app runs as `node`, so the `chown` gives the world back to the app.

The `rm` matters: the `-wal` and `-shm` files belong to the world being replaced, and SQLite would replay them onto the backup. CI drills the file steps on every pull request (`tests/restore.test.ts`): copying the backup over `world.db`, then removing `-wal` and `-shm`. It doesn't run the `docker compose` commands. It takes a backup with `backup.mjs` from a running world, restores it this way over a stale world, and checks that the island boots with the same tables and public pages. It also restores a simulated world from before the memory index (#171), whose index is rebuilt on start.

## 9. Health check and uptime alerts

`GET /healthz` says whether the server is up, whether the database answers and how long ago the brain loop last ticked (`loopAgeS`). It also says whether the being is `asleep` or `hibernating`; resting is healthy. `thinking` says whether its model calls work: a loop can keep ticking while every call fails, as it did for a day in December 2026 when the API key was refused. It answers 503 if the database fails, the loop hasn't ticked for 20 minutes, or every model call has failed for 15 minutes (`thinking: "failing"`, with `failingForS`; the server log says why, and the keeper's ntfy alert names the kind). That is longer if `ANTHROPIC_TIMEOUT_S` or `ANTHROPIC_MAX_RETRIES` are raised: it allows one step three model calls that each time out on every attempt. It makes no model call and shows nothing private.

The `uptime` workflow (`.github/workflows/uptime.yml`) checks it every 15 minutes (GitHub often runs scheduled workflows late, so expect gaps). Two failures in a row, 2 minutes apart, open one `site-down` issue (or add a comment to the open one), and the first healthy check closes it. It uses only the workflow's own `GITHUB_TOKEN`. Run it by hand from the Actions tab (**Run workflow**) to check now. The schedule is the `cron` line: on a public repository it costs nothing; on a private one each run bills at least a minute of Actions time, so go back to hourly there.

## 10. Rolling back

`deploy/deploy.sh` and `deploy/rollback.sh` find the server from a line `DEPLOY_HOST=user@server-address` in your own `.env` (or `DEPLOY_HOST` in the environment). The address is kept out of the repo, and only that one line of `.env` is read.

Before each build, `deploy/deploy.sh` tags the image that was running with its commit (`hamlet:<commit>`) and keeps the last 3. If a deploy misbehaves, go back from your own computer, in the repo:

```bash
./deploy/rollback.sh                 # the newest kept image that isn't running
./deploy/rollback.sh 1a2b3c4d5e6f    # or a given commit (a prefix is enough)
```

It lists the kept images, keeps the running one too (so you can roll forward again with `./deploy/rollback.sh <its commit>`), restarts on the chosen image and waits until the site reports that version, as `deploy.sh` does. The world's database is left as it is. An older version usually opens a newer world fine; if it doesn't, put back the backup `deploy.sh` took as well (below).

To put the world back as well, add `--restore-db` with a backup's name from `deploy/backups/` on the server. `deploy.sh` prints the one it took before deploying (`[backup] wrote /app/backups/world-….db`):

```bash
./deploy/rollback.sh --restore-db world-2026-12-01_04-17-02.db              # this version, earlier world
./deploy/rollback.sh 1a2b3c4d5e6f --restore-db world-2026-12-01_04-17-02.db # both
```

It asks you to type `restore` first, because everything since that backup is lost from the island (works, memories, wallet entries, posts it knows about). It takes a fresh backup of the world as it is now and stops if that fails, so it never replaces a world it couldn't save. If the container is down, that backup can't run: restore by hand with section 8. Once the app is stopped, it also copies the world's own files to `deploy/backups/pre-restore-<time>/`, then follows the restore steps in section 8. The nightly backup's clean-up leaves those folders alone, so delete old ones by hand.

## Phone alerts (optional)

Get a notification on your phone when something needs you: a release waiting for approval, a sale or tip,
a low wallet or a monthly top-up due, a failed post. It uses ntfy (free, no account needed).

1. Install the **ntfy** app (Android / iOS) and tap **+** → subscribe to a topic. Use a long random name such as
   `murmel-` plus the output of `openssl rand -hex 12`. Anyone who knows the name can read it, so treat it like a password.
2. Add `NTFY_TOPIC=that-name` to `~/auto_ai/.env` and run `docker compose up -d --force-recreate hamlet`.
3. On the keeper's desk, press **Send test alert**.

## Social accounts (optional)

The being can have its own Bluesky and Mastodon accounts. You create them (sign-ups need a human), and you
remain responsible for what it posts, so keep every profile clearly marked as an AI.

1. **Bluesky**: sign up at bsky.app with the bot's email. In the bio, say it is an AI, e.g.
   "🤖 An AI that lives on its own island · run by a human keeper", and link the world. Then go to
   Settings → Privacy and security → App passwords → Add, and copy the app password.
2. **Mastodon**: pick an instance whose rules allow bot accounts (read its About page first). Sign up, tick
   **"This is an automated account"** under Edit profile, and add the same bio. Then go to Preferences → Development →
   New application, with scopes `read:accounts read:notifications write:statuses write:media`, and copy the access token.
3. On the server, add to `~/auto_ai/.env` (mode 600), then `docker compose up -d`:
   ```
   BLUESKY_HANDLE=yourbot.bsky.social
   BLUESKY_APP_PASSWORD=xxxx-xxxx-xxxx-xxxx
   MASTODON_URL=https://your.instance
   MASTODON_TOKEN=...
   ```
4. The logs show `[server] social: bluesky (@…), mastodon`. The keeper's desk lists every post, with **Delete**
   and **Pause all posting**. Revoking the app password or token stops it at the platform too.
5. **Another being's accounts (Ilo, #266)**: make it its own accounts the same way, with its own name and the same AI
   labelling, then add them under its prefix and restart:
   ```
   BEING_NEIGHBOUR_BLUESKY_HANDLE=ilo.bsky.social
   BEING_NEIGHBOUR_BLUESKY_APP_PASSWORD=xxxx-xxxx-xxxx-xxxx
   ```
   Nothing falls back to Murmel's settings, and an account set for two beings is left off the second. The logs show
   `[server] social (neighbour): bluesky (@…)`. Its posts and mentions show on the desk marked with its name, under the
   same rules and limits (counted per account), and **Pause all posting** pauses every being. Its page on the site
   gets a Posts tab and follow links.

## Raspberry Pi

The same compose file works on a 64-bit Raspberry Pi OS (arm64), Pi 4 or 5 with at least 2 GB of RAM. Install Docker the same way and run `docker compose up -d --build`. The build stage includes compilers in case a native module has no prebuilt arm64 binary, so the first build can take several minutes. On a home connection, forward ports 80 and 443 on your router to the Pi. Use a dynamic-DNS name if your IP changes, or put the Pi behind a tunnel such as Cloudflare Tunnel instead of opening ports.

## Notes

- Visitor rate limits key off the client IP. Caddy sets `X-Forwarded-For` to the real client address, and the app container isn't reachable except through Caddy.
- Logs are capped at 5 × 10 MB per container.
- Also set a **monthly spend limit** in the Anthropic console as a backstop to the in-app wallet caps.
