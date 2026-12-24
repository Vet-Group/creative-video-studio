#!/usr/bin/env bash
# Decides whether the E2E run of a push to main can be skipped: the merge queue already ran E2E on this exact commit (main is
# fast-forwarded to the commit the merge_group run tested), or the exact same tree already passed all six E2E shards on the
# merged PR's head. It writes `skip=true` or `skip=false` to $GITHUB_OUTPUT (stdout when unset).
# It fails safe: anything unexpected (API error, no PR, several commits, partial results) means skip=false, so the shards run.
#
#   same-tree.sh              needs GITHUB_REPOSITORY, GITHUB_SHA, BEFORE (the push's previous main tip), GH_TOKEN,
#                             curl and jq (the self-hosted runners have no gh)
#   same-tree.sh --self-test  offline checks of the decision against fixtures
set -uo pipefail

SHARDS="1 2 3 4 5 6"

# queue_passed <sha> <runs>
# <runs> is a stream of workflow-run JSON objects. Prints the reason; returns 0 only when an E2E run of event merge_group on <sha>
# concluded success. Its same-tree job is skipped, so that success means all six shards passed.
queue_passed() {
  local sha=$1 runs=$2 ok
  ok=$(jq -s --arg sha "$sha" 'any(.[]; .name == "E2E" and .event == "merge_group" and .head_sha == $sha and .conclusion == "success")' <<<"$runs" 2>/dev/null) || { echo "cannot read the merge_group runs"; return 1; }
  [[ $ok == true ]] || { echo "no E2E run of the merge queue concluded success on $sha"; return 1; }
  echo "E2E already passed in the merge queue on $sha"
}

# decide <sha> <pulls> <push tree> <head tree> <check-runs> <commits in the push>
# <pulls> and <check-runs> are streams of JSON objects. Prints the reason; returns 0 only when every condition holds.
decide() {
  local sha=$1 pulls=$2 push_tree=$3 head_tree=$4 runs=$5 commits=$6 n
  n=$(jq -s --arg sha "$sha" '[.[] | select(.merge_commit_sha == $sha and .base.ref == "main" and .merged_at != null)] | length' <<<"$pulls") || { echo "cannot read the pull requests"; return 1; }
  [[ $n == 1 ]] || { echo "$n merged PRs have $sha as merge commit, need exactly 1"; return 1; }
  [[ $commits == 1 ]] || { echo "the push holds '$commits' commits, need exactly 1"; return 1; }
  [[ -n $push_tree && $push_tree == "$head_tree" ]] || { echo "trees differ: push '$push_tree', PR head '$head_tree'"; return 1; }
  local shard ok
  for shard in $SHARDS; do
    ok=$(jq -s --arg name "E2E $shard/6" '[.[] | select(.name == $name)] | length > 0 and all(.conclusion == "success")' <<<"$runs") || { echo "cannot read the check-runs"; return 1; }
    [[ $ok == true ]] || { echo "E2E $shard/6 did not conclude success on the PR head"; return 1; }
  done
  echo "same tree $push_tree already passed all 6 E2E shards on the PR head"
}

