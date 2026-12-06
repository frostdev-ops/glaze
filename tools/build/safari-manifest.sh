#!/bin/sh
# Rewrites a copy of manifest.json for Safari, in place. A differently named copy is a standalone
# manifest: its parent can also hold unrelated packages. Safari rejects options_ui.open_in_tab and
# doesn't support use_dynamic_url; the App Store caps the description at 112 characters and may reject a name that
# carries other companies' trademarks, so Safari keeps the plain name Glaze. Safari has no
# identity API, so Google Calendar sync's oauth2 key and optional identity permission go (S3 §4). Safari requires
# nativeMessaging (the Mac app's updates), so agent access's optional copy goes too.
# Code mods need Chrome: the sandbox page, its CSP and its files go too; content.js starts code mods only where the manifest
# has the sandbox. Declarative widgets stay (mods/page/modwidgets.js, drawn by mods/page/modui.js). The files go from a
# staged copy, never the checkout: tools/build/safari-drop.txt lists them (code mods', and Glaze's own model's engine and host).
# Safari's From Google Drive comes back from the picker pages to documents/picked.html in a tab (background/google.js pick),
# so that page is web-accessible to those two origins only.
# The background is a non-persistent event page of the staged worker's imports, never a service worker (tools/build/event-page.js).
# A staged script past ASCII starts with a UTF-8 byte order mark: Safari's background page decodes it as windows-1252 otherwise
# (tools/build/safari-utf8.js).
set -eu
dir=$(CDPATH= cd -- "$(dirname "$1")" && pwd)
here=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
if [ "$1" -ef "$here/../../extension/manifest.json" ]; then
  echo 'safari-manifest: pass a staged copy of the extension manifest' >&2
  exit 1
fi
if [ "${1##*/}" = manifest.json ]; then
  grep -v '^#' "$here/safari-drop.txt" | while IFS= read -r f; do [ -z "$f" ] || rm -rf "$dir/$f"; done
fi
python3 - "$1" <<'PY'
import json, sys
path = sys.argv[1]
manifest = json.load(open(path))
if 'nativeMessaging' not in manifest.setdefault('permissions', []):
    manifest['permissions'].append('nativeMessaging')
manifest.get('options_ui', {}).pop('open_in_tab', None)
manifest.pop('oauth2', None)
optional = [p for p in manifest.get('optional_permissions', []) if p != 'identity' and p not in manifest['permissions']]
if optional:
    manifest['optional_permissions'] = optional
else:
    manifest.pop('optional_permissions', None)
manifest['name'] = 'Glaze'
manifest['description'] = 'Restyle Blackboard Ultra, Canvas and Moodle: palettes, fonts, backgrounds and motion, plus handy extras.'
for entry in manifest.get('web_accessible_resources', []):
    entry.pop('use_dynamic_url', None)
manifest.pop('sandbox', None)
manifest.get('content_security_policy', {}).pop('sandbox', None)
manifest['web_accessible_resources'] = [e for e in ({**e, 'resources': [r for r in e['resources'] if not r.startswith('mods/')]} for e in manifest.get('web_accessible_resources', [])) if e['resources']]
picked = {'resources': ['documents/picked.html'], 'matches': ['https://frostdev.io/*', 'https://frostdev-ops.github.io/*']}
if picked not in manifest['web_accessible_resources']:
    manifest['web_accessible_resources'].append(picked)
# Safari grants sites one by one in its own settings, so it keeps 3.3.8's access: every host, Ultra's entry on /ultra
# anywhere, and the detector (content/detect.js) on every other https page, which asks before Glaze runs there.
manifest['host_permissions'] = ['<all_urls>']
manifest.pop('optional_host_permissions', None)
# Safari has no offscreen documents, and keeps Apple Intelligence instead of Glaze's own model (ai/providers/local.js).
manifest['permissions'] = [p for p in manifest['permissions'] if p not in ('activeTab', 'declarativeContent', 'offscreen')]
scripts = manifest['content_scripts']
for i, entry in enumerate(scripts):
    if 'content/content-ultra.js' in entry['js']:
        rest = {k: v for k, v in entry.items() if k not in ('matches', 'js', 'exclude_matches')}
        scripts[i] = {'matches': ['https://*/ultra', 'https://*/ultra/*'], 'js': entry['js'], 'exclude_matches': ['https://*.instructure.com/*'], **rest}
    elif 'https://*.moodlecloud.com/*' in entry['matches']:
        entry['exclude_matches'] = ['https://*/ultra', 'https://*/ultra/*']
if not any(entry['js'] == ['content/detect.js'] for entry in scripts):
    at = max(i for i, entry in enumerate(scripts) if entry['js'][-1] == 'content/content.js') + 1
    scripts.insert(at, {'matches': ['https://*/*'], 'exclude_matches': ['https://*/ultra', 'https://*/ultra/*', 'https://*.instructure.com/*', 'https://*.moodlecloud.com/*'], 'js': ['content/detect.js'], 'run_at': 'document_start'})
open(path, 'w').write(json.dumps(manifest, indent=2) + '\n')
PY
worker="$dir/background/background.js"
[ -f "$worker" ] || worker="$here/../../extension/background/background.js"
node "$here/event-page.js" "$1" "$worker" --non-persistent
if [ "${1##*/}" = manifest.json ]; then node "$here/safari-utf8.js" "$dir"; fi
