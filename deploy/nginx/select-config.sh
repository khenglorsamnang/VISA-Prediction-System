#!/bin/sh
set -eu

: "${DOMAIN:?DOMAIN must be set}"

certificate_dir="/etc/letsencrypt/live/${DOMAIN}"
if [ -s "${certificate_dir}/fullchain.pem" ] && [ -s "${certificate_dir}/privkey.pem" ]; then
    cp /etc/nginx/visa-production.conf.template /etc/nginx/templates/default.conf.template
else
    cp /etc/nginx/visa-bootstrap.conf.template /etc/nginx/templates/default.conf.template
fi
