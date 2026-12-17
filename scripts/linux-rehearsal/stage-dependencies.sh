#!/bin/bash
# Invoked by the disposable VM as pqstage, on an already verified release.
# packages.tar contains only content-addressed archives selected by make-seed.py.
set -Eeuo pipefail
test "$#" = 2
stage=$1
media=$2
test -d "$stage" && test ! -L "$stage" || exit 1
test -f "$media" && test ! -L "$media" || exit 1
cd -P -- "$stage"
test -d release && test ! -L release || exit 1
for name in release/package.json release/package-lock.json; do
    test -f "$name" && test ! -L "$name" || exit 1
done
# Refuse reused staging trees. npm ci otherwise replaces node_modules.
for name in cache release/node_modules; do
    test ! -e "$name" && test ! -L "$name" || exit 1
done
tar --no-same-owner --keep-old-files -xf "$media"
test -d cache/_cacache/content-v2/sha512
cache=$PWD/cache
cd release
npm ci --offline --cache "$cache" --omit=dev --ignore-scripts --no-audit --no-fund --no-progress
