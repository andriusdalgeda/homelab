# Istio

Flux deploys the Istio control plane (`istiod`) in `istio-system`, with Kiali as
the GUI. Workloads are only affected once they have a sidecar: there are no gateways and
no Istio CNI plugin. Istio holds all the access rules. Cilium is only the cluster network
and has no policies.

## Where the rules live

| Rule | Location | Applied by Flux |
| --- | --- | --- |
| Blocking: what is denied by default | `infrastructure/istio/policies/` | `istio-policies` |
| Callers an app accepts | `apps/<app>/authorizationpolicy.yaml` | `apps` |
| Other apps it can reach | `apps/<app>/sidecar.yaml` | `apps` |
| Websites it can reach | `apps/<app>/serviceentry.yaml` | `apps` |
| The same three for Kiali, Velero UI and the Flux UI | `infrastructure/<app>/` | `kiali`, `velero-ui`, `flux-web` |
| The same three for Grafana | `infrastructure/monitoring/istio/` | `monitoring-istio` |
| Sonarr, Radarr and Plex | `infrastructure/istio/media-servers/` | `istio-media-servers` |

By default, a pod with a sidecar:

- **Outbound:** can't connect to anything except DNS and `istiod` (`policies/default-deny-egress.yaml`).
- **Inbound:** accepts nothing except Prometheus reading the sidecar's metrics
  (`policies/default-deny-ingress.yaml`). Callers must use mTLS and be named in the app's
  AuthorizationPolicy.

An app's `sidecar.yaml` replaces the outbound default, and its `authorizationpolicy.yaml`
adds to the inbound one. `istio-policies` waits for `apps`, so the apps' rules arrive first.

### Limits of the outbound rules

Apps are limited in one of three ways, set by `outboundTrafficPolicy` in `sidecar.yaml`:

| Limit | Apps |
| --- | --- |
| Named websites only (`REGISTRY_ONLY` and a `serviceentry.yaml`) | `abs`, `glance`, `healthlog`, `prowlarr`, `seerr`, Grafana, Kiali, Velero UI, Flux UI |
| The media servers, and no websites | `remediarr` |
| Any address, but web ports only | `flaresolverr` |
| Anything (`ALLOW_ANY`) | `cloudflared`, Tailscale proxies |

- The addresses of Sonarr, Radarr and Plex come from Key Vault, so they are not in Git. To let
  another app use one, add it to `exportTo` in `media-servers/serviceentry.yaml`, and add
  `media-servers/*` to the app's `sidecar.yaml`.
- `ALLOW_ANY` includes the home network **and pods without a sidecar**, such as Longhorn
  and Prometheus. Apps in the mesh are still protected, as they refuse callers they don't name.
- Only TCP is covered. UDP, including DNS, is never blocked.
- The rules run inside the app's own pod, so a compromised app may be able to bypass them.
  Inbound rules run in the pod being called, so they still hold.

There are two exceptions. The Tailscale proxies accept any inbound traffic, because it comes
from Tailscale, which controls access itself. `cloudflared` accepts plaintext on its metrics
port, for Prometheus and Uptime Kuma. Neither can be identified, so any pod can read it.

`abs` is a good example to copy. This guide covers adding another app in the same way, so
that only cloudflared and the app's Tailscale proxy can reach it.

## What is in the mesh

| Workload | How it gets a sidecar | Defined in |
| --- | --- | --- |
| `bentopdf` | Pod label | `apps/bentopdf/deployment.yaml` |
| `cloudflared` | Pod label | `apps/cloudflared/deployment.yaml` |
| `abs`, `flaresolverr`, `glance`, `prowlarr`, `remediarr`, `uptime-kuma` | Pod label | `apps/<app>/deployment.yaml` |
| `healthlog` and its PostgreSQL | Pod label | `apps/healthlog/` |
| `seerr` | `podLabels` chart value | `apps/seerr/helm-release.yaml` |
| Grafana | `podLabels` chart value | `infrastructure/monitoring/helm-release.yaml` |
| Kiali | `pod_labels` chart value | `infrastructure/kiali/helm-release.yaml` |
| Velero UI | `podLabels` chart value | `infrastructure/velero-ui/helm-release.yaml` |
| Flux UI | Patch, as its chart has no pod label value | `infrastructure/flux-web/helm-release.yaml` |
| Tailscale proxies | `istio` ProxyClass, per Ingress | `infrastructure/tailscale/proxy-class-istio.yaml` |

