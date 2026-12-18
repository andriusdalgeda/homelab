# Cluster Secrets

This cluster uses a small set of manually created bootstrap secrets, then
External Secrets pulls the rest from Azure Key Vault through the
`azure` `ClusterSecretStore`.

Store Azure Key Vault values as plain text unless a tool explicitly says
otherwise. Kubernetes and External Secrets handle Kubernetes Secret encoding.

## Bootstrap Secrets

These secrets must exist before the cluster can fully reconcile.

| Kubernetes secret | Namespace | Keys | Where to get it |
| --- | --- | --- | --- |
| `flux-system` | `flux-system` | Flux Git SSH identity keys | Created by `flux bootstrap github` or equivalent Flux bootstrap command. This is the deploy key Flux uses to read this Git repository. |
| `azure-keyvault-config` | `flux-system` | `AZURE_TENANT_ID`, `AZURE_KEYVAULT_URL` | `AZURE_TENANT_ID` comes from Microsoft Entra ID tenant properties. `AZURE_KEYVAULT_URL` comes from the Azure Key Vault overview page, for example `https://my-vault.vault.azure.net/`. |
| `azure-secret-sp` | `external-secrets` | `ClientID`, `ClientSecret` | Create an Entra ID app registration/service principal for External Secrets. `ClientID` is the application/client ID. `ClientSecret` is a client secret generated under Certificates & secrets. Grant this identity permission to read secrets from the Key Vault. |

Example bootstrap commands:

```bash
kubectl create secret generic azure-keyvault-config \
  -n flux-system \
  --from-literal=AZURE_TENANT_ID="<tenant-id>" \
  --from-literal=AZURE_KEYVAULT_URL="https://<vault-name>.vault.azure.net/"

kubectl create secret generic azure-secret-sp \
  -n external-secrets \
  --from-literal=ClientID="<app-client-id>" \
  --from-literal=ClientSecret="<app-client-secret>"
```

## Azure Key Vault Secrets

These values are pulled from Azure Key Vault by `ExternalSecret` resources.

