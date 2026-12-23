#!/bin/bash
# Safe copies of the MRF Life database (SQLite online backup, safe while the server runs).
#   backup.sh          nightly copy, kept 14 days:   ~/mrf-data/backups/mrf-YYYY-MM-DD.db
#   backup.sh hourly   hourly copy (gzipped), kept 7 days:   ~/mrf-data/backups/hourly/mrf-YYYY-MM-DD-HH.db.gz
set -e
D="${MRF_DATA:-$HOME/mrf-data}"
if [ "$1" = "hourly" ]; then
  mkdir -p "$D/backups/hourly"
  T="$D/backups/hourly/.tmp-$$.db"
  sqlite3 "$D/mrf.db" ".backup '$T'"
  gzip -c "$T" > "$D/backups/hourly/mrf-$(date +%F-%H).db.gz.part" && mv "$D/backups/hourly/mrf-$(date +%F-%H).db.gz.part" "$D/backups/hourly/mrf-$(date +%F-%H).db.gz"
  rm -f "$T"
  find "$D/backups/hourly" -name 'mrf-*.db.gz' -mmin +10080 -delete       # 7 days
else
  mkdir -p "$D/backups"
  sqlite3 "$D/mrf.db" ".backup '$D/backups/mrf-$(date +%F).db'"
  find "$D/backups" -maxdepth 1 -name 'mrf-*.db' -mtime +14 -delete
fi