Apps that are turned off in `apps/kustomization.yaml` have no sidecar yet, so these rules
don't apply to them. Under `infrastructure/`, only the four web interfaces above have a sidecar.
The rest are left out on purpose: the cluster needs them to start and recover, so they must not
depend on `istiod`.

**Rebuilding the cluster:** Grafana is installed before Istio, so it first starts without a
sidecar. Once Istio is running, restart it:
`kubectl rollout restart deployment/kube-prometheus-stack-grafana -n monitoring`.

Uptime Kuma's outbound traffic bypasses its sidecar. Otherwise the sidecar would accept
every TCP connection itself, and port monitors would show services as up when they are
down. Apps in the mesh therefore refuse its direct connections: monitor them through their
public address, not their internal Service address. It is allowed to reach everything else.

`bentopdf` and HealthLog's PostgreSQL have no `sidecar.yaml`, so they can't connect out at all.

Paths in this guide are relative to `cluster/`.

## Before adding an app

- **List everything that calls it, and everything it calls.** Anything you miss is
  blocked, and callers without a sidecar are always refused. This includes other apps,
  Uptime Kuma monitors, Glance widgets, and Prometheus. For example, Remediarr calls Seerr directly.
- **Find the container port.** Policies match the port the container listens on,
  not the Service port. Glance's Service uses 8080 but the container port is 8081.
- **Check DNS.** The pod must use cluster DNS. With `dnsPolicy: None` and public
  nameservers, the sidecar can't find `istiod` and the pod never becomes ready.
- **Check memory.** Each sidecar requests 100m CPU and 128Mi memory.

## Adding an app

Put all of this in one commit, as the sidecar label turns on the blocking. Replace `<app>`
with the app's name and `<namespace>` with its namespace. Add each new file to the folder's
`kustomization.yaml`.

1. Create `apps/<app>/sidecar.yaml`. Skip this if the app needs no outbound access:

   ```yaml
   apiVersion: networking.istio.io/v1
   kind: Sidecar
   metadata:
     name: <app>
     namespace: <namespace>
   spec:
     workloadSelector:
       labels:
         app: <app>
     outboundTrafficPolicy:
       mode: REGISTRY_ONLY
     egress:
       - hosts:
           # Everything in its own namespace, including its serviceentry.yaml
           - "./*"
           # Other apps it calls
           - <other-namespace>/<other-service>.<other-namespace>.svc.cluster.local
   ```

   If it needs websites, list them in `apps/<app>/serviceentry.yaml`. Copy
   `apps/glance/serviceentry.yaml`, which allows HTTPS to the named sites only.

2. Create `apps/<app>/authorizationpolicy.yaml`, with its callers and container port:

   ```yaml
   apiVersion: security.istio.io/v1
   kind: AuthorizationPolicy
   metadata:
     name: <app>
     namespace: <namespace>
   spec:
     selector:
       matchLabels:
         app: <app>
     action: ALLOW
     rules:
       - from:
           - source:
               principals:
                 - cluster.local/ns/cloudflared/sa/default
                 - cluster.local/ns/tailscale/sa/ts-<ingress-name>-*
         to:
           - operation:
               ports:
                 - "<container-port>"
   ```

   - `<ingress-name>` is the Ingress's `metadata.name`, such as `bentopdf-tailscale`.
     Very long names are shortened, so confirm with `kubectl get sa -n tailscale`.
   - Allow another app with `cluster.local/ns/<its-namespace>/sa/<its-service-account>`.
     Apps without their own service account use `default`.
   - The selector must match the pod labels. Helm charts often use
     `app.kubernetes.io/name` instead of `app`.