| Key Vault secret | Kubernetes target | Used by | Where to get it |
| --- | --- | --- | --- |
| `ACR-LOGIN-SERVER` | `azdo-agent/acr-pull-secret`, `flux-system/azdo-image-repository` | ACR image pulls and Flux image repository substitution | Azure Container Registry overview page. Example: `myregistry.azurecr.io`. |
| `ACR-CLIENT-ID` | `azdo-agent/acr-pull-secret` | ACR pull authentication | Client ID of a service principal with `AcrPull` on the registry. |
| `ACR-CLIENT-SECRET` | `azdo-agent/acr-pull-secret` | ACR pull authentication | Client secret for the same `AcrPull` service principal. |
| `AZP-URL` | `azdo-agent/azdo-agent-credentials` | Azure DevOps agent and KEDA scaler auth | Azure DevOps organization URL, for example `https://dev.azure.com/<org>`. Use organization-level URL, not project URL. |
| `AZP-TOKEN` | `azdo-agent/azdo-agent-credentials` | Azure DevOps agent registration and KEDA queue checks | Azure DevOps PAT with `Agent Pools: Read & manage`. Store the plain PAT value. |
| `AZP-POOL` | `azdo-agent/azdo-agent-credentials`, `flux-system/azdo-image-repository` | Azure DevOps agent pool and Flux substitution | Azure DevOps pool name from Organization settings -> Agent pools. |
| `GRAFANA-ADMIN-USER` | `monitoring/grafana-admin-credentials` | Grafana admin login | Choose the admin username you want Grafana to use. |
| `GRAFANA-ADMIN-PASSWORD` | `monitoring/grafana-admin-credentials` | Grafana admin login | Generate a strong password and store it in Key Vault. |
| `PROXMOX-PVE-EXPORTER-CONFIG` | `monitoring/pve-exporter-config` | Proxmox API credentials for the PVE exporter | A single-line YAML configuration containing a read-only Proxmox API token. |
| `PROXMOX-PROMETHEUS-SCRAPE-CONFIG` | `monitoring/prometheus-additional-scrape-configs` | Prometheus PVE scrape job | A single-line YAML configuration naming every Proxmox API endpoint. |
| `TUNNEL-TOKEN` | `cloudflared/cloudflared-secret` | Cloudflare Tunnel | Cloudflare Zero Trust dashboard -> Networks -> Tunnels -> tunnel token. |
| `SONARR-URL` | `remediarr/remediarr-credentials` | Remediarr Sonarr connection | Full Sonarr base URL reachable from the cluster, including scheme, port, and URL base if configured. |
| `SONARR-API-KEY` | `remediarr/remediarr-credentials` | Remediarr Sonarr API | Sonarr -> Settings -> General -> Security -> API Key. |
| `RADARR-URL` | `remediarr/remediarr-credentials` | Remediarr Radarr connection | Full Radarr base URL reachable from the cluster, including scheme, port, and URL base if configured. |
| `RADARR-API-KEY` | `remediarr/remediarr-credentials` | Remediarr Radarr API | Radarr -> Settings -> General -> Security -> API Key. |
| `SEERR-API-KEY` | `remediarr/remediarr-credentials` | Remediarr Seerr API | Seerr -> Settings -> General -> API Key. Seerr's URL is set to the internal cluster Service in the deployment. |
| `REMEDIARR-WEBHOOK-TOKEN` | `remediarr/remediarr-credentials` | Remediarr webhook authentication | Generate a unique, nonempty token (for example with `openssl rand -hex 32`). Use the identical value in Seerr's webhook Authorization Header field. See [Remediarr setup](apps/remediarr/README.md). |
| `GIT-TOKEN` | `obsidian/git-credentials` | Obsidian Git backup/restore jobs | Git provider PAT with access to the Obsidian backup repository. |
| `LINKWARDEN-NEXTAUTH-SECRET` | `linkwarden/linkwarden-credentials` | Linkwarden session signing | Generate a unique, high-entropy secret. |
| `LINKWARDEN-POSTGRES-PASSWORD` | `linkwarden/linkwarden-credentials` | Linkwarden PostgreSQL | Generate a URL-safe, high-entropy password. |
| `LINKWARDEN-MEILI-MASTER-KEY` | `linkwarden/linkwarden-credentials` | Linkwarden Meilisearch | Generate a unique, high-entropy secret. |
| `LINKWARDEN-API-KEY` | `glance/glance-linkwarden` | Glance Linkwarden widget | Create an API key in Linkwarden after the first user is set up. |
| `TAILSCALE-OAUTH-CLIENT-ID` | `tailscale/tailscale-operator-oauth` | Tailscale Kubernetes Operator | Tailscale admin console -> Settings -> OAuth clients. Create an OAuth client with write scopes for `General/Services`, `Devices/Core`, and `Keys/Auth Keys`, tagged as `tag:k8s-operator`. |
| `TAILSCALE-OAUTH-CLIENT-SECRET` | `tailscale/tailscale-operator-oauth` | Tailscale Kubernetes Operator | Client secret for the same Tailscale OAuth client. Store the plain secret value. |
| `UPTIME-KUMA-AZDO-PUSH-URL` | `azdo-agent/azdo-agent-monitoring` | Uptime Kuma push monitor for Azure DevOps agent health | Create a Push monitor in Uptime Kuma and store its full internal push URL, for example `http://uptime-kuma.uptime-kuma.svc.cluster.local:3001/api/push/<token>`. |
| `SUBSCRIPTION-ID` | `velero/cloud-credentials`, `velero/velero-helm-values` | Velero Azure backup storage | Azure subscription ID containing the Velero backup resources. |
| `TENANT-ID` | `velero/cloud-credentials` | Velero Azure auth | Microsoft Entra tenant ID for the Velero service principal. |
| `VELERO-CLIENT-ID` | `velero/cloud-credentials` | Velero Azure auth | Client ID of the Velero service principal. |
| `VELERO-CLIENT-SECRET` | `velero/cloud-credentials` | Velero Azure auth | Client secret for the Velero service principal. |
| `VELERO-BACKUP-RESOURCE-GROUP` | `velero/cloud-credentials`, `velero/velero-helm-values` | Velero backup location | Azure resource group containing the Velero storage account. |
| `VELERO-STORAGE-ACCOUNT` | `velero/velero-helm-values` | Velero backup location | Azure Storage Account name used for Velero backups. |
| `VELERO-BLOB-CONTAINER` | `velero/velero-helm-values` | Velero backup location | Blob container name inside the Velero storage account. |

## Generated Kubernetes Secrets

External Secrets creates these Kubernetes Secrets from the Key Vault values:

