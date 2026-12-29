#!/usr/bin/env bash
# Prepara o servidor e sobe a loja. Chamado uma vez pela EC2, na criação (ver stack.yml),
# que informa: AWS_REGION, PUBLIC_IP, DB_HOST, DB_SECRET, ADMIN_SECRET, GATEWAY_SECRET,
# ADMIN_EMAIL e LOG_GROUP.
set -euo pipefail
cd "$(dirname "$0")"

echo "==> Esperando o IP fixo ser associado a esta máquina"
current_ip() {
  local token
  token=$(curl -sf -m 5 -X PUT http://169.254.169.254/latest/api/token -H 'X-aws-ec2-metadata-token-ttl-seconds: 60') &&
    curl -sf -m 5 -H "X-aws-ec2-metadata-token: $token" http://169.254.169.254/latest/meta-data/public-ipv4
}
for _ in $(seq 60); do
  [ "$(current_ip || true)" = "$PUBLIC_IP" ] && break
  sleep 5
done
[ "$(current_ip || true)" = "$PUBLIC_IP" ] || { echo "O IP $PUBLIC_IP não foi associado"; exit 1; }

echo "==> Memória de troca, para os builds caberem em 2 GB"
if [ ! -f /swapfile ]; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

echo "==> Docker e AWS CLI"
export DEBIAN_FRONTEND=noninteractive
apt-get -o DPkg::Lock::Timeout=300 update -q
apt-get -o DPkg::Lock::Timeout=300 install -yq docker.io docker-compose-v2 docker-buildx
snap install aws-cli --classic
export PATH="$PATH:/snap/bin"

echo "==> Certificado raiz do RDS e segredos"
curl -sSf --retry 5 -o rds-ca.pem https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem

secret() {
  aws secretsmanager get-secret-value --region "$AWS_REGION" --secret-id "$1" --query SecretString --output text
}
db_password=$(secret "$DB_SECRET")
admin_password=$(secret "$ADMIN_SECRET")
gateway_token=$(secret "$GATEWAY_SECRET")

# sslip.io devolve o IP que está no próprio nome, o que dá um domínio sem precisar comprar um.
site="emporio-cajui.${PUBLIC_IP//./-}.sslip.io"

umask 077 # o .env só pode ser lido pelo root
cat > .env <<ENV
SITE_DOMAIN=$site
AWS_REGION=$AWS_REGION
LOG_GROUP=$LOG_GROUP
NODE_ENV=production
PORT=3333
TRUST_PROXY_HOPS=1
FRONTEND_URL=https://$site
PUBLIC_API_URL=https://$site
DATABASE_URL='postgres://cajui:$db_password@$DB_HOST:5432/cajui?sslmode=verify-full&sslrootcert=/etc/rds-ca.pem'
JWT_SECRET=$(openssl rand -hex 48)
ADMIN_EMAIL=$ADMIN_EMAIL
ADMIN_PASSWORD='$admin_password'
PAYMENT_PROVIDER=juntosefaz
JUNTOSEFAZ_TOKEN='$gateway_token'
ENV

echo "==> Build e subida"
docker compose build api
docker compose build web
docker compose up -d

echo "==> Conferindo https://$site"
for _ in $(seq 60); do
  if curl -sf -m 10 "https://$site/health"; then
    echo " no ar"
    exit 0
  fi
  sleep 5
done
echo "A loja não respondeu em HTTPS"
docker compose ps
docker compose logs --tail 20 proxy
exit 1
