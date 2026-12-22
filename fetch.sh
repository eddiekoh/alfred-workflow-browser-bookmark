#!/bin/zsh
# Background favicon download: fetch.sh <icon-dir> <scheme://host>...
setopt extendedglob
dir=$1; shift

fetch_one() {
  local origin=$1 host=${1#*://}
  local base=$dir/${host/:/_} tmp=$dir/${host/:/_}.tmp
  local urls=("$origin/favicon.ico")
  # Optional fallback: only for public-looking domain names
  if [[ $use_google_favicons == 1 && $host == *.[a-z]## && $host != *.(local|lan|internal) ]]; then
    urls+=("https://www.google.com/s2/favicons?sz=64&domain=$host")
  fi
  local u
  for u in $urls; do
    if /usr/bin/curl -fsL --max-time 4 --max-filesize 1000000 -o $tmp "$u" &&
       /usr/bin/sips -s format png -Z 64 $tmp --out $base.part.png >/dev/null 2>&1; then
      mv $base.part.png $base.png; rm -f $tmp $base.pending $base.miss; return
    fi
  done
  rm -f $tmp $base.part.png $base.pending; touch $base.miss
}

n=0
for o in "$@"; do
  fetch_one $o &
  (( ++n % 8 == 0 )) && wait
done
wait
