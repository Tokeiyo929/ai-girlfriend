#!/bin/bash
set -euo pipefail
mkdir -p screenshots
udid=$(xcrun simctl list devices available -j | python3 -c 'import sys,json; print(next(d["udid"] for k,ds in json.load(sys.stdin)["devices"].items() if "iOS" in k for d in ds if d["name"].startswith("iPhone") and "Pro" in d["name"]))')
xcrun simctl boot "$udid" || xcrun simctl bootstatus "$udid" -b
xcodebuild -project ios/Zhixu.xcodeproj -scheme Zhixu -configuration Debug -destination "platform=iOS Simulator,id=$udid" -derivedDataPath build build | tee debug.log | tail -15
xcrun simctl bootstatus "$udid" -b
xcrun simctl install "$udid" build/Build/Products/Debug-iphonesimulator/Zhixu.app
bundle=com.tokeiyo929.zhixu
tmp="$(xcrun simctl get_app_container "$udid" "$bundle" data)/tmp"
xcrun simctl launch --stdout="$PWD/app.log" --stderr="$PWD/errors.log" "$udid" "$bundle" -autoSmoke -AppleLanguages '(zh-Hans)' -AppleLocale zh_CN
for screen in welcome connect plan today library source note answer reference history dark done; do
  for i in {1..120}; do
    if [[ -f "$tmp/now-$screen" ]]; then break; fi
    sleep 0.5
  done
  if [[ ! -f "$tmp/now-$screen" ]]; then
    echo "Timeout $screen"
    cat errors.log
    exit 1
  fi
  if [[ "$screen" == dark ]]; then xcrun simctl ui "$udid" appearance dark; sleep 1; fi
  xcrun simctl io "$udid" screenshot "screenshots/$screen.png"
  touch "$tmp/ack-$screen"
done
echo 'Simulator checks passed'
