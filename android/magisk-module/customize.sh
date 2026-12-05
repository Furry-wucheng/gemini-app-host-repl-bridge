#!/system/bin/sh
SKIPUNZIP=0

CONFIG_DIR="/data/adb/host-repl-agent"
mkdir -p "$CONFIG_DIR"

if [ ! -f "$CONFIG_DIR/config.env" ]; then
  cp "$MODPATH/config.env.example" "$CONFIG_DIR/config.env"
  chmod 600 "$CONFIG_DIR/config.env"
  ui_print "- Created template config at $CONFIG_DIR/config.env"
  ui_print "- Edit it with your HOST_REPL_HUB_URL and HOST_REPL_NODE_TOKEN, then reboot or run Action."
else
  ui_print "- Preserved existing $CONFIG_DIR/config.env"
fi

set_perm "$MODPATH/bin/host-repl-agent" 0 0 0755
set_perm "$MODPATH/service.sh" 0 0 0755
set_perm "$MODPATH/action.sh" 0 0 0755
set_perm "$MODPATH/uninstall.sh" 0 0 0755