# api <path>: GET on the GitHub REST API, printing the body of every page (Link rel="next"). A curl error or a status other than
# 200 on any page returns 1, so a cut-off list is never used. The token reaches curl on stdin, not in its arguments.
api() {
  local base=${GITHUB_API_URL:-https://api.github.com} url headers page rc=0
  url=$base/$1
  headers=$(mktemp) || return 1
  while [[ -n $url ]]; do
    page=$(curl -sS --max-time 30 -H @- -H 'Accept: application/vnd.github+json' -D "$headers" -w '\n%{http_code}' "$url" \
      <<<"Authorization: Bearer ${GH_TOKEN:?}") || { rc=1; break; }
    [[ ${page##*$'\n'} == 200 ]] || { echo "HTTP ${page##*$'\n'} from $url" >&2; rc=1; break; }
    printf '%s\n' "${page%$'\n'*}"
    url=$(sed -n 's/^link:.*<\([^>]*\)>; *rel="next".*/\1/Ip' "$headers")
    [[ -z $url || $url == "$base"/* ]] || { echo "next page outside the API: $url" >&2; rc=1; break; }
  done
  rm -f "$headers"
  return $rc
}

gather() {
  local r=$GITHUB_REPOSITORY sha=$GITHUB_SHA queue reason pulls head push_tree head_tree runs commits
  if queue=$(api "repos/$r/actions/runs?head_sha=$sha&event=merge_group&per_page=100" | jq '.workflow_runs[]') && reason=$(queue_passed "$sha" "$queue"); then
    echo "$reason"
    return 0
  fi
  echo "${reason:-cannot list the merge_group runs of $sha}; checking the merged PR's head" >&2
  pulls=$(api "repos/$r/commits/$sha/pulls?per_page=100" | jq '.[]') || { echo "cannot list the PRs of $sha"; return 1; }
  head=$(jq -rs --arg sha "$sha" '[.[] | select(.merge_commit_sha == $sha) | .head.sha] | first // empty' <<<"$pulls") || return 1
  [[ $head =~ ^[0-9a-f]{40}$ ]] || { echo "no PR head found for $sha"; return 1; }
  push_tree=$(api "repos/$r/git/commits/$sha" | jq -er .tree.sha) || { echo "cannot read the tree of $sha"; return 1; }
  head_tree=$(api "repos/$r/git/commits/$head" | jq -er .tree.sha) || { echo "cannot read the tree of $head"; return 1; }
  runs=$(api "repos/$r/commits/$head/check-runs?per_page=100" | jq '.check_runs[]') || { echo "cannot list the check-runs of $head"; return 1; }
  commits=$(api "repos/$r/compare/${BEFORE:?}...$sha" | jq -er .total_commits) || { echo "cannot compare the push"; return 1; }
  echo "PR head $head" >&2
  decide "$sha" "$pulls" "$push_tree" "$head_tree" "$runs" "$commits"
}

self_test() {
  local sha=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa fails=0
  local pr='{"merge_commit_sha":"'$sha'","base":{"ref":"main"},"merged_at":"2026-01-01T00:00:00Z","head":{"sha":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}}'
  local runs='' i
  for i in $SHARDS; do runs+='{"name":"E2E '$i'/6","conclusion":"success"}'$'\n'; done
  # shellcheck disable=SC2016 # a skipped matrix job is reported under its unexpanded name
  runs+='{"name":"E2E ${{ matrix.shard }}/6","conclusion":"skipped"}'$'\n'
  local check=decide
  expect() { # expect <true|false> <label> <args of $check...>
    local want=$1 label=$2 got=false
    shift 2
    "$check" "$@" >/dev/null 2>&1 && got=true
    [[ $got == "$want" ]] || { echo "FAIL $label: want $want, got $got"; fails=1; }
  }
  expect true "all conditions hold" "$sha" "$pr" t1 t1 "$runs" 1
  expect false "trees differ" "$sha" "$pr" t1 t2 "$runs" 1
  expect false "empty tree" "$sha" "$pr" "" "" "$runs" 1
  expect false "no PR" "$sha" "" t1 t1 "$runs" 1
  expect false "PR merged as another commit" bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb "$pr" t1 t1 "$runs" 1
  expect false "PR not merged" "$sha" "${pr/\"2026-01-01T00:00:00Z\"/null}" t1 t1 "$runs" 1
  expect false "two PRs" "$sha" "$pr"$'\n'"$pr" t1 t1 "$runs" 1
  expect false "several commits pushed" "$sha" "$pr" t1 t1 "$runs" 3
  expect false "commit count unknown" "$sha" "$pr" t1 t1 "$runs" ""
  expect false "no check-runs" "$sha" "$pr" t1 t1 "" 1
  expect false "one shard missing" "$sha" "$pr" t1 t1 "${runs/E2E 4\/6/E2E 7/6}" 1
  expect false "one shard failed" "$sha" "$pr" t1 t1 "${runs/\"E2E 5\/6\",\"conclusion\":\"success\"/\"E2E 5/6\",\"conclusion\":\"failure\"}" 1
  expect false "one shard still running" "$sha" "$pr" t1 t1 "${runs/\"E2E 2\/6\",\"conclusion\":\"success\"/\"E2E 2/6\",\"conclusion\":null}" 1
  expect false "garbage check-runs" "$sha" "$pr" t1 t1 "not json" 1
  check=queue_passed
  local q='{"name":"E2E","event":"merge_group","head_sha":"'$sha'","status":"completed","conclusion":"success"}'
  expect true "merge queue E2E passed" "$sha" "$q"
  expect true "merge queue E2E passed among other runs" "$sha" '{"name":"CI","event":"merge_group","head_sha":"'$sha'","conclusion":null}'$'\n'"$q"
  expect false "merge queue E2E failed" "$sha" "${q/\"success\"/\"failure\"}"
  expect false "merge queue E2E in progress" "$sha" "${q/\"completed\",\"conclusion\":\"success\"/\"in_progress\",\"conclusion\":null}"
  expect false "another workflow passed in the queue" "$sha" "${q/\"E2E\"/\"CI\"}"
  expect false "E2E passed on a push, not the queue" "$sha" "${q/merge_group/push}"
  expect false "E2E passed in the queue on another commit" bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb "$q"
  expect false "no merge_group runs" "$sha" ""
  expect false "garbage merge_group runs" "$sha" "not json"

  # gather end to end against a fake API. gh is faked as missing, as on the self-hosted runners.
  local GITHUB_REPOSITORY=o/r GITHUB_SHA=$sha BEFORE=cccc GH_TOKEN=test-token GITHUB_API_URL=https://api.test scenario check_runs
  # built here: gather has its own local runs, which would hide this one from the fake
  check_runs='{"check_runs":'$(jq -sc . <<<"$runs")'}'
  # shellcheck disable=SC2317,SC2329 # called by the script under test
  gh() { echo "gh: command not found" >&2; return 127; }
  # shellcheck disable=SC2317,SC2329 # called by api
  curl() {
    local url=${!#} headers=/dev/null status=200 body='' link='' next='<https://api.test/next?page=2>; rel="next"'
    [[ $* != *test-token* && $(cat) == "Authorization: Bearer test-token" ]] || return 2
    while (($#)); do [[ $1 == -D ]] && headers=$2; shift; done
    case $scenario:$url in
      second-page:*/actions/runs?*) body='{"workflow_runs":[]}' link=$next ;;
      second-page:*page=2) body='{"workflow_runs":['$q']}' ;;
      error-on-second-page:*/actions/runs?*) body='{"workflow_runs":['$q']}' link=$next ;;
      cut-off:*/actions/runs?*) printf '{"workflow_runs":[%s]}\n200' "$q"; return 18 ;;
      pr-head*:*/actions/runs?*) body='{"workflow_runs":[]}' ;;
      pr-head*:*/pulls?*) body="[$pr]" ;;
      pr-head*:*/git/commits/*) body='{"tree":{"sha":"t1"}}' ;;
      pr-head*:*/check-runs?*) body=$check_runs; [[ $scenario == pr-head ]] || link=$next ;;
      pr-head*:*/compare/*) body='{"total_commits":1}' ;;
      *) status=404 body='{"message":"Not Found"}' ;;
    esac
    printf 'link: %s\r\n' "$link" >"$headers"
    printf '%s\n%s' "$body" "$status"
  }
  # shellcheck disable=SC2317,SC2329 # called through $check
  fake() { scenario=$1; gather; }
  check=fake
  expect true "queue run on the second page, no gh" second-page
  expect false "HTTP error on the second page" error-on-second-page
  expect false "transfer cut off" cut-off
  expect false "HTTP error on every request" not-found
  expect true "PR head path, no gh" pr-head
  expect false "HTTP error on the second page of check-runs" pr-head-error
  unset -f gh curl fake
  [[ $fails == 0 ]] && echo "self-test passed"
  return $fails
}

if [[ ${1:-} == --self-test ]]; then self_test; exit; fi

if reason=$(gather); then skip=true; else skip=false; fi
echo "skip=$skip: $reason"
echo "skip=$skip" >>"${GITHUB_OUTPUT:-/dev/stdout}"
{ echo "### Push-main E2E: skip=$skip"; echo "$reason"; } >>"${GITHUB_STEP_SUMMARY:-/dev/null}"
