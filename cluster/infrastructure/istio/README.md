# Istio

Flux deploys the Istio control plane (`istiod`) in `istio-system`, with Kiali as
the GUI. Workloads are only affected once they opt in: there are no gateways, no
mesh-wide policies, and no Istio CNI plugin. Cilium remains the cluster network.

`bentopdf` is the reference implementation. This guide covers adding another app
in the same way, so that only cloudflared and the app's Tailscale proxy can reach it.

## What is in the mesh

| Workload | How it gets a sidecar | Defined in |
| --- | --- | --- |
| `bentopdf` | Pod label | `apps/bentopdf/deployment.yaml` |
| `cloudflared` | Pod label | `apps/cloudflared/deployment.yaml` |
| Tailscale proxies | `istio` ProxyClass, per Ingress | `infrastructure/tailscale/proxy-class-istio.yaml` |

Paths in this guide are relative to `cluster/`.

## Before adding an app

- **List everything that calls it.** Once strict mTLS is on, callers without a
  sidecar are refused. This includes other apps, Uptime Kuma monitors, Glance
  widgets, and Prometheus. For example, Remediarr calls Seerr directly.
- **Find the container port.** Policies match the port the container listens on,
  not the Service port. Glance's Service uses 8080 but the container port is 8081.
- **Check memory.** Each sidecar requests 100m CPU and 128Mi memory.

## Stage 1: add the sidecars

This stage blocks nothing. Replace `<app>` with the app's name and `<namespace>`
with its namespace.

1. Label the **pod template** in the Deployment, not the Deployment itself. For
   Helm charts, use the chart's pod label value, often `podLabels`.

   ```yaml
   spec:
     template:
       metadata:
         labels:
           app: <app>
           sidecar.istio.io/inject: "true"
   ```

2. Set the Service port to TCP. cloudflared and Tailscale send the public hostname,
   which Istio's HTTP routing does not recognise, so it would skip mTLS.

   ```yaml
   ports:
     - name: http
       appProtocol: tcp
   ```

3. Add the ProxyClass label to the app's Tailscale Ingress. This restarts its proxy.

   ```yaml
   metadata:
     labels:
       tailscale.com/proxy-class: istio
   ```

4. Let the callers' sidecars see the app. Add its namespace to **both** lists:
   - `cloudflared` in `apps/cloudflared/sidecar.yaml`
   - `tailscale-proxies` in `apps/bentopdf/sidecar.yaml` (shared by all proxies)

   ```yaml
   egress:
     - hosts:
         - bentopdf/*
         - <namespace>/*
   ```

   Without this, they send plaintext and stage 2 takes the app offline.

5. If another app calls this one, label that app's pod template too.

Commit, wait for Flux, open the app through both addresses, then check that every
caller uses mTLS:

```bash
kubectl exec -n <namespace> deploy/<app> -c istio-proxy -- \
  pilot-agent request GET /stats/prometheus | grep '^istio_tcp_received_bytes_total' |
  grep -oE '(source_workload|connection_security_policy)="[^"]*"'
```

Do not continue until every expected caller appears with `mutual_tls`. A caller
showing `none` or `unknown` would be blocked by stage 2.

These counters keep old entries until the pod restarts. If a caller shows both
`mutual_tls` and `none`, run `kubectl rollout restart deploy/<app> -n <namespace>`,
open the app again, and recheck.

## Stage 2: restrict access

Add these files to the app's folder and list them in its `kustomization.yaml`.

`peerauthentication.yaml` refuses callers without a sidecar:

```yaml
apiVersion: security.istio.io/v1
kind: PeerAuthentication
metadata:
  name: <app>
  namespace: <namespace>
spec:
  selector:
    matchLabels:
      app: <app>
  mtls:
    mode: STRICT
```

`authorizationpolicy.yaml` lists who may connect. Anything else is denied:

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

## Stage 3: restrict outbound traffic (optional)

Only do this for apps whose outbound connections you know. BentoPDF makes none, so
its `sidecar.yaml` blocks everything. Copying that file to an app that uses a
database, another app, or the internet will break it.

A sidecar can be bypassed by a compromised pod, so back it up with a NetworkPolicy,
which Cilium enforces. Start from `apps/bentopdf/networkpolicy.yaml`. If you limit
egress, always keep `istiod` (TCP 15012) and DNS (53), or the sidecar cannot start.
If you limit ingress, keep port 15020 open to `monitoring` for Kiali's metrics.

## Apps with their own Prometheus metrics

Prometheus has no sidecar, so strict mTLS blocks it from scraping the app's own
metrics port. Exempt that port in the PeerAuthentication:

```yaml
spec:
  mtls:
    mode: STRICT
  portLevelMtls:
    <metrics-port>:
      mode: PERMISSIVE
```

Then add a rule without a `from` to the AuthorizationPolicy. This lets any pod read
the metrics port, unless a NetworkPolicy limits it:

```yaml
- to:
    - operation:
        ports:
          - "<metrics-port>"
```

## Verify

```bash
# istio-proxy should be listed
kubectl get pods -A -l sidecar.istio.io/inject=true \
  -o custom-columns='NS:.metadata.namespace,POD:.metadata.name,INIT:.spec.initContainers[*].name,CONTAINERS:.spec.containers[*].name'

# Should fail after stage 2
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
| App unreachable after stage 2 | A caller is not using mTLS or is not in the AuthorizationPolicy. Recheck stage 1, step 4. |
| Works through Cloudflare but not Tailscale, or the reverse | One of the two `egress` lists or principals is missing. |
| Pod is not created | `istiod` is down. It must be running for any pod with a sidecar to start, including cloudflared. |
| No `istio-proxy` container | The label is on the Deployment, not the pod template, or the pod has not restarted. |
| Kiali shows "proxy unsynced" | Expected for TCP-only apps, which never receive HTTP routes. Check with the command below. |
| Kiali graph is empty | No recent traffic, or Prometheus is not loading new config. Check the Prometheus operator's logs. |

A proxy is only out of sync if a `_sent` value stays different from its `_acked` value:

```bash
kubectl exec -n istio-system deploy/istiod -- pilot-discovery request GET /debug/syncz
```

## Rolling back an app

To restore access quickly, remove the app's PeerAuthentication and
AuthorizationPolicy from its `kustomization.yaml`; Flux deletes them and all callers
are allowed again. If it has a NetworkPolicy, that still applies. To leave the mesh
completely, also undo stage 1.

## Maintenance

- **Upgrades:** keep the `base` and `istiod` chart versions the same, and check that
  Kiali supports the new version. Restart meshed workloads afterwards, as running
  sidecars stay on the old version.
- **Kubernetes:** Istio 1.32 supports up to Kubernetes 1.37. Upgrade Istio before
  moving to 1.38.
- **Flux:** `apps` depends on `istio`, so app updates pause while Istio is unhealthy.
- **Cilium:** if its kube-proxy replacement is ever enabled, also set
  `socketLB.hostNamespaceOnly: true`, or mTLS can break.
