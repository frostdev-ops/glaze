const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { spawnSync, execFileSync } = require('node:child_process');
const root = path.join(__dirname, '../../extension');
const manifest = require('../../extension/manifest.json');

const firefoxFixture = (branch, check) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glaze-audit-firefox-'));
  try {
    const seed = path.join(dir, 'seed'), scripts = path.join(dir, 'tools/build');
    fs.mkdirSync(path.join(seed, 'background'), { recursive: true }); fs.mkdirSync(scripts, { recursive: true }); fs.mkdirSync(path.join(dir, 'extension'));
    fs.writeFileSync(path.join(seed, 'manifest.json'), JSON.stringify(manifest));
    fs.writeFileSync(path.join(seed, 'background/background.js'), '// offline fixture\n');
    // The packager replaces Calendar's sign-in with Firefox's stand-in, as it would in a real package.
    fs.mkdirSync(path.join(seed, 'planner')); fs.writeFileSync(path.join(seed, 'planner/gcal-auth.js'), '// offline fixture\n');
    fs.writeFileSync(path.join(dir, 'extension/manifest.json'), JSON.stringify(manifest));
    fs.copyFileSync(path.join(__dirname, '../../tools/build/package-firefox.sh'), path.join(scripts, 'package-firefox.sh'));
    // The packager refuses a tree with changes (tools/release/clean-source.sh).
    fs.mkdirSync(path.join(dir, 'tools/release'));
    fs.copyFileSync(path.join(__dirname, '../../tools/release/clean-source.sh'), path.join(dir, 'tools/release/clean-source.sh'));
    // Inputs for the manifest generator and the listed scripts in its staged Chrome package.
    fs.copyFileSync(path.join(root, '../tools/build/event-page.js'), path.join(scripts, 'event-page.js'));
    for (const f of require('../../tools/build/event-page.js').HEAD) {
      fs.mkdirSync(path.dirname(path.join(seed, f)), { recursive: true });
      fs.copyFileSync(path.join(root, f), path.join(seed, f));
    }
    // The build reads the route table from the checkout alongside its Google configuration.
    for (const f of ['background/lazy-routes.js', '../tools/build/oauth-manifest.js', 'background/google.js', 'background/google-config.js', 'background/oauth.js']) {
      const to = path.join(dir, f.startsWith('../') ? f.slice(3) : `extension/${f}`);
      fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(path.join(root, f), to);
    }
    const zip = path.join(dir, 'input.zip'), marker = path.join(dir, 'packager-called');
    execFileSync('zip', ['-qr', zip, '.'], { cwd: seed });
    fs.writeFileSync(path.join(dir, 'tools/build/package.sh'), '#!/bin/sh\nset -eu\nmkdir -p "$DIST"\nprintf called > "$GZ_AUDIT_PACKAGER_MARKER"\ncp "$GZ_AUDIT_CHROME_ZIP" "$DIST/glaze-v' + manifest.version + '.zip"\n', { mode: 0o755 });
    const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, stdio: 'pipe' });
    git('init', '--initial-branch=' + branch);
    // The fixture's inputs and outputs sit beside the committed files; only those files are the tree under test.
    fs.writeFileSync(path.join(dir, '.git/info/exclude'), 'seed/\ninput.zip\npackager-called\ndist/\n');
    git('add', 'extension', 'tools');
    git('-c', 'user.name=Glaze fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Create offline packaging fixture');
    const dist = path.join(dir, 'dist');
    const result = spawnSync('sh', ['tools/build/package-firefox.sh'], { cwd: dir, encoding: 'utf8',
      env: { ...process.env, DIST: dist, GZ_AUDIT_CHROME_ZIP: zip, GZ_AUDIT_PACKAGER_MARKER: marker } });
    check({ result, called: fs.existsSync(marker), artifact: path.join(dist, `glaze-v${manifest.version}-firefox.zip`) });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
};

module.exports = firefoxFixture;
