#!/bin/bash
# deploy204 verify: kickstart icefox and summarize the post-deploy log window.
cd ~/MinecraftBot/mindcraft/logs || exit 1
if [ "$1" = "mark" ]; then wc -l < mindcraft.log | tr -d ' ' > /tmp/deploy204.start; echo "marked $(cat /tmp/deploy204.start)"; exit 0; fi
if [ "$1" = "kick" ]; then launchctl kickstart -k gui/501/com.mo.icefox && sleep 45 && echo "pid=$(launchctl list | grep com.mo.icefox | awk '{print $1}')" && wc -l < mindcraft.log | tr -d ' ' > /tmp/deploy204.start; exit 0; fi
START=$(cat /tmp/deploy204.start)
sleep 540
echo "lines added: $(( $(wc -l < mindcraft.log) - START ))"
tail -n +$((START+1)) mindcraft.log | grep -cE "process exit|EADDR|uncaught" | sed 's/^/crash lines: /'
echo "--- food serve:"
tail -n +$((START+1)) mindcraft.log | grep -oE "ate [0-9]+ x \S+.{0,100}|promised food.{0,60}|below learned regen food floor [0-9]+" | tail -8
echo "--- fix97/fix204 defer:"
tail -n +$((START+1)) mindcraft.log | grep -oE "fix97.{0,80}|fix204.{0,90}|was not searched.{0,40}" | tail -8
echo "--- task outcomes:"
tail -n +$((START+1)) mindcraft.log | grep -oE "task failed after 4 attempts: .{0,55}|saved skill \S+|new task: .{0,55}" | sort | uniq -c | sort -rn | head -15
