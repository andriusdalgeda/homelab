# Kubernetes upgrades

Runbook for this homelab's kubeadm cluster on Ubuntu/Debian, with one control-plane
node (`k8s-master-01`) and multiple workers. Commands use Bash. Run each block on
the host indicated and stop if a command fails.

## Upgrade order

Upgrade one minor version at a time. Finish the master and **all workers** at the
first target, then check cluster health before starting the second target.

| Stage | Starting version | Target Kubernetes version | APT repository | Package version |
| --- | --- | --- | --- | --- |
| 1 | 1.36.x | 1.37.4 | v1.37 | 1.37.4-1.1 |
| 2 | 1.37.4 | 1.38.0 | v1.38 | 1.38.0-1.1 |

Versions were checked on 2026-12-30 against the upstream release list and package
indexes. Recheck available patches when using this guide later. Within each stage:

1. Upgrade `k8s-master-01`.
2. Upgrade one worker and wait for its workloads and volumes to recover.
3. Repeat for every remaining worker.

The single control-plane node means a temporary API outage during its upgrade.
Existing worker containers may keep running, but scheduling and reconciliation
are interrupted. Plan a maintenance window.

Sources: [Kubernetes releases](https://kubernetes.io/releases/),
[kubeadm upgrade procedure](https://kubernetes.io/docs/tasks/administer-cluster/kubeadm/kubeadm-upgrade/).

## Before starting

- Create and verify an etcd snapshot and backups of application data, including
  Longhorn volumes. Keep recovery copies outside the nodes being upgraded.
- Resolve outstanding mount failures and failed infrastructure upgrades first.
- Check the installed CNI, container runtime, and storage versions against both
  target Kubernetes releases. Upgrade those components using their own supported
  procedures where needed. kubeadm does not upgrade the CNI plugin.
- Confirm the remaining nodes can accommodate workloads when one node is drained.
  If the previously reported 95% worker memory usage represents real pressure,
  reduce workload or add capacity before draining.

Run on **the master**, using the user whose kubeconfig already works:

```bash
kubectl get nodes -o wide
kubectl top nodes --sort-by=memory
kubectl get pods -A -o wide
kubectl get pdb -A
kubectl -n kube-system get daemonsets -o wide
kubectl -n longhorn-system get volumes.longhorn.io \
  -o custom-columns=NAME:.metadata.name,STATE:.status.state,HEALTH:.status.robustness,REPLICAS:.spec.numberOfReplicas
```

On **each node**, check the host and cgroup configuration:

```bash
cat /etc/os-release
free -h
stat -fc %T /sys/fs/cgroup
```

Use `free`'s **available** memory when interpreting host memory pressure. For the
1.38 stage, expect `cgroup2fs`: the kubelet rejects cgroup v1 by default. Resolve
any cgroup/runtime compatibility issue before continuing. See the
[kubelet upgrade notes](https://kubernetes.io/docs/tasks/administer-cluster/kubeadm/kubeadm-upgrade/#upgrade-kubelet-and-kubectl).

### Longhorn considerations

The [Longhorn HelmRelease](infrastructure/longhorn/helm-release.yaml) currently
pins `1.13.0` and defaults new volumes to one replica. Check actual live settings;
these defaults do not prove the replica count of every existing volume.

Longhorn 1.13.0's [tested Kubernetes list](https://longhorn.io/docs/1.13.0/best-practices/#kubernetes-version)
only goes through 1.36. Compatibility with 1.37/1.38 must be established before
executing this runbook; it has not been verified for the live cluster.

A drain may block when a node holds the last healthy replica. Arrange a healthy
replica on another eligible node, or use Longhorn's documented replica eviction
procedure and wait for it to complete. Changing the default replica count alone
does not update existing volumes. Do not bypass a blocked drain by deleting
Longhorn disruption budgets or forcing pod deletion.

The two storage nodes are `k8s-worker-01` and `k8s-worker-02`. Keep one available
to receive replicas while maintaining the other. If both have scheduling disabled
and eviction requested, neither can accept the other's replicas and migration
stalls. All Longhorn operations below use `kubectl`; no GUI is required.

Follow the [Longhorn node maintenance guide](https://longhorn.io/docs/1.13.1/maintenance/maintenance/)
for drain-policy details and [section 3](#3-upgrade-one-worker) for the migration
and restoration commands.

## 1. Prepare packages on the node being upgraded

Perform this section on **the master first**. Later, repeat it on each worker as
you reach that worker. Do not install new kubelet packages across all nodes at once.

Set these variables in **each node's shell**. They do not carry across SSH sessions.

For stage 1:

```bash
K8S_MINOR=v1.37
K8S_VERSION=1.37.4
K8S_PACKAGE=1.37.4-1.1
```

For stage 2, only after the whole cluster is healthy on 1.37.4:

```bash
K8S_MINOR=v1.38
K8S_VERSION=1.38.0
K8S_PACKAGE=1.38.0-1.1
```

Choose **one** of those blocks for the current stage.

### Select the minor-version repository

Find the existing APT source:

```bash
grep -R -n 'pkgs.k8s.io\|pkgs.kubernetes.io\|packages.kubernetes.io' \
  /etc/apt/sources.list /etc/apt/sources.list.d/
```

Edit the file reported above. The usual location is:

```bash
sudoedit /etc/apt/sources.list.d/kubernetes.list
```

Change the version in the existing URL to the current stage's minor version.
Preserve its signing-key path and any other required options. For example, stage 1
with the standard key path looks like this:

```text
deb [signed-by=/etc/apt/keyrings/kubernetes-apt-keyring.gpg] https://pkgs.k8s.io/core:/stable:/v1.37/deb/ /
```

For a Deb822 `.sources` file, edit the version in `URIs:` and preserve `Signed-By:`.
Update the existing entry rather than creating a duplicate source.

See [changing the Kubernetes package repository](https://kubernetes.io/docs/tasks/administer-cluster/kubeadm/change-package-repository/).

### Refresh an expired repository signing key

If `apt-get update` reports `EXPKEYSIG` (including key ID `234654DA9A296436`), refresh
the key used by this source. Check that the system clock is correct as well.

Set `K8S_KEYRING` to the exact `signed-by=` / `Signed-By:` path from the existing
source; the following is the standard path:

```bash
K8S_KEYRING=/etc/apt/keyrings/kubernetes-apt-keyring.gpg
```

This block downloads and converts the key before replacing the installed copy:

```bash
(
  set -euo pipefail
  : "${K8S_MINOR:?Set the target minor version first}"
  : "${K8S_KEYRING:?Set the source signing-key path first}"
  k8s_key_tmp=$(mktemp -d)
  trap 'rm -rf -- "$k8s_key_tmp"' EXIT

  curl -fsSL "https://pkgs.k8s.io/core:/stable:/${K8S_MINOR}/deb/Release.key" \
    -o "$k8s_key_tmp/Release.key"
  gpg --batch --yes --dearmor \
    -o "$k8s_key_tmp/kubernetes.gpg" "$k8s_key_tmp/Release.key"
  sudo install -D -m 0644 "$k8s_key_tmp/kubernetes.gpg" "$K8S_KEYRING"
)
```

Keep APT signature verification enabled. This uses the key distribution method in
the [official installation instructions](https://kubernetes.io/docs/setup/production-environment/tools/kubeadm/install-kubeadm/).

### Update APT and install kubeadm

```bash
sudo apt-get update
apt-cache madison kubeadm
apt-cache madison kubelet
apt-cache madison kubectl
```

Stop if the update reports repository/signature errors or the target package
version is absent. Then install **kubeadm only**:

```bash
sudo apt-mark unhold kubeadm &&
sudo apt-get install -y kubeadm="${K8S_PACKAGE:?Set K8S_PACKAGE first}" &&
sudo apt-mark hold kubeadm &&
sudo kubeadm version -o short
```

The output must match the stage's target version. `&&` prevents later commands
from masking an installation failure. Installing kubeadm does not upgrade the
running control plane or kubelets.

## 2. Upgrade the master

Run on **`k8s-master-01`**, after completing section 1 there:

```bash
sudo kubeadm upgrade plan "v${K8S_VERSION:?Set K8S_VERSION first}"
```

Resolve any plan errors, then drain:

```bash
kubectl drain k8s-master-01 --ignore-daemonsets --timeout=30m
```

Only after the drain succeeds:

```bash
sudo kubeadm upgrade apply "v${K8S_VERSION:?Set K8S_VERSION first}"
```

Wait for a successful upgrade before changing kubelet. Complete any CNI update
required at this point by its vendor's upgrade instructions.

```bash
sudo apt-mark unhold kubelet kubectl &&
sudo apt-get install -y \
  kubelet="${K8S_PACKAGE:?Set K8S_PACKAGE first}" \
  kubectl="${K8S_PACKAGE:?Set K8S_PACKAGE first}" &&
sudo apt-mark hold kubelet kubectl &&
sudo systemctl daemon-reload &&
sudo systemctl restart kubelet
```

Verify the restarted kubelet and wait for node readiness:

```bash
sudo systemctl is-active kubelet
kubelet --version
kubectl wait --for=condition=Ready node/k8s-master-01 --timeout=5m
kubectl get nodes -o wide
```

Confirm the master reports the target version and is Ready, then restore scheduling:

```bash
kubectl uncordon k8s-master-01
kubectl get pods -n kube-system
```

## 3. Upgrade one worker

All cluster-management and Longhorn `kubectl` commands in this section run **on
the master**. Package installation and `kubeadm upgrade node` run **on the worker**.
Workers do not need an administrator kubeconfig.

### Select the worker and check the destination

Set these variables in the **master's shell**. This example upgrades worker-02
while worker-01 receives its replicas:

```bash
UPGRADE_NODE=k8s-worker-02
OTHER_STORAGE_NODE=k8s-worker-01

kubectl get nodes -o wide
kubectl -n longhorn-system get nodes.longhorn.io \
  -o custom-columns=NODE:.metadata.name,SCHEDULING:.spec.allowScheduling,EVICTION:.spec.evictionRequested
```

Record the original scheduling settings before changing them. The other worker
must be Ready, outside maintenance, and able to accept workloads and replicas.
Its Longhorn node and destination disks must permit scheduling and have enough
capacity. Disk/node tags and replica anti-affinity rules must also permit placement.

The two Longhorn fields have distinct purposes:

| Intended state | `allowScheduling` | `evictionRequested` |
| --- | --- | --- |
| Available to receive replicas | `true` | `false` |
| Moving replicas off for maintenance | `false` | `true` |
| Scheduling disabled, without requesting migration | `false` | `false` |
| Invalid: cannot schedule and request eviction together | `true` | `true` |

If **both** nodes have `false / true`, stop any drain command still running against
the worker you intend to restore. Only after that worker is Ready and its
maintenance is complete, restore it from the master:

```bash
kubectl -n longhorn-system patch nodes.longhorn.io "$OTHER_STORAGE_NODE" \
  --type=merge \
  -p '{"spec":{"evictionRequested":false,"allowScheduling":true}}' &&
kubectl uncordon "$OTHER_STORAGE_NODE"
```

This recovery assumes the other worker normally accepts Longhorn replicas. If it
is NotReady or intentionally unavailable, recover it or provide another eligible
storage destination before continuing. Do not request eviction on both workers.

### Cordon the worker and migrate Longhorn replicas

Run on **the master**:

```bash
kubectl cordon "$UPGRADE_NODE" &&
kubectl -n longhorn-system patch nodes.longhorn.io "$UPGRADE_NODE" \
  --type=merge \
  -p '{"spec":{"allowScheduling":false,"evictionRequested":true}}'
```

If a drain is already retrying against this worker, it can remain running while
Longhorn moves the replicas. Longhorn replaces each replica before removing its
original. The process also handles detached volumes by temporarily attaching them
for migration. See [replica eviction behavior](https://longhorn.io/docs/1.13.0/nodes-and-volumes/nodes/disks-or-nodes-eviction/).

Repeat this status check on **the master**:

```bash
kubectl -n longhorn-system get nodes.longhorn.io "$UPGRADE_NODE" -o json |
jq '.status.diskStatus | to_entries[] |
  {
    disk: .key,
    replicas: (.value.scheduledReplica | length),
    backingImages: (.value.scheduledBackingImage | length)
  }'
```

Every disk must report **0 replicas and 0 backing images**. Missing status or an
empty result is not confirmation. A drop from 11 replicas to 1 indicates progress,
but the last replica still needs to move. Also confirm volume health:

```bash
kubectl -n longhorn-system get volumes.longhorn.io \
  -o custom-columns=NAME:.metadata.name,STATE:.status.state,HEALTH:.status.robustness,NODE:.status.currentNodeID
```

If progress stops, identify the remaining replicas and inspect events:

```bash
kubectl -n longhorn-system get replicas.longhorn.io -o json |
jq -r --arg node "$UPGRADE_NODE" '.items[]
  | select(.spec.nodeID == $node)
  | [.metadata.name, .spec.volumeName, .status.currentState]
  | @tsv'

kubectl -n longhorn-system get nodes.longhorn.io \
  -o custom-columns=NODE:.metadata.name,SCHEDULING:.spec.allowScheduling,EVICTION:.spec.evictionRequested

kubectl -n longhorn-system get events \
  --sort-by=.metadata.creationTimestamp | tail -n 40
```

Check for insufficient destination capacity, disabled disk scheduling, unhealthy
nodes, or placement constraints. If the node has no replicas but its instance
manager still blocks the drain, inspect attached volumes and Longhorn manager
events; replica counts alone do not prove all storage processes can stop.

Source: [Longhorn eviction through kubectl](https://longhorn.io/kb/how-to-evict-node-during-capi-node-rolling-replacement/).
This runbook performs an in-place upgrade; do not follow the source's later node
or Machine deletion steps.

### Drain the worker

Run on **the master** after migration, or let the existing drain finish:

```bash
kubectl drain "$UPGRADE_NODE" --ignore-daemonsets --timeout=30m
```

If it reports `cannot delete Pods with local storage`, list the pods using
`emptyDir` and their volume names (requires `jq`):

```bash
kubectl get pods -A --field-selector "spec.nodeName=$UPGRADE_NODE" -o json |
jq -r '.items[]
  | [.spec.volumes[]? | select(has("emptyDir")) | .name] as $volumes
  | select($volumes | length > 0)
  | [.metadata.namespace, .metadata.name, ($volumes | join(","))]
  | @tsv'
```

The list includes DaemonSet pods, which `--ignore-daemonsets` leaves running.
Inspect the pods named in the drain error using `kubectl describe pod POD_NAME -n
NAMESPACE`. Only if their `emptyDir` contents may be discarded, retry:

```bash
kubectl drain "$UPGRADE_NODE" \
  --ignore-daemonsets \
  --delete-emptydir-data \
  --timeout=30m
```

`--delete-emptydir-data` permits loss of the evicted pods' `emptyDir` contents; it
does not bypass disruption budgets. A Longhorn `instance-manager-*` eviction
blocked by its disruption budget is a separate storage-readiness issue. Continue
the migration checks above rather than deleting the budget. `--force` handles
unmanaged pods; it does not override a disruption budget. Do not use
`--disable-eviction` to bypass Longhorn's protection during this upgrade.
See the [kubectl drain reference](https://kubernetes.io/docs/reference/kubectl/generated/kubectl_drain/).

**Wait for the drain command to finish successfully before upgrading the worker.**
If it timed out during rebuilding, retry after fixing the cause. Zero replicas
and a successful drain are separate checks; both are required here.

### Upgrade the worker configuration and binaries

Log into **the selected worker** and perform section 1 using the same target
version as the master. Set the `K8S_*` variables in this worker's shell, then run:

```bash
sudo kubeadm upgrade node
```

The `Not a control plane node` messages and skipped control-plane/add-on phases
are expected. A successful kubelet-configuration update, including its temporary
backup directory message, is not a kubelet binary upgrade. Continue with:

```bash
sudo apt-mark unhold kubelet kubectl &&
sudo apt-get install -y \
  kubelet="${K8S_PACKAGE:?Set K8S_PACKAGE first}" \
  kubectl="${K8S_PACKAGE:?Set K8S_PACKAGE first}" &&
sudo apt-mark hold kubelet kubectl &&
sudo systemctl daemon-reload &&
sudo systemctl restart kubelet
```

Verify locally:

```bash
sudo systemctl is-active kubelet
kubelet --version
```

Back **on the master**, using the same `UPGRADE_NODE` as before:

```bash
kubectl wait --for=condition=Ready "node/$UPGRADE_NODE" --timeout=5m
kubectl get node "$UPGRADE_NODE" -o wide
```

### Restore the worker to service

Confirm Ready status and the target version first. On **the master**, clear the
eviction request and restore Kubernetes scheduling:

```bash
kubectl -n longhorn-system patch nodes.longhorn.io "$UPGRADE_NODE" \
  --type=merge \
  -p '{"spec":{"evictionRequested":false}}' &&
kubectl uncordon "$UPGRADE_NODE"
```

If Longhorn scheduling was originally enabled, restore it. Leave it disabled if
that was an intentional pre-maintenance setting:

```bash
kubectl -n longhorn-system patch nodes.longhorn.io "$UPGRADE_NODE" \
  --type=merge \
  -p '{"spec":{"allowScheduling":true}}'
```

Check recovery and confirm that no stale eviction request remains:

```bash
kubectl -n longhorn-system get nodes.longhorn.io \
  -o custom-columns=NODE:.metadata.name,SCHEDULING:.spec.allowScheduling,EVICTION:.spec.evictionRequested
kubectl get nodes -o wide
kubectl get pods -A -o wide
kubectl -n longhorn-system get volumes.longhorn.io
```

Wait for workloads to recover and volume health to return to the expected state.
For the usual setup, both Longhorn nodes should now show scheduling `true` and
eviction `false`. Kubernetes uncordoning alone does not clear a Longhorn eviction
request. Replicas may remain on the other worker; do not assume uncordoning moves
them back automatically.

Before upgrading worker-01, change the variables **on the master** and repeat
section 3 only after worker-02 can serve as the destination:

```bash
UPGRADE_NODE=k8s-worker-01
OTHER_STORAGE_NODE=k8s-worker-02
```

Do not use `kubeadm upgrade apply` on workers.

Source: [upgrading Linux worker nodes](https://kubernetes.io/docs/tasks/administer-cluster/kubeadm/upgrading-linux-nodes/).

## 4. Validate and proceed to the next stage

On **the master**:

```bash
kubectl get nodes -o wide
kubectl version
kubectl get pods -A
kubectl top nodes --sort-by=memory
kubectl get helmreleases -A
kubectl get kustomizations -A
kubectl -n longhorn-system get volumes.longhorn.io
```

All nodes must be Ready at the target kubelet version, the API must report the
target version, and infrastructure/workloads must be healthy. Test application
access, DNS, and persistent-volume access before proceeding.

After stage 1 is complete, take a fresh backup and repeat sections 1–4 for stage 2.
Set the stage 2 variables in every shell and change each node's repository to
`v1.38`. The command structure stays the same. Finish with all nodes on `v1.38.0`.

## Troubleshooting

| Symptom | Action |
| --- | --- |
| Target is newer than kubeadm's minor version | Install the target kubeadm package first, then check `sudo kubeadm version -o short`. |
| `Version ... was not found` | Check the source URL, a successful `apt-get update`, and `apt-cache madison kubeadm`. Use the full available package version. |
| `EXPKEYSIG` / repository reported unsigned | Refresh the source's actual signing-key file using section 1. If it persists, inspect `timedatectl status` and the source's `Signed-By` path. |
| Version stays old after a successful package install | Compare `sudo sh -c 'command -v kubeadm'` with `/usr/bin/kubeadm version -o short`; a manually installed binary may shadow the package. |
| `localhost:8080` connection refused on a worker | Run cluster-management `kubectl` commands on the master, using the working kubeconfig. |
| Drain is blocked by a Longhorn instance-manager disruption budget | Follow section 3's replica migration checks. Require completed migration and a successful drain before maintenance; do not bypass the budget. |
| Both storage nodes show scheduling `false`, eviction `true` | Neither can receive replicas. Restore one healthy worker with maintenance complete to `true / false` and uncordon it before continuing on the other. |
| Longhorn rejects scheduling `true`, eviction `true` | These settings conflict. Use `false / true` for migration or `true / false` when restoring normal service. |
| Replica count decreases but stays above zero | Migration is incomplete. Identify remaining replicas and check destination capacity, placement constraints, and events. |
| Drain reports `emptyDir` data | Use section 3's pod/volume inspection, then `--delete-emptydir-data` only after accepting the loss of those contents. |
| `kubeadm upgrade node` succeeds but the node version stays old | The command updates configuration. Install the target kubelet package and restart kubelet, then verify its version and Ready status. |
| Node does not become Ready | Inspect `sudo journalctl -u kubelet -n 100 --no-pager` on that node and `kubectl describe node <node-name>` on the master. |

If a drain times out, the node can remain cordoned and some workloads may already
have moved. Check that state before retrying. Keep the upgrade to one node at a
time; do not move to the next node while recovery is incomplete.
