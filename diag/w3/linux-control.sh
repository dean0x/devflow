#!/bin/bash
# The package cases D3a, D3b, D6, D8 and D10 on Linux: the control for the results on Windows.
B="$PWD/pkg/node_modules/.bin"; W="$(mktemp -d)"; export HOME="$W/home"; mkdir -p "$HOME"
one() { tr '\n' '|' | cut -c1-300; }
mkdir "$W/p" && cd "$W/p" && git init -q .
o="$("$B/archive" init </dev/null 2>&1)"; r=$?; echo "CASE D3a-linux info archive init in a Git project: exit $r $(printf '%s' "$o" | one)"
mkdir "$W/n" && cd "$W/n"
o="$("$B/archive" init </dev/null 2>&1)"; r=$?; echo "CASE D3b-linux info archive init with no Git: exit $r $(printf '%s' "$o" | one)"
cd "$W"; "$B/subswitch" serve --port 4998 > serve.txt 2>&1 & sleep 5
h="$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:4998/__subswitch/health)"
o="$("$B/subswitch" stop --port 4998 2>&1)"; r=$?; sleep 1
a="$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:4998/__subswitch/health)"
echo "CASE D6-linux info serve prints: $(one < serve.txt); health $h; stop exit $r $(printf '%s' "$o" | one); health after: $a"
o="$("$B/subswitch" init --yes </dev/null 2>&1)"; r=$?; echo "CASE D8-linux info subswitch init --yes: exit $r $(printf '%s' "$o" | tail -3 | one)"
export TOKENMETER_DATA_DIR="$W/tm"
printf '{"rate_limits":{"seven_day":{"used_percentage":40,"resets_at":4102444800}}}' | "$B/tokenmeter" record > /dev/null; r=$?
echo "CASE D10-linux info record exit $r; files: $(ls -A "$W/tm" 2>/dev/null | one); doctor: $("$B/tokenmeter" doctor 2>&1 | one)"
printf '{"configVersion":2}' > "$W/c.json"
SUBSWITCH_CONFIG="$W/c.json" timeout 6 "$B/subswitch" serve --port 4997 > two.txt 2>&1; echo "CASE D5-linux info config version 2: exit $? (124 is our time limit) $(one < two.txt)"