3. Let the callers reach the app:
   - Add its namespace to the `egress` hosts in **both** `apps/cloudflared/sidecar.yaml` and
     `apps/tailscale-proxies/sidecar.yaml`. Without this they send plaintext and are refused.
   - Any other app that calls it needs a sidecar, and this app in its own `sidecar.yaml`.

4. Label the **pod template** in the Deployment, not the Deployment itself. For
   Helm charts, use the chart's pod label value, often `podLabels`.

   ```yaml
   spec:
     template:
       metadata:
         labels:
           app: <app>
           sidecar.istio.io/inject: "true"
   ```

5. Set the Service port to TCP. cloudflared and Tailscale send the public hostname,
   which Istio's HTTP routing does not recognise, so it would skip mTLS.

   ```yaml
   ports:
     - name: http
       appProtocol: tcp
   ```

6. Add the ProxyClass label to the app's Tailscale Ingress. This restarts its proxy.

   ```yaml
   metadata:
     labels:
       tailscale.com/proxy-class: istio
   ```

Commit, wait for Flux, and open the app through both addresses. To see who is connecting and
whether they use mTLS:

```bash
kubectl exec -n <namespace> deploy/<app> -c istio-proxy -- \
  pilot-agent request GET /stats/prometheus | grep '^istio_tcp_received_bytes_total' |
  grep -oE '(source_workload|connection_security_policy)="[^"]*"'
```

## Apps with their own Prometheus metrics

Prometheus has no sidecar, so strict mTLS blocks it from scraping the app's own metrics
port. `apps/cloudflared/` is a working example. Add a `peerauthentication.yaml` that selects
the app and exempts that port:

```yaml
spec:
  mtls:
    mode: STRICT
  portLevelMtls:
    "<metrics-port>":
      mode: PERMISSIVE
```

Then add a rule without a `from` to the AuthorizationPolicy. This lets any pod read the
metrics port:

```yaml
- to:
    - operation:
        ports:
          - "<metrics-port>"
```

If the metrics are on the same port as the web interface, as with Grafana, exempting the port would
expose the whole app. Set the `prometheus.io/scrape`, `port` and `path` pod annotations instead. The
sidecar then adds the app's metrics to its own, which Prometheus already reads.

## Verify

```bash
# istio-proxy should be listed
kubectl get pods -A -l sidecar.istio.io/inject=true \
  -o custom-columns='NS:.metadata.namespace,POD:.metadata.name,INIT:.spec.initContainers[*].name,CONTAINERS:.spec.containers[*].name'

# Should fail
kubectl run np-test -n default --rm -it --restart=Never --image=busybox -- \
  wget -qO- -T 5 http://<app>.<namespace>.svc.cluster.local:<service-port>
```

Then open the app through Cloudflare and Tailscale. Use the full Tailscale address,
`https://<host>.<tailnet>.ts.net/`: short names do not work over HTTPS.

## Kiali

Available at <https://kiali.andriusdalgeda.com> and at its full `.ts.net` address on
the tailnet. Log in with Microsoft Entra ID; access is read-only for everyone. Both
addresses must be listed in `terraform/apps.yaml`, without a trailing slash. The client
secret expires: to renew it, increase `secret_version` there, then restart Kiali once the
new value has synced.

For the graph, choose **Last 10m** and tick **TCP** in the Traffic menu.

## Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| App can't reach another app | The target is missing from the caller's `sidecar.yaml`, or the caller is missing from the target's AuthorizationPolicy. |
| App can't reach Sonarr, Radarr or Plex | The address set in the app differs from the one in Key Vault, or the `istio-media-servers` Kustomization is failing. Check with `kubectl get kustomization,externalsecret -n flux-system`. |
| App can't reach a website | The site, or one it redirects to, is missing from its `serviceentry.yaml`. The **Istio blocked connections** dashboard in Grafana names it. |
| App unreachable through both addresses | The Service port was used instead of the container port, or the AuthorizationPolicy's selector or port is wrong. |
| Works through Cloudflare but not Tailscale, or the reverse | That caller is missing from the app's AuthorizationPolicy, or the app is missing from the caller's `sidecar.yaml`. |
| An Uptime Kuma monitor fails but the app works | It uses the internal address. Change it to the public one. |
| Pod is not created | `istiod` is down. It must be running for any pod with a sidecar to start, including cloudflared. |
| No `istio-proxy` container | The label is on the Deployment, not the pod template, or the pod has not restarted. |
| Kiali shows "proxy unsynced" | Expected for TCP-only apps, which never receive HTTP routes. Check with the command below. |
| Kiali graph is empty | No recent traffic, or Prometheus is not loading new config. Check the Prometheus operator's logs. |

The **Istio blocked connections** dashboard in Grafana lists the sites each app was stopped from
reaching, and the callers each app refused, for the last 7 days. Every sidecar logs its
connections ([access-logs.yaml](policies/access-logs.yaml)), and Alloy sends the logs to Loki
([infrastructure/logging](../logging/)). To see every connection an app makes, use Explore with the
Loki data source:

```logql
{job="istio-access", app="<app>"} | json
```

Uptime Kuma's outbound connections skip its sidecar, so they are not logged.

Without Grafana, count an app's blocked outbound connections with:

```bash
kubectl exec -n <namespace> deploy/<app> -c istio-proxy -- \
  pilot-agent request GET /stats/prometheus | grep BlackHoleCluster | grep connections_opened
```

To see why connections to an app are refused, turn on its sidecar's RBAC log, open the app,
then read the log. The level resets when the pod restarts:

```bash
kubectl exec -n <namespace> deploy/<app> -c istio-proxy -- pilot-agent request POST 'logging?rbac=debug'
kubectl logs -n <namespace> deploy/<app> -c istio-proxy --tail=50 | grep -i rbac
```

A proxy is only out of sync if a `_sent` value stays different from its `_acked` value:

```bash
kubectl exec -n istio-system deploy/istiod -- pilot-discovery request GET /debug/syncz
```

## Rolling back an app

**One app:** to take it out of the mesh, set its sidecar label to `"false"` and remove its
`sidecar.yaml` and `authorizationpolicy.yaml` from its `kustomization.yaml`. Apps that
only accept mTLS will then refuse its calls.

**Everything:** if cloudflared or Tailscale is cut off, delete the defaults from a machine on
the home network, and suspend Flux so they aren't put back:

```bash
kubectl patch kustomization istio-policies -n flux-system --type merge -p '{"spec":{"suspend":true}}'
kubectl delete sidecar.networking.istio.io default-deny-egress -n istio-system
kubectl delete authorizationpolicy default-deny-ingress -n istio-system
kubectl delete peerauthentication default -n istio-system
```

The apps' AuthorizationPolicies still apply after this. If one of those is the problem, also
suspend `apps` and delete that app's AuthorizationPolicy.

## Maintenance

- **Upgrades:** keep the `base` and `istiod` chart versions the same, and check that
  Kiali supports the new version. Restart meshed workloads afterwards, as running
  sidecars stay on the old version.
- **Kubernetes:** Istio 1.32 supports up to Kubernetes 1.37. Upgrade Istio before
  moving to 1.38.
- **Flux:** `apps` depends on `istio`, so app updates pause while Istio is unhealthy.
- **Cilium:** if its kube-proxy replacement is ever enabled, also set
  `socketLB.hostNamespaceOnly: true`, or mTLS can break.
