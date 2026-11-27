#!/usr/bin/env bash
# Deploys the current commit to the K3s (k3d) cluster on the server.
#   deploy/deploy.sh <ssh-host> [secrets-env-file]
# 1. builds the four images locally (the shared server never compiles anything)
# 2. ships them over SSH and imports them into the cluster's containerd
# 3. syncs the manifests, applies the Secret (only if a secrets file is given) and the Kustomize overlay
# 4. waits for every rollout to finish
set -euo pipefail

HOST="${1:?usage: deploy/deploy.sh <ssh-host> [secrets-env-file]}"
SECRETS="${2:-}"
CLUSTER=eticketing
REMOTE=/opt/eticketing
cd "$(git rev-parse --show-toplevel)"
if [[ -n "$(git status --porcelain)" ]]; then
  echo "Working tree is dirty; commit first so the deployed tag matches a commit." >&2
  exit 1
fi
TAG="$(git rev-parse --short=12 HEAD)"
echo "Deploying $TAG to $HOST"

docker build -q -t "eticketing/ticket-service:$TAG" services/ticket-service
docker build -q -t "eticketing/payment-service:$TAG" -f services/payment-service/Dockerfile .
docker build -q -t "eticketing/ledger-service:$TAG" services/ledger-service
docker build -q -t "eticketing/web:$TAG" -f web/Dockerfile .

ssh "$HOST" "sudo mkdir -p $REMOTE && sudo chown \$(id -u):\$(id -g) $REMOTE"
docker save "eticketing/ticket-service:$TAG" "eticketing/payment-service:$TAG" \
  "eticketing/ledger-service:$TAG" "eticketing/web:$TAG" \
  | zstd -q -T0 -3 | ssh "$HOST" "zstd -q -d -o $REMOTE/images-$TAG.tar -f"
ssh "$HOST" "k3d image import -c $CLUSTER $REMOTE/images-$TAG.tar && rm -f $REMOTE/images-$TAG.tar"

tar -czf - deploy/k8s db/init | ssh "$HOST" "rm -rf $REMOTE/src && mkdir -p $REMOTE/src && tar -xzf - -C $REMOTE/src"

if [[ -n "$SECRETS" ]]; then
  ssh "$HOST" "umask 077 && cat > $REMOTE/secrets.env" < "$SECRETS"
fi

ssh "$HOST" bash -s -- "$TAG" "$REMOTE" <<'REMOTE_SCRIPT'
set -euo pipefail
TAG="$1"; REMOTE="$2"
export KUBECONFIG="$HOME/.kube/config"
kubectl config use-context k3d-eticketing >/dev/null
kubectl apply -f "$REMOTE/src/deploy/k8s/cluster/traefik-config.yaml"
kubectl apply -f "$REMOTE/src/deploy/k8s/base/namespace.yaml"
kubectl -n eticketing create secret generic eticketing-secrets \
  --from-env-file="$REMOTE/secrets.env" --dry-run=client -o yaml | kubectl apply -f -
kubectl kustomize --load-restrictor LoadRestrictionsNone "$REMOTE/src/deploy/k8s/overlays/prod" \
  | sed -E "s#(image: eticketing/[a-z-]+):latest#\1:$TAG#" \
  | kubectl apply -f -
kubectl -n eticketing rollout status statefulset/postgres --timeout=180s
for d in ticket-service payment-service ledger-service web tunnel; do
  kubectl -n eticketing rollout status "deployment/$d" --timeout=300s
done
kubectl -n eticketing get pods -o wide
# The public address of the Cloudflare quick tunnel (it changes only when the tunnel pod restarts).
for i in $(seq 1 30); do
  url=$(kubectl -n eticketing logs deploy/tunnel 2>/dev/null | grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' | tail -1 || true)
  [ -n "$url" ] && break
  sleep 2
done
echo "Public URL: ${url:-not ready yet, see: kubectl -n eticketing logs deploy/tunnel}"
REMOTE_SCRIPT
echo "Deployed $TAG"
