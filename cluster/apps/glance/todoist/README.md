# Notes & Tasks for Glance

An embedded panel backed by Todoist API v1. Create tasks with multiline notes,
edit their title and notes, mark them complete, or delete them after confirmation.
Tasks are stored in Todoist, so the same entries are available in its mobile and
desktop apps. The panel shows active tasks; completed tasks remain in Todoist's
history. Completing a recurring task advances its next occurrence in Todoist.

## Deployment

The existing Glance Kustomization includes the panel. No custom image build,
database, package install, or additional hostname is needed.

1. The Azure `ClusterSecretStore` named `azure` reads `TODOIST-API-KEY` into the
   Kubernetes Secret `glance-todoist`, key `TODOIST_API_KEY`.
2. A Node 24 sidecar reads that key and calls `https://api.todoist.com/api/v1`.
   The browser never receives the API key.
3. The existing `glance` Service still listens on port 8080, but targets the
   sidecar on port 8081. `/todoist/` serves the panel and its API. Other paths
   proxy to Glance on localhost:8080.
4. The Home page embeds `/todoist/`. Both the Cloudflare hostname and the
   existing Tailscale ingress continue using the same Service.

The dashboard's existing login must protect **all paths**, including
`/todoist/api/*`. This panel uses the existing dashboard access boundary; it has
no separate login. Anyone admitted to the dashboard can read and change the
Todoist account's tasks. Keep the Service internal and retain the existing
Cloudflare Access/Tailscale restrictions.

By default the panel lists all active tasks and creates entries in your Inbox.
To use one project, set `TODOIST_PROJECT_ID` on the sidecar in
[`../deployment.yaml`](../deployment.yaml). Both listing and mutations are
restricted to that project. New tasks are created there.

The code is mounted from a Kustomize-generated ConfigMap. Its content hash rolls
the pod when code changes. The API key is injected as an environment variable;
restart the Glance deployment after rotating the secret and waiting for
External Secrets to refresh it. No secret values belong in this repository.

Before rollout, render the configuration:

```sh
kustomize build cluster/apps/glance
```

After your normal GitOps rollout, confirm `glance-todoist` is Ready and the
Glance deployment has both containers ready. Then open the Home page, create a
test task, edit its notes, and verify it in Todoist. Completion removes an
ordinary task from the active panel; deletion asks for confirmation.

## Local checks

Node 24 or newer is sufficient; there are no npm dependencies.

```sh
node --test cluster/apps/glance/todoist/*.test.mjs
```

Tests use mocked Todoist responses and local HTTP servers. They do not read a
real API key or modify a Todoist account. The panel's browser assets are in
`public/`; `server.mjs` implements the fixed API routes and `gateway.mjs` handles
the dashboard proxy. `PORT`, `STATIC_DIR`, and `GLANCE_ORIGIN` can be set for local
development; the production API target is fixed to Todoist.

The panel refreshes while visible and keeps unsaved form input in memory. It
does not store task data in browser local storage. Failed writes are surfaced
without automatically retrying them. If a request times out, refresh and check
Todoist before retrying, since it may already have succeeded. Concurrent edits
to the same fields use Todoist's last-write-wins behavior.

API reference: <https://developer.todoist.com/api/v1/>.
This integration is not created by, affiliated with, or supported by Todoist.
