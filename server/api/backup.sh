#!/bin/bash
# Nightly safe copy of the MRF Life database (SQLite online backup, safe while the server runs). Keeps 14 days.
set -e
D="${MRF_DATA:-$HOME/mrf-data}"; mkdir -p "$D/backups"
sqlite3 "$D/mrf.db" ".backup '$D/backups/mrf-$(date +%F).db'"
find "$D/backups" -name 'mrf-*.db' -mtime +14 -delete
