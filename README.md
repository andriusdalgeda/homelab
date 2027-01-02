# Homelab

A kubeadm Kubernetes cluster managed with [Flux](https://fluxcd.io). Everything in
[`cluster/`](cluster) is deployed from this repository.

## Apps and access

🔑 = Microsoft Entra ID login

```mermaid
flowchart TB
    internet([Internet]) --> cloudflare[Cloudflare Tunnel]
    tailnet([Tailnet devices]) --> tailscale[Tailscale]

    subgraph cluster[Kubernetes cluster]
        cloudflared[cloudflared]
        proxies[Tailscale proxies]

        subgraph public[Cloudflare only]
            direction LR
            grafana[Grafana 🔑]
            fluxui[Flux UI 🔑]
            seerr[Seerr]
        end

        subgraph both[Cloudflare and Tailscale]
            direction LR
            abs[Audiobookshelf 🔑]
            kiali[Kiali 🔑]
            veleroui[Velero UI 🔑]
            glance[Glance]
            bentopdf[BentoPDF]
            healthlog[HealthLog]
            uptime[Uptime Kuma]
            prowlarr[Prowlarr]
            remediarr[Remediarr]
            longhornui[Longhorn UI]
        end

        subgraph private[Cluster only]
            flaresolverr[FlareSolverr]
        end
    end

    cloudflare --> cloudflared
    tailscale --> proxies
    cloudflared --> public
    cloudflared --> both
    proxies --> both
    public ~~~ private

    classDef edge fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef app fill:#dcfce7,stroke:#16a34a,color:#14532d
    class internet,tailnet,cloudflare,tailscale,cloudflared,proxies edge
    class grafana,fluxui,uptime,seerr,prowlarr,remediarr,abs,kiali,veleroui,glance,bentopdf,healthlog,longhornui,flaresolverr app
```

## Platform

```mermaid
flowchart TB
    repo[GitHub repository]
    actions[GitHub Actions<br/>Terraform]

    subgraph azure[Azure]
        entra[Entra ID<br/>app registrations]
        vault[Key Vault]
        blob[Blob Storage]
    end

    subgraph cluster[Kubernetes cluster]
        flux[Flux]
        eso[External Secrets]
        workloads[Apps and infrastructure]
        istio[Istio<br/>opt-in sidecars]
        prometheus[Prometheus]
        loki[Loki and Alloy]
        longhorn[Longhorn volumes]
        velero[Velero]
    end

    repo --> actions
    actions -->|creates| entra
    actions -->|stores client secrets| vault
    repo -->|syncs| flux
    flux -->|deploys| workloads
    vault --> eso
    eso -->|secrets| workloads
    entra -.->|login| workloads
    istio -.->|traffic rules| workloads
    prometheus -.->|metrics| workloads
    istio -->|access logs| loki
    workloads -->|data| longhorn
    longhorn --> velero
    velero -->|backups| blob

    classDef source fill:#f3e8ff,stroke:#9333ea,color:#581c87
    classDef cloud fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef platform fill:#dcfce7,stroke:#16a34a,color:#14532d
    class repo,actions source
    class entra,vault,blob cloud
    class flux,eso,workloads,istio,prometheus,loki,longhorn,velero platform
```

## Updates

[Renovate](https://docs.renovatebot.com) keeps versions up to date. It checks the Helm
charts and container images in `cluster/`, along with the Terraform providers and GitHub
Actions, and opens pull requests when new versions are released.

- Updates are grouped together, with major versions in a separate pull request.
- A Telegram message is sent when a pull request is opened.
- Nothing is merged automatically. Once merged, Flux deploys changes in `cluster/`, and
  GitHub Actions applies changes in `terraform/`.

The Dependency Dashboard issue in this repository lists everything pending. Settings are in
[`renovate.json`](renovate.json).

## More information

- [Secrets](cluster/secrets.md)
- [Adding apps to Istio](cluster/infrastructure/istio/README.md)
