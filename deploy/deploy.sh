#!/usr/bin/env bash
# Publishes Ava to a k3s server reachable over SSH: sends the files needed, builds the image on the server, pushes it to
# its local registry (localhost:5000), then applies the generic base (deploy/base) completed by your configuration
# (domain, namespace, protections), which lives on the server, outside this public repository: see deploy/README.md.
# Usage: deploy/deploy.sh   (from any folder)
# Your values, in the environment or in deploy/config.env (ignored by git, see deploy/config.env.example):
#   HIVE_SSH_HOST   the server (SSH host)
#   HIVE_OVERLAY    your Kustomize configuration, on the server
#   HIVE_NAMESPACE  its namespace, hive by default
set -euo pipefail
cd "$(dirname "$0")/.."

# Read line by line rather than sourced: the environment takes precedence, and “~” stays the one of the server.
if [ -f deploy/config.env ]; then
  while IFS='=' read -r key value || [ -n "$key" ]; do
    case "$key" in
      HIVE_SSH_HOST | HIVE_OVERLAY | HIVE_NAMESPACE) [ -n "${!key:-}" ] || printf -v "$key" '%s' "$value" ;;
    esac
  done < deploy/config.env
fi
HOST="${HIVE_SSH_HOST:?set it in deploy/config.env (see deploy/config.env.example)}"
OVERLAY="${HIVE_OVERLAY:?set it in deploy/config.env (see deploy/config.env.example)}"
NAMESPACE="${HIVE_NAMESPACE:-hive}"
COMMIT="$(git rev-parse HEAD)"
VERSION="$(node -p "require('./package.json').version")"
TAG="v$VERSION-${COMMIT:0:7}-$(date +%Y%m%d-%H%M%S)"

# COPYFILE_DISABLE and --no-xattrs: without them, macOS's tar adds its metadata (“._*” files, attributes).
COPYFILE_DISABLE=1 tar czf - --no-xattrs --exclude=node_modules --exclude=.DS_Store --exclude=web/dist --exclude=deploy/config.env \
  package.json package-lock.json tsconfig.json src harnesses agents languages web deploy \
  | ssh "$HOST" 'rm -rf ~/hive-build && mkdir ~/hive-build && tar xzf - -C ~/hive-build'

ssh "$HOST" "set -e; export KUBECONFIG=~/.kube/config; cd ~/hive-build
  test -f $OVERLAY/kustomization.yaml || { echo 'Configuration not found on the server: $OVERLAY (see deploy/README.md)'; exit 1; }
  # Your configuration, next to the base, which it refers to as “../base”.
  rm -rf deploy/local && cp -r $OVERLAY deploy/local
  kubectl -n $NAMESPACE get secret hive-env >/dev/null 2>&1 || { echo 'Secret hive-env missing: see deploy/README.md'; exit 1; }
  docker build -q --build-arg AVA_COMMIT=$COMMIT --label org.opencontainers.image.version=$VERSION --label org.opencontainers.image.revision=$COMMIT -f deploy/Dockerfile -t localhost:5000/hive:$TAG .
  docker push -q localhost:5000/hive:$TAG
  # Without BuildKit, the stage that builds the interface stays on the disk without a name (0.4 GB each time). Its label
  # leaves the images of other projects alone. Removing a step uncovers the previous one, hence the loop. If it fails,
  # the deployment goes on.
  while left=\$(docker images -q --filter dangling=true --filter label=ava.stage=build) && [ -n \"\$left\" ]; do
    docker rmi \$left >/dev/null || break
  done
  kubectl kustomize deploy/local | sed 's/IMAGE_TAG/$TAG/' | kubectl apply -f -
  kubectl -n $NAMESPACE rollout status deploy/hive --timeout=240s
  echo \"Published: https://\$(kubectl -n $NAMESPACE get ingress hive -o jsonpath='{.spec.rules[0].host}')/ (version $TAG)\""
