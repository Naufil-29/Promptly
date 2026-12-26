// Uploads the installer in release/ to GitHub Releases, using the GitHub CLI (gh).
// Run by "npm run publish", after the installer is built.
//
// The release is first made as a draft, the three files are uploaded, and only
// then is it published. So installed apps never see a half-uploaded release.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const { version } = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const tag = `v${version}`;
const files = [
  `release/Promptly-Setup-${version}.exe`,
  `release/Promptly-Setup-${version}.exe.blockmap`,
  'release/latest.yml',
];

function fail(message) {
  console.error(`\nPublish stopped: ${message}`);
  process.exit(1);
}

for (const file of files) {
  if (!fs.existsSync(file)) fail(`${file} is missing. Build the installer first.`);
}
// latest.yml must describe this exact build, or installed apps would refuse the update
if (!fs.readFileSync('release/latest.yml', 'utf8').includes(`version: ${version}`)) {
  fail(`release/latest.yml is not for version ${version}.`);
}

function gh(args, quiet = false) {
  return execFileSync('gh', args, { stdio: quiet ? 'ignore' : 'inherit' });
}

try {
  gh(['--version'], true);
} catch {
  fail('the GitHub CLI (gh) was not found. Install it, then restart VS Code.');
}

let exists = true;
try {
  gh(['release', 'view', tag], true);
} catch {
  exists = false;
}

try {
  if (!exists) {
    console.log(`Creating release ${tag}…`);
    gh(['release', 'create', tag, '--draft', '--title', `Promptly ${version}`, '--notes', `Promptly ${version}`]);
  } else {
    console.log(`Release ${tag} already exists: replacing its files…`);
  }
  console.log('Uploading the installer…');
  gh(['release', 'upload', tag, ...files, '--clobber']);
  gh(['release', 'edit', tag, '--draft=false', '--latest']);
} catch {
  fail('a GitHub step failed (see the message above).');
}

console.log(`\nPublished Promptly ${version}.`);
gh(['release', 'view', tag, '--json', 'url', '--jq', '.url']);
