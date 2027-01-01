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
            uptime[Uptime Kuma]
            seerr[Seerr]
            prowlarr[Prowlarr]
            remediarr[Remediarr]
        end

        subgraph both[Cloudflare and Tailscale]
            direction LR
            abs[Audiobookshelf 🔑]
            kiali[Kiali 🔑]
            veleroui[Velero UI 🔑]
            glance[Glance]
            bentopdf[BentoPDF]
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
    class grafana,fluxui,uptime,seerr,prowlarr,remediarr,abs,kiali,veleroui,glance,bentopdf,longhornui,flaresolverr app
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
    workloads -->|data| longhorn
    longhorn --> velero
    velero -->|backups| blob

    classDef source fill:#f3e8ff,stroke:#9333ea,color:#581c87
    classDef cloud fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef platform fill:#dcfce7,stroke:#16a34a,color:#14532d
    class repo,actions source
    class entra,vault,blob cloud
    class flux,eso,workloads,istio,prometheus,longhorn,velero platform
```

## More information

- [Secrets](cluster/secrets.md)
- [Adding apps to Istio](cluster/infrastructure/istio/README.md)