| Kubernetes secret | Namespace | Keys | Created by |
| --- | --- | --- | --- |
| `acr-pull-secret` | `azdo-agent` | `.dockerconfigjson` | `cluster/apps/azdo-agent/secrets/acr.yaml` |
| `azdo-agent-credentials` | `azdo-agent` | `AZP-URL`, `AZP-TOKEN`, `AZP-POOL` | `cluster/apps/azdo-agent/secrets/azdo.yaml` |
| `azdo-agent-monitoring` | `azdo-agent` | `KUMA-PUSH-URL` | `cluster/apps/azdo-agent/secrets/monitoring.yaml` |
| `azdo-image-repository` | `flux-system` | `IMAGE_REPO`, `AZP_POOL` | `cluster/infrastructure/external-secrets-resources/azdo-image-repository.yaml` |
| `cloudflared-secret` | `cloudflared` | `TUNNEL-TOKEN` | `cluster/apps/cloudflared/secrets/tunnel.yaml` |
| `remediarr-credentials` | `remediarr` | `SONARR_URL`, `SONARR_API_KEY`, `RADARR_URL`, `RADARR_API_KEY`, `SEERR_API_KEY`, `WEBHOOK_HEADER_VALUE` | `cluster/apps/remediarr/secrets/credentials.yaml` |
| `git-credentials` | `obsidian` | `GIT-TOKEN` | `cluster/apps/obsidian/secrets/git.yaml` |
| `linkwarden-credentials` | `linkwarden` | `NEXTAUTH_SECRET`, `POSTGRES_PASSWORD`, `MEILI_MASTER_KEY` | `cluster/apps/linkwarden/secrets/credentials.yaml` |
| `glance-linkwarden` | `glance` | `LINKWARDEN_API_KEY` | `cluster/apps/glance/secrets/linkwarden.yaml` |
| `grafana-admin-credentials` | `monitoring` | `admin-user`, `admin-password` | `cluster/infrastructure/monitoring/secrets/grafana.yaml` |
| `pve-exporter-config` | `monitoring` | `pve.yml` | `cluster/infrastructure/monitoring/secrets/pve-exporter.yaml` |
| `prometheus-additional-scrape-configs` | `monitoring` | `pve.yaml` | `cluster/infrastructure/monitoring/secrets/pve-exporter.yaml` |
| `tailscale-operator-oauth` | `tailscale` | `clientId`, `clientSecret` | `cluster/infrastructure/tailscale/secrets/oauth.yaml` |
| `cloud-credentials` | `velero` | `cloud` | `cluster/infrastructure/velero/secrets/velero.yaml` |
| `velero-helm-values` | `velero` | `values.yaml` | `cluster/infrastructure/velero/secrets/velero.yaml` |

## Proxmox Monitoring Configuration

Create a read-only `prometheus@pve` API token with the `PVEAuditor` role at
`/`. Azure Portal's manual secret editor can flatten pasted line breaks, so use
the single-line YAML (flow-style) values below. Do not paste Markdown fences,
`pve.yml:` / `pve.yaml:` headings, or literal `\\n` characters. Create a new
version of each Key Vault secret and replace the token and Proxmox addresses.

`PROXMOX-PVE-EXPORTER-CONFIG` is the single-line equivalent of a normal
`pve.yml` file:

```yaml
default: {user: prometheus@pve, token_name: prometheus, token_value: "<Proxmox API token secret>", verify_ssl: true}
```

If Proxmox uses a self-signed certificate, set `verify_ssl: false` until the
exporter trusts its issuing CA.

`PROXMOX-PROMETHEUS-SCRAPE-CONFIG` below is for a two-node cluster. It collects
shared metrics from one cluster node and node-specific metrics from both nodes,
avoiding duplicate cluster-wide collection:

```yaml
[{job_name: pve-cluster, scrape_interval: 60s, scrape_timeout: 30s, metrics_path: /pve, params: {module: [default], cluster: ['1'], node: ['0']}, static_configs: [{targets: [pve-01.example.internal]}], relabel_configs: [{source_labels: [__address__], target_label: __param_target}, {source_labels: [__param_target], target_label: instance}, {target_label: __address__, replacement: "pve-exporter.monitoring.svc.cluster.local:9221"}]}, {job_name: pve-node, scrape_interval: 60s, scrape_timeout: 30s, metrics_path: /pve, params: {module: [default], cluster: ['0'], node: ['1']}, static_configs: [{targets: [pve-01.example.internal, pve-02.example.internal]}], relabel_configs: [{source_labels: [__address__], target_label: __param_target}, {source_labels: [__param_target], target_label: instance}, {target_label: __address__, replacement: "pve-exporter.monitoring.svc.cluster.local:9221"}]}]
```

The labels must be exactly `__address__` and `__param_target` (two underscores
on each side); do not include Markdown asterisks.

The exporter pod must be able to reach each Proxmox API endpoint on TCP 8006.
Keep `verify_ssl: true` when Proxmox has a certificate trusted by the exporter.

## Useful Checks

```bash
kubectl get externalsecret -A
kubectl describe clustersecretstore azure
kubectl get secret azure-keyvault-config -n flux-system
kubectl get secret azure-secret-sp -n external-secrets
```

## Tailscale Operator Setup

Before Flux can install the Tailscale operator, add these tags to your
tailnet policy:

```json
"tagOwners": {
  "tag:k8s-operator": [],
  "tag:k8s": ["tag:k8s-operator"]
}
```

Create a Tailscale OAuth client with write scopes for `General/Services`,
`Devices/Core`, and `Keys/Auth Keys`, and assign it `tag:k8s-operator`.
Store its credentials in Azure Key Vault as `TAILSCALE-OAUTH-CLIENT-ID`
and `TAILSCALE-OAUTH-CLIENT-SECRET`.
