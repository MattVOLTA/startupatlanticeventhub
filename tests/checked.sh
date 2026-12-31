# Refuse an empty, skipped or partially collected required suite.
checked() {
  local expected=$1
  shift
  "$@" | awk -v expected="$expected" '
    { print }
    /^# pass / { passed=$3 }
    /^# skipped / || /^# todo / { skipped+=$3 }
    /^ok \| [0-9]+ passed \| 0 failed / { passed=$3; if ($0 ~ /ignored|filtered out/) skipped++ }
    END {
      if (passed < expected || skipped) {
        print "Incomplete test run" > "/dev/stderr"
        exit 1
      }
    }'
}
