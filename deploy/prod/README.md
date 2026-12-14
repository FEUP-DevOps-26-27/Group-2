# Production deployment

Our subsystem runs on one AWS EC2 instance (Free plan account, region `eu-north-1`, the same as Group 4)
with Docker Compose. Caddy serves it over HTTPS at `https://<G2_DOMAIN>`, the base URL Group 4's Gateway
forwards to (`g2Url`). Group 4 provides the broker (Amazon MQ) and the tokens (Users).

**Why a VM with Compose.** The event worker (outbox relay, BookingCancelled consumer, "Event Ends" job) must
run all the time, and Group 4 expects one base URL for both services. Free plans of PaaS hosts (Render,
Railway, Koyeb) sleep idle services (the first request after a pause would exceed the Gateway's 30 s
timeout), charge for background workers, or expire free databases. One instance runs the same Compose setup
as locally, always on, with the data in named volumes; it is paid from the AWS Free plan credits (about
$13/month for `t3.micro`, 20 GB and a public IPv4), and the account cannot be charged beyond them.

| File                           | What                                                                        |
| ------------------------------ | --------------------------------------------------------------------------- |
| `compose.yaml`                 | the services, their databases, the edge and Caddy; only 80 and 443 open     |
| `Caddyfile`                    | HTTPS (Let's Encrypt, renewed by Caddy) in front of the edge                |
| `.env.example`                 | every variable; the real `.env` exists only on the instance                 |
| `.github/workflows/deploy.yml` | deploys every green CI run on `main` (or by hand); checks the config on PRs |

## 1. The instance (once)

In the EC2 console, region `eu-north-1`, **Launch instance**:

- Ubuntu Server 24.04 LTS, type `t3.micro` (Free Tier eligible), 20 GB gp3 disk.
- A new key pair (RSA, `.pem`), kept outside the repository, e.g. `~/.ssh/group2.pem` (`chmod 400`).
- Security group: SSH (22), HTTP (80) and HTTPS (443) from anywhere. SSH must accept GitHub's runners,
  whose addresses change; it accepts only the key (Ubuntu's images disable passwords).
- Keep the automatically assigned public IP. An Elastic IP costs money even when unused.

Then `G2_DOMAIN` is the IP with dashes plus `.sslip.io` (203.0.113.10 → `203-0-113-10.sslip.io`).

On the instance (`ssh -i ~/.ssh/group2.pem ubuntu@<ip>`): Docker and 2 GB of swap (the image build needs
more than 1 GB of memory), then log out so the `docker` group applies:

```bash
sudo apt-get update && sudo apt-get install -y docker.io docker-compose-v2 docker-buildx
sudo usermod -aG docker ubuntu
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

The production variables, also once (see `.env.example` for each one):

```bash
mkdir -p group2/deploy/prod && nano group2/deploy/prod/.env
```

## 2. GitHub (once)

Settings → Secrets and variables → Actions:

| Kind     | Name                 | Value                                         |
| -------- | -------------------- | --------------------------------------------- |
| Secret   | `DEPLOY_HOST`        | the public IP                                 |
| Secret   | `DEPLOY_SSH_KEY`     | the whole `.pem` file                         |
| Secret   | `DEPLOY_KNOWN_HOSTS` | output of `ssh-keyscan -t ed25519 <ip>`       |
| Variable | `DEPLOY_DOMAIN`      | the `G2_DOMAIN`, e.g. `203-0-113-10.sslip.io` |

## 3. Deploy

Every push to `main` whose CI run passes is deployed by `.github/workflows/deploy.yml`: it sends the tested
commit over SSH (`git archive`, so only committed files; the `.env` on the instance is kept), builds the images one at a
time (they do not fit in 1 GB of memory in parallel), runs `docker compose -f deploy/prod/compose.yaml up -d --wait`
there, and checks
`https://<G2_DOMAIN>/events`. Actions → Deploy → **Run workflow** deploys `main` by hand.

By hand from your clone, the same thing:

```bash
git archive main | ssh -i ~/.ssh/group2.pem ubuntu@<ip> 'mkdir -p group2 && tar -x -C group2'
ssh -i ~/.ssh/group2.pem ubuntu@<ip> 'cd group2 && C="docker compose -f deploy/prod/compose.yaml" && for s in $($C config --services); do $C build "$s" || exit 1; done && $C up -d --wait'
```

The databases and the certificates live in named volumes: a deploy or a reboot keeps them
(`restart: unless-stopped`). After changing only `.env`, `docker compose -f deploy/prod/compose.yaml up -d`
on the instance applies it. Logs: `docker compose -f deploy/prod/compose.yaml logs -f event-api`.

## 4. When grading is over

Terminate the instance (stopping it still bills the disk), and delete the `DEPLOY_*` secrets.
