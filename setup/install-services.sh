#!/usr/bin/env bash
set -euo pipefail

project_dir="$(cd -- "$(dirname -- "$0")/.." && pwd)"
unit_dir="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
mkdir -p "$unit_dir"
install -m 0644 "$project_dir/setup/recalltree.service" "$project_dir/setup/recalltree-reminders.service" "$project_dir/setup/recalltree-reminders.timer" "$unit_dir/"
systemctl --user daemon-reload
systemctl --user enable --now recalltree.service recalltree-reminders.timer
systemctl --user restart recalltree.service

