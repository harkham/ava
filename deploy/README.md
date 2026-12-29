# Deploying Ava on Kubernetes (k3s)

`deploy/deploy.sh` publishes Ava on a k3s server reachable over SSH. It sends the files it needs, builds the image on the
server, pushes it to the server's local registry (`localhost:5000`), then applies two Kustomize layers:

- **`deploy/base/`**, in this repository: Ava herself (Service, `hive-data` volume, Deployment, basic network rules, Ingress
  with an example domain). Nothing specific to one installation.
- **Your configuration**, on the server and outside this public repository: your domain, your namespace, optional
  authentication in front of Ava, and extra access (a service of the cluster for an MCP server…). When deploying, it is
  copied into `deploy/local`, next to the base, which it refers to as `../base`. `deploy/example/` shows what it looks like.

> [!IMPORTANT]
> Ava has her own sign-in ([installation guide](../docs/installation.md#signing-in)). Right after the first deployment,
> choose her password with the first sign-in code printed in her logs: she holds secrets and can start programs (MCP
> servers). The log line is in Ava's language, English by default. Here, `my-server` is your server in your SSH
> configuration, and `hive` the namespace:
>
> ```bash
> ssh my-server "KUBECONFIG=~/.kube/config kubectl -n hive logs deploy/hive | grep -E 'sign-in code|première connexion' | tail -1"
> ```
>
> Forgotten password: `kubectl -n hive exec deploy/hive -- node src/forgot-password.ts`, then open Ava: the new code is
> printed in the logs.

### Starting an agent from outside

An external call to an agent (`POST /hooks/<agent>`, with its API key in the `Authorization: Bearer` header) gets through
without Ava's sign-in. If you add authentication in front of Ava (a Traefik middleware, a proxy…), a shortcut or a form
will not get past it: add a second Ingress to your configuration, limited to the `/hooks/` path (with the trailing slash)
and without that middleware. There, Ava only accepts the key of an agent that has one. Everything else under this path
returns a 404.

### Email

The Mail pack uses SMTP on ports 465 and 587, and IMAP on port 993: the NetworkPolicy of the base
(`deploy/base/hive.yaml`) lets them out to the Internet, in addition to HTTPS. If your configuration replaces this policy,
keep these three ports.

### Connecting to your servers (Servers pack)

The NetworkPolicy of the base lets port 22 out to the Internet. A server on the local network (192.168.…, or the one Ava
runs on) is blocked, because the policy excludes private addresses from Internet traffic: it needs a rule in your
configuration, as does a server on another port.

### Models on your local network

The same policy blocks a model server (Ollama, LM Studio…) at a private address, or on a port other than 443. Allow it in
your configuration, with its address and its port:

```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: hive-models
spec:
  podSelector:
    matchLabels:
      app: hive
  policyTypes: [Egress]
  egress:
    - to:
        - ipBlock:
            cidr: 192.168.1.20/32
      ports:
        - { port: 11434, protocol: TCP }
```

## The server

This is what `deploy.sh` and the base expect to find (tested with Ubuntu 26.04 and k3s v1.37.2). On your machine, you
only need a clone of this repository and SSH access to the server.

- **k3s**, installed as described in [its documentation](https://docs.k3s.io/quick-start): the base expects its Traefik, its
  local-path storage and its support for NetworkPolicy, as it installs them. `deploy.sh` runs `kubectl` on the server with
  `KUBECONFIG=~/.kube/config`, a copy of the k3s configuration that the SSH user can read:

  ```bash
  mkdir -p ~/.kube && sudo install -m 600 -o "$USER" -g "$USER" /etc/rancher/k3s/k3s.yaml ~/.kube/config
  ```

- **Docker**, usable without sudo by the SSH user (`docker` group): images are built on the server.
- **A local registry** on 127.0.0.1:5000, where `deploy.sh` pushes images and k3s pulls them from:

  ```bash
  docker run -d --name registry --restart=always -p 127.0.0.1:5000:5000 -v registry-data:/var/lib/registry registry:2
  ```

  Declare it to k3s in `/etc/rancher/k3s/registries.yaml`, then run `sudo systemctl restart k3s`:

  ```yaml
  mirrors:
    "localhost:5000":
      endpoint:
        - "http://127.0.0.1:5000"
  ```

- **cert-manager**, installed as described in [its documentation](https://cert-manager.io/docs/installation/), with an
  issuer named `letsencrypt`: the Ingress of the base uses it for its certificate (HTTP-01 validation, through Traefik).
  Apply it with `kubectl apply -f`:

  ```yaml
  apiVersion: cert-manager.io/v1
  kind: ClusterIssuer
  metadata:
    name: letsencrypt
  spec:
    acme:
      server: https://acme-v02.api.letsencrypt.org/directory
      privateKeySecretRef:
        name: letsencrypt-account
      solvers:
        - http01:
            ingress:
              ingressClassName: traefik
  ```

- **Your domain** pointing to the server, and ports 80 and 443 open from the Internet: Let's Encrypt checks the domain on
  port 80.
- **Memory**: the limit of Ava's container is 1 GiB (including the MCP servers she starts).
- **On Ubuntu 26.04**, k3s v1.37.4 or later (v1.36.8 for the 1.36 series): see
  [Signals denied in containers](#signals-denied-in-containers-ubuntu-2604) below.

## Once only

1. **The namespace**: the same in three places, the `namespace:` of your configuration, `HIVE_NAMESPACE` (`hive` by
   default) and the Secret below. Here, `hive`:

   ```bash
   ssh my-server 'KUBECONFIG=~/.kube/config kubectl create namespace hive'
   ```

2. **Your configuration**: copy `deploy/example/` to the server, somewhere outside the repository, and adapt it (domain,
   namespace, authentication). On your machine, copy `deploy/config.env.example` to `deploy/config.env` (ignored by git)
   and enter your server (`HIVE_SSH_HOST`), the path of this configuration (`HIVE_OVERLAY`) and its namespace
   (`HIVE_NAMESPACE`). `deploy.sh` reads them there, or in the environment.
3. **The Secret**: the vault key is generated on the server and stored in the `hive-env` Secret, without going through your
   machine (here for the `hive` namespace):

   ```bash
   ssh my-server 'KUBECONFIG=~/.kube/config kubectl -n hive create secret generic hive-env --from-literal=HIVE_VAULT_KEY="$(openssl rand -base64 32)"'
   ```

   Keep a copy of it (in a password manager): without it, the secrets of the vault and the backups are lost.

   ```bash
   ssh my-server "KUBECONFIG=~/.kube/config kubectl -n hive get secret hive-env -o jsonpath='{.data.HIVE_VAULT_KEY}' | base64 -d"
   ```

   The API key (Claude or OpenAI) is then entered in Settings (or added to the Secret as `ANTHROPIC_API_KEY` or
   `OPENAI_API_KEY`).

### Signals denied in containers (Ubuntu 26.04)

On Ubuntu 26.04 (kernel 7.0.0-41 and later), the AppArmor profile that k3s applied to containers until v1.37.3 denies any
signal between processes of the same container: `kill` returns EACCES. A process that was started then only stops with its
container, and a database may no longer start. The kernel log shows it:

```bash
ssh my-server 'journalctl -k --since -1h | grep DENIED | grep operation=\"signal\" | grep cri-containerd'
```

**k3s v1.37.4 and v1.36.8 fix it**, with containerd v2.3.8
([#14590](https://github.com/containerd/containerd/pull/14590)). Update k3s, then restart the machine: containerd does not
replace a profile that is already loaded.

If you cannot update k3s yet, `deploy/apparmor/cri-containerd.apparmor.d` is the profile the previous containerd generated,
plus the two rules of the fix. Installed in `/etc/apparmor.d`, it is loaded when the machine starts, before k3s. Reloading it
also fixes running containers, without a restart:

```bash
scp deploy/apparmor/cri-containerd.apparmor.d my-server:
ssh -t my-server 'sudo install -m 644 ~/cri-containerd.apparmor.d /etc/apparmor.d/ && sudo apparmor_parser -r /etc/apparmor.d/cri-containerd.apparmor.d'
```

If you installed it, delete `/etc/apparmor.d/cri-containerd.apparmor.d` when you update k3s, before restarting the machine.
Otherwise it stays in place of containerd's own profile, which now also blocks two kinds of sockets (AF_ALG and AF_VSOCK).

## For each version

```bash
deploy/deploy.sh
```

If a deployment goes wrong: `kubectl -n hive rollout undo deploy/hive`.

The script removes what the build leaves behind, but keeps the image of each version, in Docker and in the registry. Keep an
eye on the disk (`df -h /`): below 5 % free, k3s starts stopping applications.

## Day to day

```bash
ssh my-server 'KUBECONFIG=~/.kube/config kubectl -n hive logs deploy/hive --tail=50'      # logs
ssh my-server 'KUBECONFIG=~/.kube/config kubectl -n hive rollout restart deploy/hive'    # restart
```

The data is on the `hive-data` volume (`/data`), backed up every night to Google Drive
([Backups](../docs/installation.md#backups)). `registre-mcp.db` and `home/` are caches.
