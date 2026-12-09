#!/bin/bash
# Compares op-secrets-gate.sh with the version before its fast "op as a word" filter (2026-12-09):
# the same answer on every command, and the slow case now fast. Run: bash op-secrets-gate.test.sh
here=$(cd "$(dirname "$0")" && pwd)
old=$(mktemp)
trap 'rm -f "$old"' EXIT
git -C "$here" show 3b84a25:claude/hooks/op-secrets-gate.sh >"$old"
fail=0
cmds=(
  "op item get Vercel --format json"
  "op read op://vault/item/password"
  "/usr/local/bin/op item edit x --reveal"
  "echo tmpl | op inject"
  "op inject -i t.tpl -o /dev/stdout"
  "op inject -i t.tpl -o out.env"
  "(op read op://x/y/z)"
  "\"op\" read op://x/y/z"
  "'op' item get x --format=json"
  "FOO=1 op read op://x"
  "sudo op document get doc"
  "x=\$(op read op://a/b/c); echo ok"
  "op read op://a/b/c >/dev/null"
  "op --account my item get x --format json"
  "ls | xargs op read"
  "op item get x"
  "echo loop; ls /opt; npm run optimize"
  "grep -r 'op read' docs/"
  "echo 'op' and more"
  "cd /tmp && op	read op://tab/x/y"
  "\"o\"p read op://x/y/z"
  "o''p read op://x/y/z"
  "o\\p read op://x/y/z"
)
for c in "${cmds[@]}"; do
  json=$(jq -n --arg c "$c" '{tool_name:"Bash",tool_input:{command:$c}}')
  a=$(bash "$old" <<<"$json" 2>&1; echo "rc=$?")
  b=$(bash "$here/op-secrets-gate.sh" <<<"$json" 2>&1; echo "rc=$?")
  if [ "$a" != "$b" ]; then
    echo "DIFF on: $c"
    fail=1
  fi
done
# the slow case: a 100-line command mentioning "optimize" on every line
long=$(for i in $(seq 1 100); do echo "echo optimizeDeps $i | grep -v open"; done)
json=$(jq -n --arg c "$long" '{tool_name:"Bash",tool_input:{command:$c}}')
start=$(date +%s)
bash "$here/op-secrets-gate.sh" <<<"$json" >/dev/null
took=$(($(date +%s) - start))
[ "$took" -le 2 ] || { echo "SLOW: ${took}s on a 100-line command"; fail=1; }
[ "$fail" = 0 ] && echo "ok: op-secrets-gate (${#cmds[@]} commands match the old version)"
exit "$fail"
