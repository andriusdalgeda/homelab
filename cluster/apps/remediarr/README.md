# Remediarr

Flux deploys [Remediarr](https://github.com/sbcrumb/remediarr/tree/v0.3.0)
in the `remediarr` namespace. It connects to Seerr at
`http://seerr.seerr.svc.cluster.local:3500` and receives webhooks through
`https://remediarr.andriusdalgeda.com/webhook/jellyseerr`.

Remediarr is a webhook API, not a dashboard. With `ISSUE_TYPE_AS_BUCKET=true`,
the selected Seerr issue type determines the action without comment keywords:
Audio, Video, and Subtitle issues delete the reported file and trigger a new
search; Other issues trigger a search without deleting the file.
Import confirmation and blocklisting retain their upstream defaults (disabled).
One replica with the `Recreate` strategy keeps webhook cooldowns in one process;
its in-memory state resets on restart. No persistent storage is required.

## Key Vault

Populate these plain-text secrets in the existing Azure Key Vault before
deploying. External Secrets uses the `azure` ClusterSecretStore to create
`remediarr/remediarr-credentials`.

| Key Vault name | Container variable | Value |
| --- | --- | --- |
| `SONARR-URL` | `SONARR_URL` | Sonarr base URL reachable from the cluster, including scheme, port, and any URL base. |
| `SONARR-API-KEY` | `SONARR_API_KEY` | Sonarr API key from Settings -> General -> Security. |
| `RADARR-URL` | `RADARR_URL` | Radarr base URL reachable from the cluster, including scheme, port, and any URL base. |
| `RADARR-API-KEY` | `RADARR_API_KEY` | Radarr API key from Settings -> General -> Security. |
| `SEERR-API-KEY` | `SEERR_API_KEY` | Existing Seerr API key from Settings -> General. |
| `REMEDIARR-WEBHOOK-TOKEN` | `WEBHOOK_HEADER_VALUE` | A unique, nonempty token, for example generated with `openssl rand -hex 32`. |

Use the Sonarr/Radarr addresses reachable by pods, not `localhost`. The URLs
and keys must refer to the same services configured in Seerr. This configuration
assumes one Sonarr and one Radarr instance.

The webhook token is required because the API is exposed through Cloudflare.
Remediarr checks it in the `Authorization` header. Keep the token nonempty:
upstream disables header authentication when the configured value is empty.

## Cloudflare and Seerr

1. Create a proxied Cloudflare DNS CNAME for `remediarr.andriusdalgeda.com`
   pointing to the same `<tunnel-id>.cfargotunnel.com` target as the existing
   `seerr.andriusdalgeda.com` record, unless an existing wildcard already covers
   it. The repository adds the tunnel ingress rule and bumps the cloudflared
   deployment annotation to reload its configuration. DNS records are managed
   outside this repository.
2. Push/merge the manifests to the `main` branch watched by Flux and allow the
   namespace, ExternalSecret, deployment, and tunnel rollout to reconcile.
3. In Seerr -> Settings -> Notifications -> Webhook, enable the agent and set:
   - Webhook URL: `https://remediarr.andriusdalgeda.com/webhook/jellyseerr`
   - Authorization Header: the exact value of `REMEDIARR-WEBHOOK-TOKEN`.
     Do not add a `Bearer ` prefix unless it is also part of the stored value.
   - Notification Types: **Issue Reported** only.
   - JSON Payload: paste the contents of [seerr-webhook.json](seerr-webhook.json).
4. Save and use Seerr's Test button to check delivery. If Cloudflare Access is
   applied to this hostname, its policy must permit this machine-to-machine
   webhook request without an interactive login.

Seerr's outbound rules (`apps/seerr/networkpolicy.yaml`) don't include Remediarr,
so its webhook must use the public hostname. Remediarr is allowed to reach Seerr's
internal Service. The `/webhook/jellyseerr` path is also correct for Seerr.

## Verification

```bash
kubectl -n remediarr get externalsecret remediarr-credentials
kubectl -n remediarr rollout status deployment/remediarr
kubectl -n cloudflared rollout status deployment/cloudflared
curl --fail https://remediarr.andriusdalgeda.com/health
curl --fail https://remediarr.andriusdalgeda.com/health/detailed
```

`/health` only checks the application process. Check the JSON returned by
`/health/detailed` for successful Sonarr/Radarr connections; a degraded result
can still return HTTP 200. It does not check the Seerr API key. Seerr's Test
button checks webhook delivery without reporting a real media issue; verify
the Seerr API connection separately before relying on automatic remediation.

External Secrets refreshes hourly. After changing Key Vault values, wait for
the secret to sync and run `kubectl -n remediarr rollout restart deployment/remediarr`
so the process reads the updated environment. If the webhook token changes,
update Seerr's Authorization Header to match.
