#!/usr/bin/env bash
# The second, independent backup (ADR 0034): a nightly pg_dump of the whole
# database, encrypted on the way out (OpenSSL CMS, AES-256) to a recipient
# certificate. The server holds only the certificate (a public key), so it
# can encrypt but never decrypt: the private key is kept offline
# (docs/backup-and-recovery.md, key management). OpenSSL ships with Ubuntu.
#
#   scripts/ops/oci/dump-encrypted.sh
#
# Needs DUMP_RECIPIENT_CERT (path to the recipient certificate, PEM) and
# DUMP_DIR in the env file. If DUMP_BUCKET is set and the OCI
# CLI is installed, the file is also copied to that Object Storage bucket with
# the VM's instance principal. Nothing is ever deleted here; old dumps are
# removed by hand after approval (the disk alarm at 75% says when).
source "$(dirname "$0")/lib.sh"

recipient="$(oci_env_value DUMP_RECIPIENT_CERT)"
dump_dir="$(oci_env_value DUMP_DIR)"
bucket="$(oci_env_value DUMP_BUCKET)"
[[ -r "$recipient" ]] || { echo "Set DUMP_RECIPIENT_CERT to the recipient certificate file." >&2; exit 2; }
[[ -n "$dump_dir" ]] || { echo "Set DUMP_DIR." >&2; exit 2; }

umask 077
install -d -m 0700 "$dump_dir"
file="$dump_dir/$oci_project-$(date -u +%Y%m%dT%H%M%SZ).dump.cms"
partial="$file.partial"
trap 'rm -f -- "$partial"' EXIT

if oci_compose exec -T postgres sh -c \
     'exec pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom --compress=zstd:3 --no-password' \
   | openssl cms -encrypt -binary -stream -aes-256-cbc -outform DER \
       -out "$partial" "$recipient"; then
  mv -- "$partial" "$file"
  trap - EXIT
  size=$(stat -c %s "$file")
  [[ "$size" -gt 1024 ]] || { oci_alert "logical dump too small" "$file is only $size bytes."; exit 1; }
  sha256sum "$file" | cut -d' ' -f1 >"$file.sha256"
  if [[ -n "$bucket" ]] && command -v oci >/dev/null; then
    oci os object put --auth instance_principal --bucket-name "$bucket" \
      --file "$file" --name "$(basename "$file")" --no-multipart >/dev/null \
      || { oci_alert "logical dump upload failed" "$(basename "$file") stayed on the VM only."; exit 1; }
  fi
  oci_mark dump
  oci_log "Encrypted logical dump written: $(basename "$file") ($size bytes)."
else
  oci_alert "logical dump failed" "pg_dump or openssl failed; no dump was written tonight."
  exit 1
fi
