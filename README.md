# HexGL: Cluster Cup

A remix of [HexGL](https://github.com/BKcore/HexGL), the futuristic WebGL racing game, packaged as a
Helm chart and deployed with Plural:

- **Global leaderboard.** Enter a callsign, finish 3 laps, and your best time is ranked against every racer (Redis).
- **AI race commentator.** Claude on Amazon Bedrock writes one line about your race. If the model is
  unavailable, slow or over budget, the api serves a prewritten line, so the game never breaks.
- **Pod badge.** The bottom-left corner shows which game pod and api pod served you. Refresh to see load balancing.

```
browser ──> Service (LoadBalancer) ──> game pods: nginx, static HexGL ──/api/──> api pods: Node ──> Redis
                                                                                      └──> Amazon Bedrock
```

| Folder | What's in it |
|---|---|
| `game/` | HexGL static files (`public/`), the Cluster Cup additions (`public/plural/`), nginx config, Dockerfile |
| `api/` | Leaderboard + commentator API (Express), tests, Dockerfile |
| `chart/` | Helm chart: game, api, Redis, HPAs, PDBs, NetworkPolicies, optional Ingress and ServiceMonitor, `helm test` |
| `plural/` | `GitRepository` and `ServiceDeployment` for Plural CD |
| `.github/workflows/ci.yml` | Tests, `helm lint`, builds both images to GHCR, bumps the image tag in the chart |

## Run locally

```bash
docker compose up --build        # http://localhost:8080
cd api && npm install && npm test
```

To try the live commentator locally, export AWS credentials that can call Bedrock, then
`AI_ENABLED=true docker compose up --build`.

## Deploy with Plural

1. **Push this repo to GitHub.** The workflow builds `ghcr.io/<owner>/hexgl-plural-game` and
   `ghcr.io/<owner>/hexgl-plural-api`, then commits the new `sha-…` tag into `chart/values.yaml`.
2. **Let the cluster pull the images.** GHCR packages start private. Either make both packages public
   (GitHub > Packages > package settings), or create a pull secret and set `imagePullSecrets`.
3. **Register the repo and the service.** Fill in `CHANGE_ME` in `plural/gitrepository.yaml` and
   `plural/servicedeployment.yaml` (repo URL, cluster name), then commit both to the repo Plural watches
   for bootstrap resources, or `kubectl apply` them on the management cluster.
4. **Give the api access to Bedrock** (optional; without it you get prewritten lines). Associate an IAM role
   that can invoke the model with the `hexgl-plural-api` service account using EKS Pod Identity, or set the
   IRSA annotation in `serviceAccount.annotations`. As a last resort, put keys in a Secret and set
   `ai.existingSecret`. Never commit credentials.
5. **Play.** `kubectl get svc -n hexgl hexgl-plural` shows the load balancer address.
   Check it with `helm test hexgl-plural -n hexgl` or `kubectl get pods,hpa -n hexgl`.

### Useful values

| Value | Default | Notes |
|---|---|---|
| `game.title` / `game.subtitle` | `HexGL` / `Cluster Cup` | Shown on the title screen; served to the browser via `/config.js` |
| `ai.enabled`, `ai.region`, `ai.modelId` | `true`, `us-west-2`, `anthropic.claude-opus-5-5` | Use any Claude model ID enabled in your Bedrock region |
| `ai.callsPerMinute` | `30` | Per api pod. Beyond this, prewritten lines are served (cost guard) |
| `service.type` | `LoadBalancer` | Set `ClusterIP` and `ingress.enabled=true` to use an ingress controller |
| `redis.persistence.enabled` | `false` | Turn on to keep the leaderboard across Redis restarts |
| `redis.enabled=false` + `externalRedis.host` | | Use ElastiCache or another managed Redis |
| `serviceMonitor.enabled` | `false` | Needs the Prometheus Operator CRDs |

## Production checklist (what the chart does)

- **Secrets:** Bedrock access through the pod's IAM role; no keys in the image, browser or git. Optional Redis password from a Secret.
- **Scaling:** game and api are stateless and autoscale on CPU (HPA, 2 to 6 and 2 to 5 pods); state lives in Redis.
  PodDisruptionBudgets and topology spread keep pods available during node drains.
- **Observability:** the api exposes Prometheus metrics on `/metrics`: request latency, scores submitted and rejected,
  commentary served (`source="ai"` vs `"fallback"`), Bedrock latency and token counts. Logs are JSON lines.
- **Safety:** non-root containers, read-only root filesystems, all capabilities dropped. NetworkPolicies let only game pods reach
  the api and only api pods reach Redis. The api validates every score (lap times must add up), rate-limits writes,
  caps model calls per minute, and only numbers (never player text) go into the model prompt.
- **Rollouts:** readiness/liveness/startup probes, rolling updates with no unavailable pods, graceful shutdown on SIGTERM.

## Credits and licence

HexGL is by Thibaut Despoulain ([BKcore/HexGL](https://github.com/BKcore/HexGL)); see `LICENSE-HexGL` and
`README-HexGL.md`. The repo is MIT licensed, but some core game files under `game/public/bkcore/hexgl/` carry a
Creative Commons Attribution-NonCommercial 3.0 header, so keep this project non-commercial and keep the credits.
Ship model by Charnel, track texture by Nobiax (see the in-game Credits).
